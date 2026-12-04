import CoreML
import Foundation
import MLX
import Testing

@testable import PlamoCore

/// The Core ML decoder against `TinyModel`: a complete two-layer checkpoint small enough to build
/// and compile in a test, so the decode path is covered without the gigabyte real checkpoint.
@Suite("coreml decoder", .serialized)
struct CoreMLDecoderTests {
    /// A decoded directory plus the arrays it was written from.
    private static func tiny() throws -> (URL, [String: MLXArray]) {
        let directory = try Fixtures.temporaryDirectory("coreml-decoder")
        try TinyModel.write(to: directory)
        return (directory, try TinyModel.arrays())
    }

    @Test("the decoder runs a whole step on a two-layer checkpoint")
    func decodes() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(directory: directory)
        let logits = try decoder.logits(forToken: Int(config.bosTokenId))
        #expect(logits.count == config.vocabSize)
        let first = try decoder.nextToken(after: Int(config.bosTokenId))
        #expect(first >= 0 && first < config.vocabSize)
    }

    @Test("the retained weight-input mode still decodes")
    func inputWeightModeStillDecodes() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(
            directory: directory, contextLength: 8, weightStorage: .inputs)
        let logits = try decoder.logits(forToken: Int(config.bosTokenId))
        #expect(logits.count == config.vocabSize)
        let next = try decoder.nextToken(after: Int(config.bosTokenId))
        #expect(next >= 0 && next < config.vocabSize)
    }

    @Test("reset drops the cache so the next token starts a new sequence")
    func resetStartsOver() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(directory: directory)
        let bos = Int(config.bosTokenId)
        let first = try decoder.nextToken(after: bos)
        decoder.reset()
        let again = try decoder.nextToken(after: bos)
        #expect(again == first)
    }

    @Test("the generation path matches the diagnostic logits path")
    func generationPathMatchesDiagnosticLogits() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        let prompt: [Int32] = [config.bosTokenId, 4, 5, 6, 7, 8]
        var diagnostic = try CoreMLDecoder(directory: directory)
        var generation = try CoreMLDecoder(directory: directory)
        let expected = try Self.argmax(diagnostic.prefill(prompt))
        let actual = try generation.prefillToken(prompt)
        #expect(actual == expected)
        let expectedNext = try Self.argmax(diagnostic.logits(forToken: expected))
        let actualNext = try generation.nextToken(after: actual)
        #expect(actualNext == expectedNext)
    }

    @Test("empty prompts, zero tokens, and negative token counts are handled")
    func emptyAndZeroTokenPaths() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(directory: directory)
        #expect(throws: PlamoError.self) { _ = try decoder.prefillToken([]) }
        #expect(throws: PlamoError.self) {
            _ = try decoder.generate(prompt: [], maxTokens: 1, stopIDs: [])
        }
        #expect(throws: PlamoError.self) {
            _ = try decoder.generate(prompt: [config.bosTokenId], maxTokens: -1, stopIDs: [])
        }
        #expect(
            try decoder.generate(prompt: [config.bosTokenId], maxTokens: 0, stopIDs: []).isEmpty)
    }

    @Test("layers of one attention kind share a RoPE table", arguments: [1, 3])
    func sharedRopeTables(pattern: Int) throws {
        let directory = try Fixtures.temporaryDirectory("coreml-shared-rope")
        try TinyModel.write(to: directory)
        let url = directory.appendingPathComponent("config.json")
        var object = try #require(
            JSONSerialization.jsonObject(with: Data(TinyModel.configJSON.utf8)) as? [String: Any])
        object["sliding_window_pattern"] = pattern
        try JSONSerialization.data(withJSONObject: object).write(to: url)
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(directory: directory)
        let tokens = try decoder.generate(
            prompt: [config.bosTokenId, 4, 5, 6], maxTokens: 2, stopIDs: [])
        #expect(tokens.count == 2)
    }

    @Test("a token outside the vocabulary is rejected")
    func rejectsATokenOutsideTheVocabulary() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        var decoder = try CoreMLDecoder(directory: directory)
        #expect(throws: PlamoError.self) {
            _ = try decoder.logits(forToken: config.vocabSize + 1)
        }
    }

    @Test("a resident-constant layer matches the same layer with weight inputs")
    func residentLayerMatchesInputLayer() throws {
        let (directory, arrays) = try Self.tiny()
        let config = try PlamoConfig.load(directory: directory)
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: 0), cacheLength: 3)
        var blob = MILBlob(entries: [])
        var offsets: [String: UInt64] = [:]
        var entries: [MILBlob.Entry] = []
        for weight in graph.weightInputs {
            let data = try CoreMLDecoder.tensorData(
                weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
            entries.append(MILBlob.Entry(dataType: 1, data: data))
        }
        blob = MILBlob(entries: entries)
        for (weight, offset) in zip(graph.weightInputs, blob.offsets) {
            offsets[weight.input] = offset
        }

        let cache = try Fixtures.temporaryDirectory("resident-layer")
        let compiler = ProgramCompiler(cache: cache)
        let residentURL = try compiler.compile(
            graph.renderResident(weightOffsets: offsets), name: "resident-layer",
            weightBlob: blob.data)
        let inputURL = try compiler.compile(graph.render(), name: "input-layer")
        let resident = try ProgramRuntime(url: residentURL, computeUnits: .cpuOnly)
        let input = try ProgramRuntime(url: inputURL, computeUnits: .cpuOnly)

        var inputs = try CoreMLDecoder.bindLayer(
            config: config, index: 0, cacheLength: 3, arrays: arrays)
        let hidden = config.hiddenSize
        let heads = config.numKeyValueHeads
        let dim = config.headDim
        inputs["x"] = try MLMultiArray.fp16(
            (0..<hidden).map { Float($0 % 7) / 10 }, shape: [1, 1, hidden])
        inputs["cos"] = try MLMultiArray.fp16(
            [Float](repeating: 1, count: dim), shape: [1, 1, dim])
        inputs["sin"] = try MLMultiArray.fp16(
            [Float](repeating: 0, count: dim), shape: [1, 1, dim])
        inputs["neg_one"] = try MLMultiArray.fp16([-1], shape: [1])
        inputs["attn_scale"] = try MLMultiArray.fp16(
            [1 / Float(dim).squareRoot()], shape: [1])
        let group = max(config.numAttentionHeads / max(heads, 1), 1)
        inputs["mask"] = try MLMultiArray.fp16(
            [Float](repeating: 0, count: group * 3), shape: [1, group, 3])
        inputs["k_cache"] = try MLMultiArray.fp16(
            (0..<(heads * 3 * dim)).map { Float($0 % 11) / 20 },
            shape: [1, heads, 3, dim])
        inputs["v_cache"] = try MLMultiArray.fp16(
            (0..<(heads * 3 * dim)).map { Float($0 % 13) / 20 },
            shape: [1, heads, 3, dim])

        let expected = try input.predict(inputs)
        let residentInputs = inputs.filter { offsets[$0.key] == nil }
        let actual = try resident.predict(residentInputs)
        for name in ["y", "keys_trimmed", "values_trimmed"] {
            let expectedValues = try #require(expected[name]).floats()
            let actualValues = try #require(actual[name]).floats()
            #expect(actualValues.count == expectedValues.count)
            for (lhs, rhs) in zip(actualValues, expectedValues) {
                #expect(abs(lhs - rhs) < 0.01)
            }
        }
    }

    @Test("a checkpoint without the requested tensor is reported by name")
    func reportsAMissingTensor() throws {
        let (_, arrays) = try Self.tiny()
        #expect(throws: PlamoError.self) {
            _ = try CoreMLDecoder.tensor("model.nope.weight", shape: [1], arrays: arrays)
        }
    }

    @Test("a tensor whose bytes do not fill the declared shape is rejected")
    func rejectsAMismatchedTensorSize() throws {
        let value = MLXArray([Float](repeating: 0, count: 4))
        #expect(throws: PlamoError.self) {
            _ = try CoreMLDecoder.half(value, shape: [3, 3])
        }
    }

    @Test("a layer takes the table its sliding pattern selects, and a full layer the other")
    func ropeParametersPerLayer() throws {
        let config = try TinyModel.config()
        // `sliding_window_pattern: 2` makes every second layer full attention: index 1, not 0.
        let sliding = try CoreMLDecoder.ropeParameters(config: config, index: 0)
        let full = try CoreMLDecoder.ropeParameters(config: config, index: 1)
        #expect(sliding.ropeTheta == config.ropeParameters["sliding_attention"]?.ropeTheta)
        #expect(full.ropeTheta == config.ropeParameters["full_attention"]?.ropeTheta)
    }

    @Test("the head program flattens the layer output before the norm and the matmul")
    func headProgramFlattens() throws {
        let text = CoreMLDecoder.headProgram(config: try TinyModel.config()).render()
        #expect(text.contains("h_flat"))
        #expect(text.contains("reshape"))
        #expect(text.contains("w_lm_head"))
    }

    @Test("a norm weight is bound with the offset the checkpoint stores implicitly")
    func normOffset() throws {
        let (_, arrays) = try Self.tiny()
        let hidden = try TinyModel.config().hiddenSize
        // TinyModel writes every norm weight as 1, so the offset is the whole difference.
        let plain = try CoreMLDecoder.tensor(
            "model.norm.weight", shape: [hidden], arrays: arrays)
        let shifted = try CoreMLDecoder.tensor(
            "model.norm.weight", shape: [hidden], arrays: arrays, offset: 1)
        #expect(plain.floats().allSatisfy { abs($0 - 1) < 0.001 })
        #expect(shifted.floats().allSatisfy { abs($0 - 2) < 0.001 })
    }

    @Test("the Core ML decoder reproduces the MLX path's greedy tokens")
    func matchesMLX() throws {
        let (directory, _) = try Self.tiny()
        let config = try TinyModel.config()
        let model = try PlamoModel.load(directory: directory)
        model.resetCache()

        // Both paths see the same prompt, then feed each other's own choice back in.
        var decoder = try CoreMLDecoder(directory: directory)
        var ids = [Int32(config.bosTokenId)]
        var mlxLogits = try model.logits(ids: ids)
        for _ in 0..<3 {
            let mlxNext = mlxLogits.argMax(axis: -1).asArray(Int32.self)[0]
            let coreMLNext = try decoder.nextToken(after: Int(ids[ids.count - 1]))
            #expect(Int32(coreMLNext) == mlxNext)
            ids.append(mlxNext)
            mlxLogits = try model.logits(token: MLXArray([mlxNext]))
        }
    }

    @Test("a chunked prefill lands on the same logits as one token at a time")
    func chunkedPrefillMatchesPerToken() throws {
        let (directory, _) = try Self.tiny()
        // Nine tokens over a two-token chunk: a short first chunk, four full ones after it.
        let prompt = (0..<9).map { Int32(3 + $0 % 7) }

        var chunked = try CoreMLDecoder(directory: directory)
        let batched = try chunked.prefill(prompt)

        var stepwise = try CoreMLDecoder(directory: directory)
        var single = [Float]()
        for token in prompt { single = try stepwise.logits(forToken: Int(token)) }

        #expect(batched.count == single.count)
        let worst = try #require(
            batched.indices.max { abs(batched[$0] - single[$0]) < abs(batched[$1] - single[$1]) })
        let gap = Array(single.sorted().suffix(2))
        note(
            "prefill worst \(abs(batched[worst] - single[worst])) at \(worst); "
                + "top-two gap \(abs(gap[1] - gap[0]))")
        // Batched and one-at-a-time arithmetic round differently in fp16; the tiny random model
        // amplifies that through its layers. The argmax is the assertion that matters.
        #expect(abs(batched[worst] - single[worst]) < 0.03)
        let batchedTop = batched.indices.max { batched[$0] < batched[$1] }
        let singleTop = single.indices.max { single[$0] < single[$1] }
        #expect(batchedTop == singleTop)
    }

    @Test("full-attention layers get the declared context while sliding layers keep the window")
    func cacheLengthsFollowTheAttentionKind() throws {
        let directory = try Fixtures.temporaryDirectory("coreml-cache-lengths")
        try TinyModel.write(to: directory)
        let url = directory.appendingPathComponent("config.json")
        var object = try #require(
            JSONSerialization.jsonObject(with: Data(TinyModel.configJSON.utf8)) as? [String: Any])
        object["initial_context_length"] = 8
        try JSONSerialization.data(withJSONObject: object).write(to: url)
        let decoder = try CoreMLDecoder(directory: directory)
        #expect(decoder.cacheLengths == [3, 8])
    }

    @Test("a prompt longer than the sliding window still matches MLX")
    func longPromptMatchesMLX() throws {
        let directory = try Fixtures.temporaryDirectory("coreml-long-prompt")
        try TinyModel.write(to: directory)
        let url = directory.appendingPathComponent("config.json")
        var object = try #require(
            JSONSerialization.jsonObject(with: Data(TinyModel.configJSON.utf8)) as? [String: Any])
        object["initial_context_length"] = 8
        try JSONSerialization.data(withJSONObject: object).write(to: url)
        let config = try TinyModel.config()
        let prompt: [Int32] = [config.bosTokenId, 4, 5, 6, 7, 8]
        let model = try PlamoModel.load(directory: directory)
        let expected = try model.generate(prompt: prompt, maxTokens: 4, stopIDs: [])
        var decoder = try CoreMLDecoder(directory: directory)
        let actual = try decoder.generate(prompt: prompt, maxTokens: 4, stopIDs: [])
        #expect(actual == expected)
        // The second pass starts by resetting a fully saturated cache and its reusable masks.
        let again = try decoder.generate(prompt: prompt, maxTokens: 4, stopIDs: [])
        #expect(again == expected)
    }

    private static func argmax(_ values: [Float]) throws -> Int {
        try #require(values.indices.max { values[$0] < values[$1] })
    }
}
