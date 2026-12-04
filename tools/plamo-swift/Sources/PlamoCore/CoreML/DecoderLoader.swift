import CoreML
import Foundation
import MLX

/// The compiled programs and bound weights one decoder needs.
internal struct DecoderPrograms {
    internal let layers: [ProgramRuntime]
    internal let layerWeights: [[String: MLMultiArray]]
    internal let head: ProgramRuntime
    internal let headWeights: [String: MLMultiArray]
}

/// Builds a decoder's programs in the selected weight representation.
internal struct DecoderLoader {
    internal let config: PlamoConfig
    internal let arrays: [String: MLXArray]
    internal let compiler: ProgramCompiler
    internal let computeUnits: MLComputeUnits

    /// One compiled artifact per layer, with that layer's weights baked in as constants.
    internal func resident(lengths: [Int], slots: [Int], steps: Int = 1) throws -> DecoderPrograms {
        let layers = try (0..<config.numHiddenLayers).map { index in
            try residentLayer(
                index: index, cacheLength: lengths[index], slots: slots[index], steps: steps)
        }
        return DecoderPrograms(
            layers: layers,
            layerWeights: Array(repeating: [:], count: config.numHiddenLayers),
            head: try residentHead(),
            headWeights: [:])
    }

    /// Two shared layer artifacts and one head artifact, with every weight bound per prediction.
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
        let head = try ProgramRuntime(
            url: compiler.compile(
                CoreMLDecoder.headProgram(config: config).render(), name: "decoder-head"),
            computeUnits: computeUnits)
        let headWeights = [
            "w_final_norm": try CoreMLDecoder.tensor(
                "model.norm.weight", shape: [config.hiddenSize], arrays: arrays, offset: 1),
            "w_lm_head": try CoreMLDecoder.tensor(
                "lm_head.weight", shape: [config.vocabSize, config.hiddenSize], arrays: arrays),
        ]
        return DecoderPrograms(
            layers: layers, layerWeights: layerWeights, head: head, headWeights: headWeights)
    }

    private func residentLayer(
        index: Int, cacheLength: Int, slots: Int, steps: Int
    ) throws -> ProgramRuntime {
        let graph = DecoderLayerGraph(
            config: config, weights: .init(prefix: "model", layer: index),
            cacheLength: cacheLength, slots: slots, steps: steps)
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
        let text = graph.renderResident(weightOffsets: offsets)
        let suffix = steps > 1 ? "-chunk\(steps)" : ""
        let url = try compiler.compile(
            text, name: "decoder-layer-resident-\(index)\(suffix)", weightBlob: blob.data)
        return try ProgramRuntime(url: url, computeUnits: computeUnits)
    }

    private func residentHead() throws -> ProgramRuntime {
        let finalNorm = try CoreMLDecoder.tensorData(
            "model.norm.weight", shape: [config.hiddenSize], arrays: arrays, offset: 1)
        let lmHead = try CoreMLDecoder.tensorData(
            "lm_head.weight", shape: [config.vocabSize, config.hiddenSize], arrays: arrays)
        let blob = MILBlob(entries: [
            MILBlob.Entry(dataType: 1, data: finalNorm),
            MILBlob.Entry(dataType: 1, data: lmHead),
        ])
        let offsets = [
            "w_final_norm": blob.offsets[0],
            "w_lm_head": blob.offsets[1],
        ]
        let program = CoreMLDecoder.headProgram(config: config, weightOffsets: offsets)
        let url = try compiler.compile(
            program.render(), name: "decoder-head-resident", weightBlob: blob.data)
        return try ProgramRuntime(url: url, computeUnits: computeUnits)
    }
}
