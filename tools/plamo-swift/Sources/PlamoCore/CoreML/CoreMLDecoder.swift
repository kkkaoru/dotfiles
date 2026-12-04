import CoreML
import Foundation
import MLX

/// plamo3's whole decoder as chained Core ML blocks, driven from Swift with no Python anywhere.
///
/// The 89-op layer model is compiled once and serves every layer: its weights are model inputs, so
/// Swift binds each layer's tensors and carries the trimmed caches from block to block. That keeps
/// the plan small enough to run (a 1400-op plan tripped a composition-dependent BNNS fault) while
/// still executing every operation of the decoder inside Core ML — the two ends included, since
/// the embedding is a row copy and the final norm plus lm_head is a second small model.
public struct CoreMLDecoder {
    /// Which representation the decoder compiles. Resident weights are the default; input weights
    /// remain available for A/B checks and for a future fallback if a Core ML toolchain rejects
    /// blob-backed constants.
    internal enum WeightStorage {
        case resident
        case inputs
    }

    /// The constants every block binds: a single `-1`, the query scale, and the mask's dead value.
    internal enum Constant {
        internal static let negOne = "neg_one"
        internal static let scale = "attn_scale"
        internal static let mask = "mask"
        /// Large enough that a softmax weight over a dead row underflows to zero in fp16.
        internal static let maskedScore: Float = -30_000
    }

    internal let config: PlamoConfig
    /// One runtime per layer. Weight-input mode shares two compiled graphs; resident mode gives
    /// each layer its own compiled graph because its weights are baked into that graph.
    private let layers: [ProgramRuntime]
    private let head: ProgramRuntime
    /// Weight-input mode binds one dictionary per layer. Resident mode leaves these empty.
    private let layerWeights: [[String: MLMultiArray]]
    /// Weight-input mode binds the final norm and lm_head. Resident mode leaves this empty.
    private let headWeights: [String: MLMultiArray]
    internal let embedding: MLMultiArray
    private let rotary: [Rotary]
    /// Cache capacity per layer: the sliding window on sliding layers, the context on full ones.
    public let cacheLengths: [Int]
    private let uniqueCacheLengths: [Int]
    /// Cache rows per layer: the window plus the rows a chunk evicts before it appends.
    internal let slots: [Int]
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

    /// Tokens one prefill prediction carries. `PLAMO_COREML_CHUNK` overrides it for benchmarks.
    /// Measured on the 0.8b checkpoint: 500 tokens take 1468 ms at 32, 1204 ms at 64 and 712 ms at
    /// 128, and 128 still fits the caches and masks in memory.
    public static let defaultChunk = 128
    private let chunkSteps: Int
    /// The same layer graphs at `chunkSteps` tokens per prediction, so a prefill pays the graph's
    /// fixed per-prediction cost once per chunk instead of once per token.
    private let chunkLayers: [ProgramRuntime]
    /// Weight-input mode binds the chunk graphs' weights per prediction. Resident mode leaves
    /// this empty, because those weights are compiled into the model.
    private let chunkWeights: [[String: MLMultiArray]]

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
        // A chunk must leave room in the cache it trims, and a test's short context must not make
        // the chunk longer than the window it slides over.
        let requested = ProcessInfo.processInfo.environment["PLAMO_COREML_CHUNK"].flatMap(Int.init)
        let chunkSteps = min(
            max(requested ?? Self.defaultChunk, 1), max((lengths.min() ?? 1) - 1, 1))
        // A chunk evicts `chunkSteps` rows before it appends, so the cache keeps that many rows
        // fewer than the window plus one: the decode graphs share the layout.
        let slots = lengths.map { $0 + chunkSteps - 1 }
        // The chunk graphs return a zero `y` on the Neural Engine — their cache outputs stay
        // correct, so the ANE lowering drops the sequence path silently rather than failing. They
        // run on CPU and GPU instead, which agree with each other and with the per-token graphs.
        // Decode keeps `computeUnits`, because those graphs are correct on the ANE.
        let chunkLoader = DecoderLoader(
            config: config, arrays: arrays, compiler: compiler, computeUnits: .cpuAndGPU)
        let sets = try Self.programSets(
            weightStorage: weightStorage, loader: loader, chunkLoader: chunkLoader,
            lengths: lengths, chunkSteps: chunkSteps)
        let programs = sets.decode
        let chunkPrograms = sets.chunk

        self.config = config
        self.cacheLengths = lengths
        self.uniqueCacheLengths = Array(Set(lengths))
        self.slots = slots
        self.chunkSteps = chunkSteps
        self.chunkLayers = chunkPrograms.layers
        self.chunkWeights = chunkPrograms.layerWeights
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
        let caches = try Self.emptyCaches(slots: slots, config: config)
        self.emptyKeys = caches.keys
        self.emptyValues = caches.values
        self.keys = caches.keys
        self.values = caches.values
        let (masks, maskValid) = try Self.emptyMasks(
            lengths: lengths, chunkSteps: chunkSteps, config: config)
        self.masks = masks
        self.maskValid = maskValid
    }

    /// Drops the cache, so the next token starts a new sequence.
    public mutating func reset() {
        keys = emptyKeys
        values = emptyValues
        let groupSize = max(config.numAttentionHeads / max(config.numKeyValueHeads, 1), 1)
        for (length, mask) in masks {
            let rows = length + chunkSteps - 1
            let pointer = mask.dataPointer.bindMemory(
                to: Float16.self, capacity: groupSize * rows)
            for index in 0..<(groupSize * rows) {
                pointer[index] = Float16(Constant.maskedScore)
            }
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
        let groupSize = max(config.numAttentionHeads / max(config.numKeyValueHeads, 1), 1)
        for length in uniqueCacheLengths {
            let rows = length + chunkSteps - 1
            let valid = min(seen + 1, rows, length)
            let previous = maskValid[length] ?? 0
            if valid > previous, let mask = masks[length] {
                let pointer = mask.dataPointer.bindMemory(
                    to: Float16.self, capacity: groupSize * rows)
                for group in 0..<groupSize {
                    let base = group * rows
                    for index in (rows - valid)..<(rows - previous) { pointer[base + index] = 0 }
                }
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
                    let made = try ropeTable(layer: index, positions: [seen], pad: 0)
                    fullTables = made
                    tables = made
                }
            } else {
                if let cached = slidingTables {
                    tables = cached
                } else {
                    let made = try ropeTable(layer: index, positions: [seen], pad: 0)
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
        try headArgmax(prefillHidden(prompt))
    }

    /// Prefills `prompt` and returns the logits after its last token. Only the last token pays for
    /// the vocabulary projection, which is the expensive part of a step.
    ///
    /// The prompt runs through the chunk graphs, `chunkSteps` tokens per prediction. The first
    /// chunk takes the remainder of the division, so every later chunk is full and a prompt costs
    /// `ceil(count / chunkSteps)` predictions rather than one per token.
    public mutating func prefill(_ prompt: [Int32]) throws -> [Float] {
        try headLogits(prefillHidden(prompt))
    }

    /// Runs the prompt through the chunk graphs and returns the last token's hidden state.
    private mutating func prefillHidden(_ prompt: [Int32]) throws -> MLMultiArray {
        reset()
        guard !prompt.isEmpty else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        let ids = prompt.map(Int.init)
        var index = ids.count % chunkSteps
        var hidden: MLMultiArray?
        if index > 0 { hidden = try chunkPass(Array(ids[0..<index])) }
        while index < ids.count {
            let end = min(index + chunkSteps, ids.count)
            hidden = try chunkPass(Array(ids[index..<end]))
            index = end
        }
        guard let last = hidden else {
            throw PlamoError.invalidRequest(reason: "empty token list")
        }
        return last
    }

    /// Runs `tokens` as one prediction and returns the last row's hidden state.
    ///
    /// The graph always carries `chunkSteps` rows, so a short chunk is padded in front. The pad
    /// rows take position 0 and sit before the sequence's own first token, which is exactly the
    /// dead region the mask already drops, so they change no real token's attention.
    private mutating func chunkPass(_ tokens: [Int]) throws -> MLMultiArray {
        let steps = chunkSteps
        let pad = steps - tokens.count
        let end = seen + tokens.count - 1
        let positions = (0..<steps).map { max(seen + $0 - pad, 0) }
        var hidden = try embeddingChunk(tokens, pad: pad, steps: steps)
        var masks = [Int: MLMultiArray]()
        for length in Set(cacheLengths) {
            masks[length] = try maskArray(
                end: end, queries: positions, slots: length + chunkSteps - 1, window: length)
        }
        let tables = try (0..<chunkLayers.count).map { index in
            try ropeTable(layer: index, positions: Array(seen..<(seen + tokens.count)), pad: pad)
        }
        for index in 0..<chunkLayers.count {
            var inputs = chunkWeights[index]
            inputs["x"] = hidden
            inputs["cos"] = tables[index].0
            inputs["sin"] = tables[index].1
            inputs[Constant.negOne] = negOne
            inputs[Constant.scale] = scale
            inputs[Constant.mask] = masks[cacheLengths[index]]
            inputs["k_cache"] = keys[index]
            inputs["v_cache"] = values[index]
            let output = try chunkLayers[index].predict(inputs)
            guard let y = output["y"], let keptKeys = output["keys_trimmed"],
                let keptValues = output["values_trimmed"]
            else { throw PlamoError.missingModelFile("decoder layer outputs") }
            hidden = y
            keys[index] = keptKeys
            values[index] = keptValues
        }
        seen += tokens.count
        return try lastRow(hidden, steps: steps)
    }

    /// The RoPE tables for `positions`, shaped as the graph's `[1, steps, headDim]` inputs, with
    /// the padding rows in front repeating the first position.
    private func ropeTable(
        layer index: Int, positions: [Int], pad: Int
    ) throws -> (MLMultiArray, MLMultiArray) {
        let (cos, sin) = try rotary[index].cosSin(positions: positions)
        let steps = positions.count + pad
        return (
            try Self.paddedTable(cos, pad: pad, steps: steps, headDim: config.headDim),
            try Self.paddedTable(sin, pad: pad, steps: steps, headDim: config.headDim)
        )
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
}
