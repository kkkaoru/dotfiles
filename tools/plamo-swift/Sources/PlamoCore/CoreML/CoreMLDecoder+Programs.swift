import CoreML
import Foundation
import MLX

extension CoreMLDecoder {

    /// The decode and chunk program sets for one weight representation.
    internal static func programSets(
        weightStorage: WeightStorage, loader: DecoderLoader, chunkLoader: DecoderLoader,
        lengths: [Int], chunkSteps: Int
    ) throws -> (decode: DecoderPrograms, chunk: DecoderPrograms) {
        let slidingLength = lengths.min() ?? 1
        let fullLength = lengths.max() ?? slidingLength
        let slots = lengths.map { $0 + chunkSteps - 1 }
        switch weightStorage {
        case .resident:
            let decode = try loader.resident(lengths: lengths, slots: slots)
            let chunk = try chunkLoader.resident(
                lengths: lengths, slots: slots, steps: chunkSteps)
            return (decode, chunk)
        case .inputs:
            let decode = try loader.inputs(
                lengths: lengths, slidingLength: slidingLength,
                slidingSlots: slidingLength + chunkSteps - 1, fullLength: fullLength,
                fullSlots: fullLength + chunkSteps - 1)
            let chunk = try chunkLoader.inputs(
                lengths: lengths, slidingLength: slidingLength,
                slidingSlots: slidingLength + chunkSteps - 1, fullLength: fullLength,
                fullSlots: fullLength + chunkSteps - 1, steps: chunkSteps)
            return (decode, chunk)
        }
    }
    /// The layer program's text, which is the same for every layer: only the weight names differ.
    internal static func layerText(
        config: PlamoConfig, index: Int, cacheLength: Int, slots: Int, steps: Int = 1
    ) throws -> String {
        DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: index),
            cacheLength: cacheLength, slots: slots, steps: steps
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
    internal static func emptyCaches(
        slots: [Int], config: PlamoConfig
    ) throws -> (keys: [MLMultiArray], values: [MLMultiArray]) {
        var keys = [MLMultiArray]()
        var values = [MLMultiArray]()
        for length in slots {
            let shape = [1, config.numKeyValueHeads, length, config.headDim]
            let zero = try MLMultiArray.fp16(
                [Float](repeating: 0, count: length * config.numKeyValueHeads * config.headDim),
                shape: shape)
            keys.append(zero)
            values.append(zero)
        }
        return (keys, values)
    }

    /// One reusable attention mask per distinct cache length, all dead, plus the valid-row count.
    ///
    /// A decode step only flips one row per mask, so the array is built once and advanced in place.
    internal static func emptyMasks(
        lengths: [Int], chunkSteps: Int, config: PlamoConfig
    ) throws -> (masks: [Int: MLMultiArray], valid: [Int: Int]) {
        let groupSize = max(config.numAttentionHeads / max(config.numKeyValueHeads, 1), 1)
        var masks = [Int: MLMultiArray]()
        var valid = [Int: Int]()
        for length in Set(lengths) {
            let rows = length + chunkSteps - 1
            masks[length] = try MLMultiArray.fp16(
                [Float](repeating: Constant.maskedScore, count: groupSize * rows),
                shape: [1, groupSize, rows])
            valid[length] = 0
        }
        return (masks, valid)
    }

    /// The `[1, steps, hidden]` input for a chunk: `pad` zero rows, then each token's row.
    internal func embeddingChunk(_ tokens: [Int], pad: Int, steps: Int) throws -> MLMultiArray {
        let hidden = config.hiddenSize
        let source = embedding.dataPointer.bindMemory(
            to: UInt16.self, capacity: config.vocabSize * hidden)
        let result = try MLMultiArray(
            shape: [1, steps, hidden].map { NSNumber(value: $0) }, dataType: .float16)
        let destination = result.dataPointer.bindMemory(
            to: UInt16.self, capacity: steps * hidden)
        for index in 0..<(pad * hidden) { destination[index] = 0 }
        for (offset, token) in tokens.enumerated() {
            guard token >= 0, token < config.vocabSize else {
                throw PlamoError.invalidConfig(field: "token")
            }
            let row = (pad + offset) * hidden
            for index in 0..<hidden { destination[row + index] = source[token * hidden + index] }
        }
        return result
    }

    /// The last row of a chunk's `[1, steps, hidden]` output, as the head's `[1, 1, hidden]`.
    internal func lastRow(_ y: MLMultiArray, steps: Int) throws -> MLMultiArray {
        let hidden = config.hiddenSize
        let result = try MLMultiArray(
            shape: [1, 1, hidden].map { NSNumber(value: $0) }, dataType: .float16)
        let source = y.dataPointer.bindMemory(to: UInt16.self, capacity: steps * hidden)
        let destination = result.dataPointer.bindMemory(to: UInt16.self, capacity: hidden)
        let base = (steps - 1) * hidden
        for index in 0..<hidden { destination[index] = source[base + index] }
        return result
    }

    /// Zero for a cache row the query may read, the dead value for a row it may not.
    ///
    /// A cache row's position counts backwards from `end`, the last row. A row is readable when its
    /// position is inside the sequence (`>= 0`) and at or before the query. That one rule makes the
    /// mask causal, drops the rows a window has not reached, and hides the padding a short first
    /// chunk carries in front of the prompt.
    internal func maskArray(
        end: Int, queries: [Int], slots: Int, window: Int
    ) throws -> MLMultiArray {
        let groupSize = max(config.numAttentionHeads / max(config.numKeyValueHeads, 1), 1)
        let steps = queries.count
        let array = try MLMultiArray(
            shape: [1, groupSize * steps, slots].map { NSNumber(value: $0) }, dataType: .float16)
        let bits = array.dataPointer.bindMemory(
            to: UInt16.self, capacity: groupSize * steps * slots)
        let dead = Float16(Constant.maskedScore).bitPattern
        for index in 0..<(groupSize * steps * slots) { bits[index] = dead }
        for (step, query) in queries.enumerated() {
            // A row must sit inside the sequence, at or before the query, and inside the window —
            // and the window reaches `window` positions back from each query's own position, so a
            // chunk's first query may read rows its last one must not.
            let low = max(0, max(slots - 1 - end, slots - end + query - window))
            let high = min(slots - 1, slots - 1 - end + query)
            guard high >= low else { continue }
            for group in 0..<groupSize {
                let base = (group * steps + step) * slots
                for row in low...high { bits[base + row] = 0 }
            }
        }
        return array
    }

    /// `[1, 1, count, headDim]` to `[1, steps, headDim]`, the pad rows repeating the first row.
    internal static func paddedTable(
        _ value: MLXArray, pad: Int, steps: Int, headDim: Int
    ) throws -> MLMultiArray {
        let count = steps - pad
        let source = try half(value, shape: [1, 1, count, headDim])
        let result = try MLMultiArray(
            shape: [1, steps, headDim].map { NSNumber(value: $0) }, dataType: .float16)
        let from = source.dataPointer.bindMemory(to: UInt16.self, capacity: count * headDim)
        let to = result.dataPointer.bindMemory(to: UInt16.self, capacity: steps * headDim)
        for row in 0..<steps {
            let origin = row < pad ? 0 : (row - pad) * headDim
            for column in 0..<headDim { to[row * headDim + column] = from[origin + column] }
        }
        return result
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
