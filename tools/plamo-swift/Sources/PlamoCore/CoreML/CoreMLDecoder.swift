import CoreML
import Foundation
import MLX

/// plamo3's whole decoder as chained Core ML blocks, driven from Swift with no Python anywhere.
///
/// The 89-op layer model is compiled once and serves every layer: its weights are model inputs, so
/// Swift binds each layer's tensors and carries the trimmed caches from block to block. That keeps
/// the plan small enough to run (a 1400-op plan tripped a composition-dependent BNNS fault) while
/// still executing every operation of the decoder inside Core ML — the two ends included, since the
/// embedding is a row copy and the final norm plus lm_head is a second small model.
public struct CoreMLDecoder {
    /// Which representation the decoder compiles. Resident weights are the default; input weights
    /// remain available for A/B checks and for a future fallback if a Core ML toolchain rejects
    /// blob-backed constants.
    internal enum WeightStorage {
        case resident
        case inputs
    }

    /// The constants every block binds: a single `-1`, the query scale, and the mask's dead value.
    private enum Constant {
        static let negOne = "neg_one"
        static let scale = "attn_scale"
        static let mask = "mask"
        /// Large enough that a softmax weight over a dead row underflows to zero in fp16.
        static let maskedScore: Float = -30_000
    }

    private let config: PlamoConfig
    /// One runtime per layer. Weight-input mode shares two compiled graphs; resident mode gives
    /// each layer its own compiled graph because its weights are baked into that graph.
    private let layers: [ProgramRuntime]
    private let head: ProgramRuntime
    /// Weight-input mode binds one dictionary per layer. Resident mode leaves these empty.
    private let layerWeights: [[String: MLMultiArray]]
    /// Weight-input mode binds the final norm and lm_head. Resident mode leaves this empty.
    private let headWeights: [String: MLMultiArray]
    private let embedding: MLMultiArray
    private let rotary: [Rotary]
    /// Cache capacity per layer: the sliding window on sliding layers, the context on full ones.
    public let cacheLengths: [Int]
    private let uniqueCacheLengths: [Int]
    private let emptyKeys: [MLMultiArray]
    private let emptyValues: [MLMultiArray]
    private let negOne: MLMultiArray
    private let scale: MLMultiArray
    private var keys: [MLMultiArray]
    private var values: [MLMultiArray]
    /// One reusable mask per cache length. A step only changes one row from masked to valid, so
    /// rebuilding the whole array for every layer was pure host overhead.
    private var masks: [Int: MLMultiArray]
    private var maskValid: [Int: Int]
    /// How many tokens this decoder has consumed, which is what the mask is derived from.
    private var seen = 0

    /// Loads the checkpoint and compiles the models. `cache` holds the compiled artifacts.
    ///
    /// Sliding layers keep `windowSize` keys. Full-attention layers keep `initialContextLength`
    /// (4096 for the shipped checkpoint), so they do not lose the beginning of a prompt that the
    /// sliding layers have already forgotten. `contextLength` overrides that capacity for tests.
    public init(
        directory: URL,
        computeUnits: MLComputeUnits = .all,
        cache: URL? = nil,
        contextLength: Int? = nil
    ) throws {
        try self.init(
            directory: directory, computeUnits: computeUnits, cache: cache,
            contextLength: contextLength, weightStorage: .resident)
    }

    /// The designated initializer, with the weight representation selectable for benchmarks.
    internal init(
        directory: URL,
        computeUnits: MLComputeUnits = .all,
        cache: URL? = nil,
        contextLength: Int? = nil,
        weightStorage: WeightStorage
    ) throws {
        let config = try PlamoConfig.load(directory: directory)
        let checkpoint = directory.appendingPathComponent("model.safetensors")
        let arrays = try loadArrays(url: checkpoint)
        let cacheDirectory =
            cache
            ?? FileManager.default.temporaryDirectory.appendingPathComponent("plamo-decoder")
        let compiler = ProgramCompiler(cache: cacheDirectory)

        let slidingLength = config.windowSize
        let fullLength = max(
            config.windowSize, contextLength ?? config.initialContextLength ?? config.windowSize)
        let lengths = (0..<config.numHiddenLayers).map { index in
            (index + 1).isMultiple(of: max(config.slidingWindowPattern, 1))
                ? fullLength : slidingLength
        }

        let loader = DecoderLoader(
            config: config, arrays: arrays, compiler: compiler, computeUnits: computeUnits)
        let programs: DecoderPrograms
        switch weightStorage {
        case .resident:
            programs = try loader.resident(lengths: lengths)
        case .inputs:
            programs = try loader.inputs(
                lengths: lengths, slidingLength: slidingLength, fullLength: fullLength)
        }

        self.config = config
        self.cacheLengths = lengths
        self.uniqueCacheLengths = Array(Set(lengths))
        self.layers = programs.layers
        self.layerWeights = programs.layerWeights
        self.head = programs.head
        self.headWeights = programs.headWeights
        self.embedding = try Self.tensor(
            "model.embed_tokens.weight", shape: [config.vocabSize, config.hiddenSize],
            arrays: arrays)
        self.rotary = try (0..<config.numHiddenLayers).map { index in
            Rotary(try Self.ropeParameters(config: config, index: index), headDim: config.headDim)
        }
        self.negOne = try MLMultiArray.fp16([-1], shape: [1])
        self.scale = try MLMultiArray.fp16([1 / Float(config.headDim).squareRoot()], shape: [1])
        let caches = try Self.emptyCaches(lengths: lengths, config: config)
        self.emptyKeys = caches.keys
        self.emptyValues = caches.values
        self.keys = caches.keys
        self.values = caches.values
        var masks = [Int: MLMultiArray]()
        var maskValid = [Int: Int]()
        for length in Set(lengths) {
            masks[length] = try MLMultiArray.fp16(
                [Float](repeating: Constant.maskedScore, count: length),
                shape: [1, 1, length])
            maskValid[length] = 0
        }
        self.masks = masks
        self.maskValid = maskValid
    }

    /// Drops the cache, so the next token starts a new sequence.
    public mutating func reset() {
        keys = emptyKeys
        values = emptyValues
        for (length, mask) in masks {
            let pointer = mask.dataPointer.bindMemory(to: Float16.self, capacity: length)
            for index in 0..<length { pointer[index] = Float16(Constant.maskedScore) }
            maskValid[length] = 0
        }
        seen = 0
    }

    /// One decode step: the logits the model gives the token after `token`.
    public mutating func logits(forToken token: Int) throws -> [Float] {
        try headLogits(consume(token))
    }

    /// Runs `token` through every layer and advances the caches, returning the last hidden state.
    /// The vocabulary projection is deliberately separate: prefill runs it for one token, not all.
    private mutating func consume(
        _ token: Int, onLayer: ((Int, MLMultiArray) -> Void)? = nil
    ) throws -> MLMultiArray {
        var hidden = try embeddingRow(token)
        for length in uniqueCacheLengths {
            let valid = min(seen + 1, length)
            let previous = maskValid[length] ?? 0
            if valid > previous, let mask = masks[length] {
                let pointer = mask.dataPointer.bindMemory(to: Float16.self, capacity: length)
                for index in (length - valid)..<(length - previous) { pointer[index] = 0 }
                maskValid[length] = valid
            }
        }
        var slidingTables: (MLMultiArray, MLMultiArray)?
        var fullTables: (MLMultiArray, MLMultiArray)?
        for index in 0..<layers.count {
            let isFull = (index + 1).isMultiple(of: max(config.slidingWindowPattern, 1))
            let tables: (MLMultiArray, MLMultiArray)
            if isFull {
                if let cached = fullTables {
                    tables = cached
                } else {
                    let made = try ropeTable(layer: index, position: seen)
                    fullTables = made
                    tables = made
                }
            } else {
                if let cached = slidingTables {
                    tables = cached
                } else {
                    let made = try ropeTable(layer: index, position: seen)
                    slidingTables = made
                    tables = made
                }
            }
            var inputs = layerWeights[index]
            inputs["x"] = hidden
            inputs["cos"] = tables.0
            inputs["sin"] = tables.1
            inputs[Constant.negOne] = negOne
            inputs[Constant.scale] = scale
            inputs[Constant.mask] = masks[cacheLengths[index]]
            inputs["k_cache"] = keys[index]
            inputs["v_cache"] = values[index]
            let output = try layers[index].predict(inputs)
            guard let y = output["y"], let keptKeys = output["keys_trimmed"],
                let keptValues = output["values_trimmed"]
            else { throw PlamoError.missingModelFile("decoder layer outputs") }
            hidden = y
            keys[index] = keptKeys
            values[index] = keptValues
            onLayer?(index, y)
        }
        seen += 1
        return hidden
    }

    /// The greedy token for `token`: the argmax of the logits.
    public mutating func nextToken(after token: Int) throws -> Int {
        try headArgmax(consume(token))
    }

    /// Prefills `prompt` and returns the greedy token after its last token. This is the generation
    /// path: it avoids materializing 107,520 logits as a Swift `[Float]` just to take the argmax.
    internal mutating func prefillToken(_ prompt: [Int32]) throws -> Int {
        reset()
        guard let last = prompt.last else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        for token in prompt.dropLast() { _ = try consume(Int(token)) }
        return try headArgmax(consume(Int(last)))
    }

    /// Prefills `prompt` and returns the logits after its last token. Only the last token pays for
    /// the vocabulary projection, which is the expensive part of a step.
    public mutating func prefill(_ prompt: [Int32]) throws -> [Float] {
        reset()
        guard let last = prompt.last else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        for token in prompt.dropLast() { _ = try consume(Int(token)) }
        return try logits(forToken: Int(last))
    }

    /// Greedy decode, matching `PlamoModel.generate`: stop ids are not included in the result.
    public mutating func generate(
        prompt: [Int32], maxTokens: Int, stopIDs: Set<Int32>
    ) throws -> [Int32] {
        guard maxTokens >= 0 else {
            throw PlamoError.invalidRequest(reason: "max_tokens \(maxTokens)")
        }
        guard !prompt.isEmpty else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        guard maxTokens > 0 else {
            reset()
            return []
        }
        var next = try prefillToken(prompt)
        var produced = [Int32]()
        produced.reserveCapacity(maxTokens)
        while produced.count < maxTokens {
            let token = Int32(next)
            if stopIDs.contains(token) { break }
            produced.append(token)
            if produced.count < maxTokens { next = try nextToken(after: next) }
        }
        return produced
    }

    /// One forward pass for `debug`: the last token's per-layer states and final logits.
    public mutating func trace(prompt: [Int32]) throws -> StageTrace {
        reset()
        guard let last = prompt.last else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        var stages = [(String, [Float])]()
        for token in prompt.dropLast() { _ = try consume(Int(token)) }
        stages.append(("embed", try embeddingRow(Int(last)).floats()))
        let hidden = try consume(Int(last)) { index, y in
            stages.append(("L\(index).mlp", y.floats()))
        }
        return StageTrace(stages: stages, top: try headLogits(hidden), ids: prompt)
    }

    /// The embedding row for `token`, as the graph's `[1, hidden]` input.
    private func embeddingRow(_ token: Int) throws -> MLMultiArray {
        let hidden = config.hiddenSize
        guard token >= 0, token < config.vocabSize else {
            throw PlamoError.invalidConfig(field: "token")
        }
        let source = embedding.dataPointer.bindMemory(
            to: UInt16.self, capacity: config.vocabSize * hidden)
        let row = try MLMultiArray(
            shape: [1, 1, hidden].map { NSNumber(value: $0) }, dataType: .float16)
        let destination = row.dataPointer.bindMemory(to: UInt16.self, capacity: hidden)
        destination.update(
            from: source.advanced(by: token * hidden), count: hidden)
        return row
    }

    /// The RoPE tables for one layer at `position`, shaped as the graph's inputs.
    private func ropeTable(layer index: Int, position: Int) throws -> (MLMultiArray, MLMultiArray) {
        let (cos, sin) = try rotary[index].cosSin(positions: [position])
        let shape = [1, 1, 1, config.headDim]
        return (try Self.half(cos, shape: shape), try Self.half(sin, shape: shape))
    }

    /// The final norm and lm_head, which turn the last block's hidden state into logits.
    private func headLogits(_ hidden: MLMultiArray) throws -> [Float] {
        var inputs = headWeights
        inputs["h"] = hidden
        let output = try head.predict(inputs)
        guard let logits = output["logits"] else {
            throw PlamoError.missingModelFile("logits")
        }
        return logits.floats()
    }

    /// The greedy token straight from the fp16 head output. Converting the whole vocabulary to
    /// `[Float]` first costs more than the head itself on the real checkpoint.
    private func headArgmax(_ hidden: MLMultiArray) throws -> Int {
        var inputs = headWeights
        inputs["h"] = hidden
        let output = try head.predict(inputs)
        guard let logits = output["logits"],
            let best = MLMultiArrayArgmax.argmax(in: logits)
        else {
            throw PlamoError.missingModelFile("logits")
        }
        return best
    }
}

extension CoreMLDecoder {
    /// The layer program's text, which is the same for every layer: only the weight names differ.
    internal static func layerText(
        config: PlamoConfig, index: Int, cacheLength: Int
    ) throws -> String {
        DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: index), cacheLength: cacheLength
        ).render()
    }

    /// The tensors one layer binds, keyed by the graph's input name.
    internal static func bindLayer(
        config: PlamoConfig, index: Int, cacheLength: Int, arrays: [String: MLXArray]
    ) throws -> [String: MLMultiArray] {
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: index), cacheLength: cacheLength)
        var bound: [String: MLMultiArray] = [:]
        for weight in graph.weightInputs {
            bound[weight.input] = try tensor(
                weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
        }
        return bound
    }

    /// Zero-filled key and value caches, one pair per layer.
    private static func emptyCaches(
        lengths: [Int], config: PlamoConfig
    ) throws -> (keys: [MLMultiArray], values: [MLMultiArray]) {
        var keys = [MLMultiArray]()
        var values = [MLMultiArray]()
        for length in lengths {
            let shape = [1, config.numKeyValueHeads, length, config.headDim]
            let zero = try MLMultiArray.fp16(
                [Float](repeating: 0, count: length * config.numKeyValueHeads * config.headDim),
                shape: shape)
            keys.append(zero)
            values.append(zero)
        }
        return (keys, values)
    }

    /// One checkpoint tensor as the graph declares it: dequantized, offset and in fp16.
    ///
    /// The weight keeps the checkpoint's own `[out, in]` order; the graph transposes it inside the
    /// matmul. Transposing here meant reading a `swappedAxes` view, which made MLX gather every
    /// element: 11.1 s per weight against 0.032 s for the same bytes untransposed.
    internal static func tensor(
        _ checkpoint: String, shape: [Int], arrays: [String: MLXArray], offset: Float = 0
    ) throws -> MLMultiArray {
        let bytes = try tensorData(checkpoint, shape: shape, arrays: arrays, offset: offset)
        let result = try MLMultiArray(
            shape: shape.map { NSNumber(value: $0) }, dataType: .float16)
        bytes.withUnsafeBytes { source in
            guard let address = source.baseAddress else { return }
            result.dataPointer.copyMemory(from: address, byteCount: bytes.count)
        }
        return result
    }

    /// One checkpoint tensor's fp16 bytes, for a resident blob instead of a prediction input.
    internal static func tensorData(
        _ checkpoint: String, shape: [Int], arrays: [String: MLXArray], offset: Float = 0
    ) throws -> Data {
        guard let packed = arrays[checkpoint] else {
            throw PlamoError.missingModelFile(checkpoint)
        }
        var value = packed
        let base =
            checkpoint.hasSuffix(".weight")
            ? String(checkpoint.dropLast(".weight".count)) : checkpoint
        if let scales = arrays[base + ".scales"], let biases = arrays[base + ".biases"] {
            value = dequantized(packed, scales: scales, biases: biases, groupSize: 64, bits: 4)
        }
        // A norm weight is stored as `actual - offset`; the graph needs the actual value.
        if offset != 0 { value = add(value, offset) }
        let bytes = value.asType(.float16).asData(access: .copy).data
        guard bytes.count == shape.reduce(1, *) * MemoryLayout<UInt16>.size else {
            throw PlamoError.invalidConfig(field: "tensor shape")
        }
        return bytes
    }

    /// An MLX tensor as an fp16 `MLMultiArray`, copied as raw bytes.
    ///
    /// Going through `asArray` and back took minutes for the whole checkpoint: it materializes a
    /// Swift `[Float]` of every element. The bytes are already fp16, so they are copied directly.
    internal static func half(_ value: MLXArray, shape: [Int]) throws -> MLMultiArray {
        let half = value.asType(.float16)
        let result = try MLMultiArray(
            shape: shape.map { NSNumber(value: $0) }, dataType: .float16)
        let bytes = half.asData(access: .copy).data
        guard bytes.count == shape.reduce(1, *) * MemoryLayout<UInt16>.size else {
            throw PlamoError.invalidConfig(field: "tensor shape")
        }
        bytes.withUnsafeBytes { source in
            guard let address = source.baseAddress else { return }
            result.dataPointer.copyMemory(from: address, byteCount: bytes.count)
        }
        return result
    }

    /// The RoPE parameters a layer uses: sliding layers take the sliding table.
    internal static func ropeParameters(
        config: PlamoConfig, index: Int
    ) throws -> PlamoRopeParameters {
        let sliding = !(index + 1).isMultiple(of: max(config.slidingWindowPattern, 1))
        guard
            let parameters = config.ropeParameters[sliding ? "sliding_attention" : "full_attention"]
        else { throw PlamoError.invalidConfig(field: "rope_parameters") }
        return parameters
    }

    /// The final RMSNorm and the lm_head matmul as one small program.
    internal static func headProgram(
        config: PlamoConfig, weightOffsets: [String: UInt64]? = nil
    ) -> MILText {
        var program = MILText()
        let hidden = config.hiddenSize
        let vocab = config.vocabSize
        let h = MILText.Tensor("h", [1, 1, hidden])
        let weight = MILText.Tensor("w_final_norm", [hidden])
        let lmHead = MILText.Tensor("w_lm_head", [vocab, hidden])
        program.addInput(h)
        for tensor in [weight, lmHead] {
            if let offset = weightOffsets?[tensor.name] {
                program.constant(
                    tensor, fileName: "@model_path/weights/weight.bin", offset: offset)
            } else {
                program.addInput(tensor)
            }
        }

        // The decoder's last layer yields [1, 1, hidden]; the norm and lm_head work on one row.
        let flat = MILText.Tensor("h_flat", [1, hidden])
        program.reshape(h.name, into: flat, shape: [1, hidden])
        let squares = MILText.Tensor("h_squares", [1, hidden])
        program.multiply(flat.name, flat.name, into: squares)
        let mean = MILText.Tensor("h_mean", [1, 1])
        program.reduceMean(squares.name, into: mean, axes: [-1], keepDims: true)
        let inverse = MILText.Tensor("h_inverse", [1, 1])
        program.rsqrt(mean.name, into: inverse, epsilon: Double(config.rmsNormEps))
        let scaled = MILText.Tensor("h_scaled", [1, hidden])
        program.multiply(flat.name, inverse.name, into: scaled)
        let shaped = MILText.Tensor("w_final_norm_shaped", [1, hidden])
        program.reshape(weight.name, into: shaped, shape: [1, hidden])
        let normed = MILText.Tensor("normed", [1, hidden])
        program.multiply(scaled.name, shaped.name, into: normed)
        let logits = MILText.Tensor("logits", [1, vocab])
        program.matmul(normed.name, lmHead.name, into: logits, transposeY: true)
        program.setOutputs([logits])
        return program
    }
}
