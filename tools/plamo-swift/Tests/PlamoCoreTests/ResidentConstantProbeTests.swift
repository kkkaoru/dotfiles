import CoreML
import Foundation
import MLX
import Testing

@testable import PlamoCore

@Suite("resident constant probe", .serialized)
struct ResidentConstantProbeTests {
    @Test("one constant matmul matches an input matmul")
    func oneConstantMatmul() throws {
        var program = MILText()
        let x = MILText.Tensor("x", [1, 4])
        let y = MILText.Tensor("y", [1, 2])
        program.addInput(x)
        program.constant(
            MILText.Tensor("w", [4, 2]), fileName: "@model_path/weights/weight.bin", offset: 64)
        program.matmul(x.name, "w", into: y)
        program.setOutputs([y])

        let values: [Float] = [1, 2, 3, 4, 5, 6, 7, 8]
        let weights = try MLMultiArray.fp16(values, shape: [4, 2])
        let blob = MILBlob(entries: [MILBlob.Entry(dataType: 1, data: weights.blobData())])
        let cache = try Fixtures.temporaryDirectory("const-matmul")
        let url = try ProgramCompiler(cache: cache).compile(
            program.render(), name: "const-matmul", weightBlob: blob.data)
        let runtime = try ProgramRuntime(url: url, computeUnits: .cpuOnly)
        let out = try runtime.predict(["x": try .fp16([1, 2, 3, 4], shape: [1, 4])])
        #expect(out["y"]?.floats() == [50, 60])
    }

    @Test("the real decoder: resident weights versus weight inputs")
    func realDecoderAB() throws {
        guard let path = ProcessInfo.processInfo.environment["PLAMO_DECODER"] else { return }
        let directory = URL(fileURLWithPath: path)
        let cache = try Fixtures.temporaryDirectory("resident-real-decoder")
        let residentCache = cache.appendingPathComponent("resident")
        let inputCache = cache.appendingPathComponent("inputs")

        var resident: CoreMLDecoder?
        let residentCold = try Self.milliseconds {
            resident = try Self.load(.resident, directory: directory, cache: residentCache)
        }
        let residentWarm = try Self.milliseconds {
            _ = try Self.load(.resident, directory: directory, cache: residentCache)
        }
        var input: CoreMLDecoder?
        let inputCold = try Self.milliseconds {
            input = try Self.load(.inputs, directory: directory, cache: inputCache)
        }
        let inputWarm = try Self.milliseconds {
            _ = try Self.load(.inputs, directory: directory, cache: inputCache)
        }

        let prompt: [Int32] = [1, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1_000, 1_100]
        var residentDecoder = try #require(resident)
        var inputDecoder = try #require(input)
        let residentPrefill = try Self.milliseconds { _ = try residentDecoder.prefill(prompt) }
        let inputPrefill = try Self.milliseconds { _ = try inputDecoder.prefill(prompt) }
        let (residentTokens, residentDecode) = try Self.measureDecode(
            &residentDecoder, prompt: prompt)
        let (inputTokens, inputDecode) = try Self.measureDecode(&inputDecoder, prompt: prompt)

        let format =
            "real decoder: cold resident %.0f ms input %.0f ms; "
            + "warm resident %.0f ms input %.0f ms; prefill resident %.2f ms input %.2f ms; "
            + "decode resident %.2f ms input %.2f ms"
        note(
            String(
                format: format,
                residentCold, inputCold, residentWarm, inputWarm, residentPrefill, inputPrefill,
                residentDecode, inputDecode))
        #expect(residentTokens == inputTokens)
        #expect(residentTokens.count == 8)
    }

    @Test("the real first layer: resident constants versus weight inputs")
    func realLayerAB() throws {
        guard let path = ProcessInfo.processInfo.environment["PLAMO_DECODER"] else { return }
        let directory = URL(fileURLWithPath: path)
        let config = try PlamoConfig.load(directory: directory)
        let arrays = try loadArrays(url: directory.appendingPathComponent("model.safetensors"))
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: 0),
            cacheLength: config.windowSize)
        let (blob, offsets) = try Self.residentBlob(graph: graph, arrays: arrays)

        let cache = try Fixtures.temporaryDirectory("resident-real-layer")
        let compiler = ProgramCompiler(cache: cache)
        let residentStart = Date()
        let residentURL = try compiler.compile(
            graph.renderResident(weightOffsets: offsets), name: "resident-layer",
            weightBlob: blob.data)
        let residentCompile = Date().timeIntervalSince(residentStart)
        let inputStart = Date()
        let inputURL = try compiler.compile(graph.render(), name: "input-layer")
        let inputCompile = Date().timeIntervalSince(inputStart)

        let resident = try ProgramRuntime(url: residentURL, computeUnits: .all)
        let input = try ProgramRuntime(url: inputURL, computeUnits: .all)
        var inputs = try CoreMLDecoder.bindLayer(
            config: config, index: 0, cacheLength: config.windowSize, arrays: arrays)
        inputs.merge(try Self.layerInputs(config: config)) { _, new in new }
        let residentInputs = inputs.filter { offsets[$0.key] == nil }

        let expected = try input.predict(inputs)
        let actual = try resident.predict(residentInputs)
        let delta = try Self.maxDelta(actual: actual, expected: expected)
        let inputMS = try Self.predictionMilliseconds(input, inputs)
        let residentMS = try Self.predictionMilliseconds(resident, residentInputs)
        let format =
            "real layer: compile input %.0f ms resident %.0f ms; "
            + "predict input %.2f ms resident %.2f ms; max delta %.6f"
        note(
            String(
                format: format,
                inputCompile * 1_000, residentCompile * 1_000, inputMS, residentMS, delta))
        #expect(delta < 0.01)
    }

    @Test("every resident layer weight starts with the bytes the input graph receives")
    func layerWeightBytes() throws {
        let directory = try Fixtures.temporaryDirectory("resident-bytes")
        try TinyModel.write(to: directory)
        let config = try TinyModel.config()
        let arrays = try TinyModel.arrays()
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: 0), cacheLength: 3)
        let bound = try CoreMLDecoder.bindLayer(
            config: config, index: 0, cacheLength: 3, arrays: arrays)
        var entries: [MILBlob.Entry] = []
        for weight in graph.weightInputs {
            let data = try CoreMLDecoder.tensorData(
                weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
            let input = try #require(bound[weight.input])
            #expect(data == input.blobData())
            entries.append(MILBlob.Entry(dataType: 1, data: data))
        }
        let blob = MILBlob(entries: entries)
        for (weight, offset) in zip(graph.weightInputs, blob.offsets) {
            let data = try CoreMLDecoder.tensorData(
                weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
            let start = Int(offset) + 64
            #expect(blob.data.subdata(in: start..<(start + data.count)) == data)
        }
    }

    private static func residentBlob(
        graph: DecoderLayerGraph, arrays: [String: MLXArray]
    ) throws -> (blob: MILBlob, offsets: [String: UInt64]) {
        var entries: [MILBlob.Entry] = []
        for weight in graph.weightInputs {
            let data = try CoreMLDecoder.tensorData(
                weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
            entries.append(MILBlob.Entry(dataType: 1, data: data))
        }
        let blob = MILBlob(entries: entries)
        var offsets: [String: UInt64] = [:]
        for (weight, offset) in zip(graph.weightInputs, blob.offsets) {
            offsets[weight.input] = offset
        }
        return (blob, offsets)
    }

    private static func layerInputs(config: PlamoConfig) throws -> [String: MLMultiArray] {
        let hidden = config.hiddenSize
        let heads = config.numKeyValueHeads
        let dim = config.headDim
        let length = config.windowSize
        return [
            "x": try MLMultiArray.fp16(
                (0..<hidden).map { Float($0 % 17) / 100 }, shape: [1, 1, hidden]),
            "cos": try MLMultiArray.fp16(
                [Float](repeating: 1, count: dim), shape: [1, 1, 1, dim]),
            "sin": try MLMultiArray.fp16(
                [Float](repeating: 0, count: dim), shape: [1, 1, 1, dim]),
            "neg_one": try MLMultiArray.fp16([-1], shape: [1]),
            "attn_scale": try MLMultiArray.fp16(
                [1 / Float(dim).squareRoot()], shape: [1]),
            "mask": try MLMultiArray.fp16(
                [Float](repeating: 0, count: length), shape: [1, 1, length]),
            "k_cache": try MLMultiArray.fp16(
                (0..<(heads * length * dim)).map { Float($0 % 11) / 100 },
                shape: [1, heads, length, dim]),
            "v_cache": try MLMultiArray.fp16(
                (0..<(heads * length * dim)).map { Float($0 % 13) / 100 },
                shape: [1, heads, length, dim]),
        ]
    }

    private static func maxDelta(
        actual: [String: MLMultiArray], expected: [String: MLMultiArray]
    ) throws -> Float {
        var result: Float = 0
        for name in ["y", "keys_trimmed", "values_trimmed"] {
            let lhs = try #require(actual[name]).floats()
            let rhs = try #require(expected[name]).floats()
            #expect(lhs.count == rhs.count)
            for (left, right) in zip(lhs, rhs) { result = max(result, abs(left - right)) }
        }
        return result
    }

    private static func predictionMilliseconds(
        _ runtime: ProgramRuntime, _ inputs: [String: MLMultiArray]
    ) throws -> Double {
        for _ in 0..<2 { _ = try runtime.predict(inputs) }
        let start = Date()
        _ = try runtime.predict(inputs)
        return Date().timeIntervalSince(start) * 1_000
    }

    private static func load(
        _ storage: CoreMLDecoder.WeightStorage, directory: URL, cache: URL
    ) throws -> CoreMLDecoder {
        try CoreMLDecoder(directory: directory, cache: cache, weightStorage: storage)
    }

    private static func milliseconds(_ body: () throws -> Void) rethrows -> Double {
        let start = Date()
        try body()
        return Date().timeIntervalSince(start) * 1_000
    }

    private static func measureDecode(
        _ decoder: inout CoreMLDecoder, prompt: [Int32]
    ) throws -> (tokens: [Int32], milliseconds: Double) {
        var logits = try decoder.prefill(prompt)
        var tokens: [Int32] = []
        let start = Date()
        for _ in 0..<8 {
            let next = argmax(logits)
            tokens.append(Int32(next))
            logits = try decoder.logits(forToken: next)
        }
        return (tokens, Date().timeIntervalSince(start) * 1_000)
    }

    private static func argmax(_ values: [Float]) -> Int {
        var best = values.indices.first ?? 0
        for index in values.indices.dropFirst() where values[index] > values[best] {
            best = index
        }
        return best
    }
}

extension MLMultiArray {
    internal func blobData() -> Data {
        let count = shape.map { $0.intValue }.reduce(1, *)
        return withUnsafeBytes { raw in
            Data(bytes: raw.baseAddress!, count: count * MemoryLayout<UInt16>.size)
        }
    }
}
