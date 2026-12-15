import CoreML
import Foundation
import MLX

/// The compiled programs and bound weights one decoder needs.
internal struct DecoderPrograms {
    internal let layers: [ProgramRuntime]
    internal let layerWeights: [[String: MLMultiArray]]
}

/// Builds a decoder's programs in the selected weight representation.
internal struct DecoderLoader {
    /// The fp16 weight blobs already built for a layer. The decode and chunk graphs carry the same
    /// tensors and differ only in their activation shapes, so sharing them halves the dequantize
    /// work and the 380 MB of transient buffers a load holds.
    internal final class WeightCache {
        internal var entries: [Int: [MILBlob.Entry]] = [:]

        internal func entries(
            index: Int, build: () throws -> [MILBlob.Entry]
        ) throws -> [MILBlob.Entry] {
            if let cached = entries[index] { return cached }
            let built = try build()
            entries[index] = built
            return built
        }
    }

    internal let config: PlamoConfig
    internal let arrays: [String: MLXArray]
    internal let compiler: ProgramCompiler
    internal let computeUnits: MLComputeUnits
    internal let cache: WeightCache

    internal init(
        config: PlamoConfig, arrays: [String: MLXArray], compiler: ProgramCompiler,
        computeUnits: MLComputeUnits, cache: WeightCache = WeightCache()
    ) {
        self.config = config
        self.arrays = arrays
        self.compiler = compiler
        self.computeUnits = computeUnits
        self.cache = cache
    }

    /// One compiled artifact per layer, with that layer's weights baked in as constants.
    internal func resident(
        lengths: [Int], slots: [Int], steps: Int = 1
    ) throws -> DecoderPrograms {
        let layers = try (0..<config.numHiddenLayers).map { index in
            try residentLayer(
                index: index, cacheLength: lengths[index], slots: slots[index], steps: steps)
        }
        return DecoderPrograms(
            layers: layers,
            layerWeights: Array(repeating: [:], count: config.numHiddenLayers))
    }

    /// Two shared layer artifacts, with every weight bound per prediction.
    internal func inputs(
        lengths: [Int], slidingLength: Int, slidingSlots: Int, fullLength: Int, fullSlots: Int,
        steps: Int = 1
    ) throws -> DecoderPrograms {
        let suffix = steps > 1 ? "-chunk" : ""
        let layerText = try CoreMLDecoder.layerText(
            config: config, index: 0, cacheLength: slidingLength, slots: slidingSlots, steps: steps)
        let layer = try ProgramRuntime(
            url: compiler.compile(layerText, name: "decoder-layer\(suffix)"),
            computeUnits: computeUnits)
        let fullLayer: ProgramRuntime?
        if fullLength != slidingLength {
            let text = try CoreMLDecoder.layerText(
                config: config, index: 0, cacheLength: fullLength, slots: fullSlots, steps: steps)
            fullLayer = try ProgramRuntime(
                url: compiler.compile(text, name: "decoder-layer-full\(suffix)"),
                computeUnits: computeUnits)
        } else {
            fullLayer = nil
        }
        let layers = (0..<config.numHiddenLayers).map { index in
            let isFull = (index + 1).isMultiple(of: max(config.slidingWindowPattern, 1))
            return isFull ? (fullLayer ?? layer) : layer
        }
        let layerWeights = try (0..<config.numHiddenLayers).map { index in
            try CoreMLDecoder.bindLayer(
                config: config, index: index, cacheLength: lengths[index], arrays: arrays)
        }
        return DecoderPrograms(layers: layers, layerWeights: layerWeights)
    }

    private func residentLayer(
        index: Int, cacheLength: Int, slots: Int, steps: Int
    ) throws -> ProgramRuntime {
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: index),
            cacheLength: cacheLength, slots: slots, steps: steps)
        let entries = try cache.entries(index: index) {
            var entries: [MILBlob.Entry] = []
            for weight in graph.weightInputs {
                let data = try CoreMLDecoder.tensorData(
                    weight.checkpoint, shape: weight.shape, arrays: arrays, offset: weight.offset)
                entries.append(MILBlob.Entry(dataType: 1, data: data))
            }
            return entries
        }
        let blob = MILBlob(entries: entries)
        var offsets: [String: UInt64] = [:]
        for (weight, offset) in zip(graph.weightInputs, blob.offsets) {
            offsets[weight.input] = offset
        }
        let text = graph.renderResident(weightOffsets: offsets)
        let suffix = steps > 1 ? "-chunk\(steps)" : ""
        let url = try compiler.compile(
            text, name: "decoder-layer-resident-\(index)\(suffix)", weightBlob: blob.data)
        return try ProgramRuntime(url: url, computeUnits: computeUnits)
    }
}
