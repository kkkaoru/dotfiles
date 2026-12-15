import Foundation
import MLX

// Silu and the gate multiply in one compiled Metal kernel, the same shape mlx.nn.silu uses. The
// split stays outside: shapeless compilation cannot infer its output shapes.
private let compiledSwiGLU: @Sendable (MLXArray, MLXArray) -> MLXArray = compile(shapeless: true) {
    gate, up in gate * sigmoid(gate) * up
}

/// PLaMo 3 in MLX Swift: the same weights, the same arithmetic, and the KV cache trimmed to the
/// sliding window so a long conversation does not grow without bound.

public final class PlamoModel {
    /// One transformer block's weights, already in the activation dtype.
    public struct Layer {
        // Norm weights carry their offsets, baked in at load in the activation dtype.
        internal let preMixerNorm: MLXArray
        internal let postMixerNorm: MLXArray
        internal let preMLPNorm: MLXArray
        internal let postMLPNorm: MLXArray
        internal let qkNorm: QKNormRoPE
        internal let qkv: Quant
        internal let oProj: Quant
        internal let gateUp: Quant
        internal let downProj: Quant
        internal let fullAttention: Bool
        internal let rotary: Rotary
    }

    private struct Cache {
        var keys: MLXArray
        var values: MLXArray
    }

    /// The checkpoint's shape.
    public let config: PlamoConfig
    private let layers: [Layer]
    private let embedTokens: Quant
    private let finalNorm: MLXArray
    private let lmHead: Quant
    /// `rmsNormEps` as a 0-dim array, reused by every fused norm kernel instead of allocating one
    /// scalar per call.
    private let eps: MLXArray
    private var caches: [Cache?]
    private var seen = 0
    /// The packed cache these weights were adopted from, so its pages can be returned once they are
    /// no longer pointed into.
    public let mapping: Packed.Mapping?

    /// Loads `config.json` and `model.safetensors` from `directory`. A packed cache beside the
    /// checkpoint is adopted without copying; otherwise MLX's own loader reads the checkpoint.
    public static func load(directory: URL) throws -> PlamoModel {
        let config = try PlamoConfig.load(directory: directory)
        let url = directory.appendingPathComponent("model.safetensors")
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw PlamoError.missingModelFile("model.safetensors")
        }
        if let packed = Packed.loadCurrent(checkpoint: url) {
            Timing.mark("reload.packed")
            return try PlamoModel.make(
                config: config, arrays: packed.arrays, mapping: packed.mapping)
        }
        let arrays = try loadArrays(url: url)
        Timing.mark("reload.arrays")
        return try PlamoModel.make(config: config, arrays: arrays)
    }

    /// Builds the model from named arrays: the checkpoint loader and the tests' tiny fixtures
    /// differ only in where the arrays come from. A missing tensor is reported by name.
    public static func make(
        config: PlamoConfig, arrays: [String: MLXArray], mapping: Packed.Mapping? = nil
    ) throws -> PlamoModel {
        try config.validate()
        func array(_ name: String) throws -> MLXArray {
            guard let value = arrays[name] else { throw PlamoError.missingModelFile(name) }
            return value
        }
        func shifted(_ name: String, _ offset: Float, _ dtype: DType) throws -> MLXArray {
            (try array(name) + offset).asType(dtype)
        }

        let embedTokens = try Quant(arrays: arrays, prefix: "model.embed_tokens")
        let dtype = embedTokens.activationDType
        guard let fullParameters = config.ropeParameters["full_attention"],
            let slidingParameters = config.ropeParameters["sliding_attention"]
        else {
            throw PlamoError.invalidConfig(field: "rope_parameters")
        }
        let full = Rotary(fullParameters)
        let sliding = Rotary(slidingParameters)
        let eps = MLXArray(config.rmsNormEps)

        var layers = [Layer]()
        layers.reserveCapacity(config.numHiddenLayers)
        for index in 0..<config.numHiddenLayers {
            let base = "model.layers.layers.\(index)"
            let fullAttention = (index + 1).isMultiple(of: config.slidingWindowPattern)
            let rotary = fullAttention ? full : sliding
            layers.append(
                Layer(
                    preMixerNorm: try shifted("\(base).pre_mixer_norm.weight", 1, dtype),
                    postMixerNorm: try shifted("\(base).post_mixer_norm.weight", 1.0 / 5, dtype),
                    preMLPNorm: try shifted("\(base).pre_mlp_norm.weight", 1, dtype),
                    postMLPNorm: try shifted(
                        "\(base).post_mlp_norm.weight", 1 / pow(Float(5), 1.5), dtype),
                    qkNorm: QKNormRoPE(
                        qWeight: try shifted("\(base).mixer.q_norm.weight", 1, dtype),
                        kWeight: try shifted("\(base).mixer.k_norm.weight", 1, dtype),
                        eps: eps, logBase: rotary.logBase, heads: config.numAttentionHeads,
                        kvHeads: config.numKeyValueHeads, headDim: config.headDim),
                    qkv: try Quant(arrays: arrays, prefix: "\(base).mixer.qkv_proj"),
                    oProj: try Quant(arrays: arrays, prefix: "\(base).mixer.o_proj"),
                    gateUp: try Quant(arrays: arrays, prefix: "\(base).mlp.gate_up_proj"),
                    downProj: try Quant(arrays: arrays, prefix: "\(base).mlp.down_proj"),
                    fullAttention: fullAttention, rotary: rotary))
        }

        return PlamoModel(
            config: config,
            layers: layers,
            embedTokens: embedTokens,
            finalNorm: try shifted("model.norm.weight", 1, dtype),
            lmHead: try Quant(arrays: arrays, prefix: "lm_head"),
            mapping: mapping)
    }

    private init(
        config: PlamoConfig, layers: [Layer], embedTokens: Quant, finalNorm: MLXArray,
        lmHead: Quant,
        mapping: Packed.Mapping?
    ) {
        self.config = config
        self.mapping = mapping
        self.layers = layers
        self.embedTokens = embedTokens
        self.finalNorm = finalNorm
        self.lmHead = lmHead
        self.eps = MLXArray(config.rmsNormEps)
        self.caches = Array(repeating: nil, count: config.numHiddenLayers)
    }

    /// Drops the KV cache, so the next call prefills from scratch.
    public func resetCache() {
        caches = Array(repeating: nil, count: config.numHiddenLayers)
        seen = 0
    }

    /// Positions the cache has consumed; the next token's RoPE positions start here.
    public var position: Int { seen }

    /// logits of the last position, and the KV cache grows by `ids.count` tokens.
    public func logits(
        ids: [Int32], onStage: ((String, MLXArray) -> Void)? = nil
    ) throws -> MLXArray {
        guard !ids.isEmpty else { throw PlamoError.invalidRequest(reason: "empty token list") }
        let length = ids.count
        let hidden = embedTokens.embed(MLXArray(ids)).reshaped([1, length, config.hiddenSize])
        return try forward(hidden, length: length, onStage: onStage)
    }

    /// The same pass for one token given as an array: a decode loop can feed the previous step's
    /// `argMax` straight back in and keep the whole chain on the GPU until it needs the values.
    public func logits(token: MLXArray) throws -> MLXArray {
        let hidden = embedTokens.embed(token).reshaped([1, 1, config.hiddenSize])
        return try forward(hidden, length: 1, onStage: nil)
    }

    private func forward(
        _ embedded: MLXArray, length: Int, onStage: ((String, MLXArray) -> Void)?
    ) throws -> MLXArray {
        var hidden = embedded
        onStage?("embed", hidden)
        let start = seen
        // One sliding mask for the whole pass instead of one per layer: every sliding layer used to
        // rebuild the same [queries][keys] values. Full-attention layers let the attention kernel
        // apply its own causal mask instead of materialising one.
        let sliding = slidingMask(queries: length, start: start)
        let offset = MLXArray(Int32(start))

        // Each block's two residual adds are fused with the norms around them, including the
        // final norm after the last block, so a block runs 4 norms and 2 adds in 2 kernels.
        var h = norm(hidden, layers[0].preMixerNorm)
        for (index, layer) in layers.enumerated() {
            onStage?("L\(index).pre_mixer", h)
            let residual = hidden
            h = try attention(
                h, layer: layer, index: index, offset: offset,
                mask: layer.fullAttention ? (length > 1 ? .causal : .none) : sliding)
            onStage?("L\(index).mixer", h)
            let mixed = fusedNormAddNorm(
                residual, h, layer.postMixerNorm, layer.preMLPNorm, eps: eps)
            hidden = mixed.sum
            h = mlp(mixed.normed, layer: layer)
            onStage?("L\(index).mlp", h)
            let nextNorm = index + 1 < layers.count ? layers[index + 1].preMixerNorm : finalNorm
            let normalized = fusedNormAddNorm(hidden, h, layer.postMLPNorm, nextNorm, eps: eps)
            hidden = normalized.sum
            h = normalized.normed
        }
        seen += length

        // `h` is the last block's post-MLP hidden state normalized by `finalNorm`.
        let last = h[0..., (length - 1)..<length, 0...]
        return lmHead.matmul(last)
    }

    /// The mask a sliding layer needs. A pass no longer than the window attends causally to every
    /// key, so the attention kernel's own causal mode covers it; only a longer pass needs an
    /// explicit block, built on the GPU from two integer ramps instead of a host float matrix.
    private func slidingMask(
        queries: Int, start: Int
    ) -> MLXFast.ScaledDotProductAttentionMaskMode {
        guard queries > 1 else { return .none }
        let total = start + queries
        if total <= config.windowSize { return .causal }
        let dtype = embedTokens.activationDType
        let query = MLXArray(start..<total).reshaped([queries, 1])
        let key = MLXArray(0..<total).reshaped([1, total])
        let allowed = (key .<= query) .&& (key .> query - config.windowSize)
        let zero = MLXArray(0, dtype: dtype)
        let blocked = MLXArray(-Float.infinity, dtype: dtype)
        return .array(
            which(allowed, zero, blocked).reshaped([1, 1, queries, total]))
    }

    private func norm(_ x: MLXArray, _ weight: MLXArray) -> MLXArray {
        MLXFast.rmsNorm(x, weight: weight, eps: config.rmsNormEps)
    }

    private func attention(
        _ x: MLXArray, layer: Layer, index: Int, offset: MLXArray,
        mask: MLXFast.ScaledDotProductAttentionMaskMode
    ) throws -> MLXArray {
        let heads = config.numAttentionHeads
        let kvHeads = config.numKeyValueHeads
        let headDim = config.headDim
        let length = x.dim(1)
        let qDim = heads * headDim
        let kvDim = kvHeads * headDim

        let qkv = layer.qkv.matmul(x).reshaped([length, qDim + 2 * kvDim])
        // The q/k norm and rotation happen in one kernel on the new tokens before they join the
        // cache. A cached key keeps the rotation it was written with, so a decode step touches one
        // token per layer instead of re-rotating every cached key on every step; a trimmed sliding
        // cache keeps the rotation its surviving tokens already carry.
        let rotated = layer.qkNorm(qkv, offset: offset)
        let q = rotated.q.reshaped([1, length, heads, headDim]).transposed(0, 2, 1, 3)
        var k = rotated.k.reshaped([1, length, kvHeads, headDim]).transposed(0, 2, 1, 3)
        var v = rotated.v.reshaped([1, length, kvHeads, headDim]).transposed(0, 2, 1, 3)

        if let cache = caches[index] {
            k = concatenated([cache.keys, k], axis: 2)
            v = concatenated([cache.values, v], axis: 2)
        }
        // A decode step trims before attention: its one query must not see the key that just left
        // the window, and it carries no mask to exclude it. A prefill keeps every key for the pass
        // — the mask gives each query its own window — and trims afterwards. Trimming first left
        // the early query rows attending to the oldest surviving key, which for a prompt longer
        // than `windowSize` is a token in their future.
        let trimsAfter = length > 1
        if !trimsAfter, !layer.fullAttention, k.dim(2) > config.windowSize {
            let keep = k.dim(2) - config.windowSize
            k = k[0..., 0..., keep..., 0...]
            v = v[0..., 0..., keep..., 0...]
        }

        // One query token attends to every cached key, and a trimmed sliding cache holds at most
        // `windowSize` of them, so only a multi-token prefill needs a mask — and that one is built
        // once for the whole pass.
        var out = MLXFast.scaledDotProductAttention(
            queries: q, keys: k, values: v, scale: 1 / Float(headDim).squareRoot(), mask: mask)
        if trimsAfter, !layer.fullAttention, k.dim(2) > config.windowSize {
            let keep = k.dim(2) - config.windowSize
            k = k[0..., 0..., keep..., 0...]
            v = v[0..., 0..., keep..., 0...]
        }
        caches[index] = Cache(keys: k, values: v)
        out = out.transposed(0, 2, 1, 3).reshaped([1, length, qDim])
        return layer.oProj.matmul(out)
    }

    private func mlp(_ x: MLXArray, layer: Layer) -> MLXArray {
        let parts = layer.gateUp.matmul(x).split(parts: 2, axis: -1)
        return layer.downProj.matmul(compiledSwiGLU(parts[0], parts[1]))
    }

    /// How many decode steps one graph carries. Reading each token back to the host costs about
    /// 0.2 ms, and chaining removes one such round trip per step, but a pending step keeps its
    /// activations and its KV copy alive: two steps per graph measured 0.0504 s per completion
    /// against 0.0531 s with a sync per token (60 interleaved requests each), while four and eight
    /// measured 0.0417 s and 0.0499 s because they no longer fit the 32 MB Metal buffer cache.
    public static let decodeChunk = 2

    /// Greedy decode, one token at a time, stopping on any of `stopIDs`. The token stays an array
    /// between steps; the host reads a chunk at once and truncates it at a stop token, so the
    /// output is the same as a sync per token.
    public func generate(prompt: [Int32], maxTokens: Int, stopIDs: Set<Int32>) throws -> [Int32] {
        resetCache()
        // The request's KV arrays go back as soon as the answer is read: nothing reuses them, and
        // they are the largest arrays a request leaves behind.
        defer { resetCache() }
        var logits = try self.logits(ids: prompt)
        var produced = [Int32]()
        produced.reserveCapacity(maxTokens)
        while produced.count < maxTokens {
            let chunk = min(Self.decodeChunk, maxTokens - produced.count)
            var tokens = [MLXArray]()
            tokens.reserveCapacity(chunk)
            for _ in 0..<chunk {
                let next = logits.argMax(axis: -1)
                tokens.append(next)
                logits = try self.logits(token: next)
            }
            if produced.isEmpty { Timing.mark("gen.prefill") }
            // `asArray` evaluates the whole chain, so this is the one host round trip per chunk.
            for value in stacked(tokens).asArray(Int32.self) {
                if stopIDs.contains(value) { return produced }
                produced.append(value)
            }
        }
        return produced
    }
}
