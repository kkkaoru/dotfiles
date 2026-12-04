import Foundation

/// One weight the graph binds: the name the graph uses, the checkpoint's own name and the shape.
public struct WeightInput {
    /// The name inside the MIL text. A dot is not allowed: coremlc writes an input name into the
    /// MIL text unquoted, and MLModel then fails to parse the model.
    public let input: String
    /// The checkpoint's name for this weight.
    public let checkpoint: String
    /// The weight's shape, as the graph binds it.
    public let shape: [Int]
    /// The offset the checkpoint stores implicitly, added back when the weight is bound.
    ///
    /// The checkpoint keeps each norm weight as `stored = actual - offset`, and the MLX path adds
    /// it back in `PlamoModel.load`. Without the same offsets the Core ML path cannot produce the
    /// same tokens, because every RMSNorm would scale by the wrong amount.
    public var offset: Float = 0
}

/// The RoPE tables and the negation constant, as graph inputs rather than MIL immediates.
///
/// An immediate is a FLOAT16 blob inside the compiled model, and BNNS then faults writing through
/// it. Swift already computes the tables, so it can hold these too.
public struct RoPETables {
    /// The cosine table, `[1, steps, headDim]`.
    public let cos: String
    /// The sine table, `[1, steps, headDim]`.
    public let sin: String
    /// A single `-1`, for the half-pair swap.
    public let negOne: String
}

/// The two attention inputs that are not weights: the query scale and the cache-row mask.
public struct AttentionInputs {
    /// The query scale, `[1]`.
    public let scale: String
    /// The cache-row mask, `[1, groupSize * steps, slots]`.
    public let mask: String
}

/// The key and value caches this step reads and writes, as graph input and output.
public struct LayerCache {
    /// The key cache, `[1, kvHeads, slots, headDim]`.
    public let keys: String
    /// The value cache, `[1, kvHeads, slots, headDim]`.
    public let values: String
}

/// One decoder layer as an ML Program, carrying `steps` tokens per prediction.
///
/// `steps` is what separates the two shapes of the same arithmetic: one token is a decode step, and
/// a whole chunk is a prefill. A per-token prefill pays the graph's fixed per-prediction cost once
/// per token — measured at 55.7 ms for one 16-layer pass, against 0.81 ms per token for MLX's
/// batched matmuls — so the chunk form is what closes that gap.
public struct DecoderLayerGraph {
    /// The names the graph uses for one layer's tensors.
    public struct InputNames: Sendable {
        public let qkv = "w_qkv"
        public let output = "w_output"
        public let gateUp = "w_gate_up"
        public let down = "w_down"
        public let preMixerNorm = "w_pre_mixer_norm"
        public let postMixerNorm = "w_post_mixer_norm"
        public let preMLPNorm = "w_pre_mlp_norm"
        public let postMLPNorm = "w_post_mlp_norm"
        public let qNorm = "w_q_norm"
        public let kNorm = "w_k_norm"

        /// The fixed graph-side names above.
        public init() {}
    }

    /// The names and shapes of one layer's tensors, as the checkpoint spells them.
    public struct Weights {
        /// The fused qkv projection, `[hidden, q + 2 * kv]`.
        public let qkv: String
        /// The attention output projection, `[q, hidden]`.
        public let output: String
        /// The fused SwiGLU gate and up projection, `[hidden, 2 * intermediate]`.
        public let gateUp: String
        /// The MLP down projection, `[intermediate, hidden]`.
        public let down: String
        /// The norm before the attention block.
        public let preMixerNorm: String
        /// The norm after the attention residual.
        public let postMixerNorm: String
        /// The norm before the MLP.
        public let preMLPNorm: String
        /// The norm after the MLP residual.
        public let postMLPNorm: String
        /// The per-head norm on the queries.
        public let qNorm: String
        /// The per-head norm on the keys.
        public let kNorm: String

        /// The names the graph uses for those tensors.
        public let input: InputNames

        /// The checkpoint's names for one layer, under `prefix`.
        public init(prefix: String, layer: Int) {
            input = InputNames()
            let base = "\(prefix).layers.layers.\(layer)"
            qkv = "\(base).mixer.qkv_proj.weight"
            output = "\(base).mixer.o_proj.weight"
            gateUp = "\(base).mlp.gate_up_proj.weight"
            down = "\(base).mlp.down_proj.weight"
            preMixerNorm = "\(base).pre_mixer_norm.weight"
            postMixerNorm = "\(base).post_mixer_norm.weight"
            preMLPNorm = "\(base).pre_mlp_norm.weight"
            postMLPNorm = "\(base).post_mlp_norm.weight"
            qNorm = "\(base).mixer.q_norm.weight"
            kNorm = "\(base).mixer.k_norm.weight"
        }
    }

    /// The model configuration this layer reads its shapes from.
    public let config: PlamoConfig
    /// The layer's weights, as the checkpoint spells them.
    public let weights: Weights
    /// Cache rows the attention window can reach. A sliding layer holds `windowSize`; a full layer
    /// holds the whole context.
    public let cacheLength: Int
    /// Rows the cache stores. A chunk evicts `steps` rows before it appends, and its first query
    /// still needs the oldest of them, so the cache keeps `steps - 1` rows beyond the window. A
    /// decode graph is given the chunk's slot count too, so both graphs share one cache layout.
    public let slots: Int
    /// Tokens one prediction carries: 1 for a decode step, many for a prefill chunk.
    public let steps: Int

    /// One layer's graph for the given configuration, weights, window and chunk size.
    public init(
        config: PlamoConfig, weights: Weights, cacheLength: Int, slots: Int? = nil, steps: Int = 1
    ) {
        self.config = config
        self.weights = weights
        self.cacheLength = cacheLength
        self.steps = max(steps, 1)
        self.slots = slots ?? cacheLength + self.steps - 1
    }

    private var heads: Int { config.numAttentionHeads }
    private var kvHeads: Int { config.numKeyValueHeads }
    private var groupSize: Int { max(heads / max(kvHeads, 1), 1) }
    private var headDim: Int { config.headDim }
    private var hidden: Int { config.hiddenSize }
    private var qDim: Int { heads * headDim }
    private var kvDim: Int { kvHeads * headDim }
    private var half: Int { headDim / 2 }

    /// The graph: `x` in, `y` out, with the caches and every weight as inputs.
    public func render() -> String { buildProgram().render() }

    /// The graph with weights as compile-time constants in `weight.bin`.
    internal func renderResident(weightOffsets: [String: UInt64]) -> String {
        buildProgram(weightOffsets: weightOffsets).render()
    }

    /// The graph's weight inputs, in the order the checkpoint names them.
    internal var weightInputs: [WeightInput] {
        [
            WeightInput(
                input: weights.input.qkv, checkpoint: weights.qkv,
                shape: [qDim + 2 * kvDim, hidden]),
            WeightInput(
                input: weights.input.output, checkpoint: weights.output, shape: [hidden, qDim]),
            WeightInput(
                input: weights.input.gateUp, checkpoint: weights.gateUp,
                shape: [2 * config.intermediateSize, hidden]),
            WeightInput(
                input: weights.input.down, checkpoint: weights.down,
                shape: [hidden, config.intermediateSize]),
            WeightInput(
                input: weights.input.preMixerNorm, checkpoint: weights.preMixerNorm,
                shape: [hidden], offset: 1),
            WeightInput(
                input: weights.input.postMixerNorm, checkpoint: weights.postMixerNorm,
                shape: [hidden], offset: 1.0 / 5),
            WeightInput(
                input: weights.input.preMLPNorm, checkpoint: weights.preMLPNorm, shape: [hidden],
                offset: 1),
            WeightInput(
                input: weights.input.postMLPNorm, checkpoint: weights.postMLPNorm, shape: [hidden],
                offset: 1 / pow(Float(5), 1.5)),
            WeightInput(
                input: weights.input.qNorm, checkpoint: weights.qNorm, shape: [headDim], offset: 1),
            WeightInput(
                input: weights.input.kNorm, checkpoint: weights.kNorm, shape: [headDim], offset: 1),
        ]
    }

    /// The same graph, optionally cut short so a failing operation can be found by bisection.
    ///
    /// When `weightOffsets` is present, every weight is emitted as a `const` backed by the model's
    /// `weights/weight.bin` instead of a prediction input. The offsets are keyed by graph input
    /// name and come from `MILBlob.offsets` in `weightInputs` order.
    internal func buildProgram(
        truncateTo ops: Int? = nil, weightOffsets: [String: UInt64]? = nil
    ) -> MILText {
        var program = MILText()
        let x = MILText.Tensor("x", [1, steps, hidden])
        let rope = RoPETables(cos: "cos", sin: "sin", negOne: "neg_one")
        let scale = "attn_scale"
        let mask = "mask"
        let scalars = AttentionInputs(scale: scale, mask: mask)
        let cache = LayerCache(keys: "k_cache", values: "v_cache")
        for weight in weightInputs {
            let tensor = MILText.Tensor(weight.input, weight.shape)
            if let offset = weightOffsets?[weight.input] {
                program.constant(tensor, fileName: "@model_path/weights/weight.bin", offset: offset)
            } else {
                program.addInput(tensor)
            }
            program.annotate("\(weight.input) = \(weight.checkpoint)")
        }
        for tensor in [
            x, MILText.Tensor(rope.cos, [1, steps, headDim]),
            MILText.Tensor(rope.sin, [1, steps, headDim]), MILText.Tensor(rope.negOne, [1]),
            MILText.Tensor(scale, [1]),
            // Zero for a cache row that holds a real token, a large negative value for a row the
            // window has not reached yet: without it the first tokens attend over empty rows.
            // One row per query, because a chunk's queries each stop at a different cache row.
            MILText.Tensor(mask, [1, groupSize * steps, slots]),
            MILText.Tensor(cache.keys, [1, kvHeads, slots, headDim]),
            MILText.Tensor(cache.values, [1, kvHeads, slots, headDim]),
        ] {
            program.addInput(tensor)
        }

        // Every matmul stays rank 2 or 3: the plan builder rejects a rank-4 matmul (error -14).
        // So the sequence is the leading axis here, and only the caches keep the batch axis.
        let x2 = MILText.Tensor("x2", [steps, hidden])
        program.reshape(x.name, into: x2, shape: [steps, hidden])

        let pre = normalized(
            program: &program, name: "pre_mixer", x: x2, weight: weights.input.preMixerNorm,
            into: MILText.Tensor("pre_mixer_out", [steps, hidden]))
        let attended = attention(
            program: &program, x: pre, rope: rope, scalars: scalars, cache: cache)
        // PLaMo applies the post-mixer norm to the attention output, then adds the residual.
        // Normalizing `x + attention` (the usual pre-norm transformer shape) produces different
        // logits, so this order is part of the model, not a simplification.
        let postMixer = normalized(
            program: &program, name: "post_mixer", x: attended.mixed,
            weight: weights.input.postMixerNorm,
            into: MILText.Tensor("post_mixer_out", [steps, hidden]))
        let hiddenAfterMixer = MILText.Tensor("hidden_after_mixer", [steps, hidden])
        program.add(x2.name, postMixer.name, into: hiddenAfterMixer)

        let preMLP = normalized(
            program: &program, name: "pre_mlp", x: hiddenAfterMixer,
            weight: weights.input.preMLPNorm, into: MILText.Tensor("pre_mlp_out", [steps, hidden]))
        let mlp = mlp(program: &program, x: preMLP)
        let postMLP = normalized(
            program: &program, name: "post_mlp", x: mlp, weight: weights.input.postMLPNorm,
            into: MILText.Tensor("post_mlp_out", [steps, hidden]))
        let summed = MILText.Tensor("summed", [steps, hidden])
        program.add(hiddenAfterMixer.name, postMLP.name, into: summed)
        let y = MILText.Tensor("y", [1, steps, hidden])
        program.reshape(summed.name, into: y, shape: [1, steps, hidden])
        program.setOutputs([y, attended.keys, attended.values])
        if let ops { program.truncate(ops: ops) }
        return program
    }

    /// What the attention block produces: the mixer's output and the two caches to keep.
    private struct Attended {
        let mixed: MILText.Tensor
        let keys: MILText.Tensor
        let values: MILText.Tensor
    }
    /// `x / rms(x) * w`, over the last axis.
    private func normalized(
        program: inout MILText, name: String, x: MILText.Tensor, weight: String,
        into y: MILText.Tensor
    ) -> MILText.Tensor {
        let squares = MILText.Tensor("\(name)_squares", x.shape)
        program.multiply(x.name, x.name, into: squares)
        // `keepDims` keeps every axis, so the reduced shape is the input with the last axis at 1.
        // Declaring it as [1, 1] instead makes the plan's buffer layout disagree with the op's
        // real output, and BNNS then writes outside its own buffer.
        let reducedShape = Array(x.shape.dropLast()) + [1]
        let mean = MILText.Tensor("\(name)_mean", reducedShape)
        program.reduceMean(squares.name, into: mean, axes: [-1], keepDims: true)
        let inverse = MILText.Tensor("\(name)_inverse", reducedShape)
        program.rsqrt(mean.name, into: inverse, epsilon: Double(config.rmsNormEps))
        let scaled = MILText.Tensor("\(name)_scaled", x.shape)
        program.multiply(x.name, inverse.name, into: scaled)
        let shaped = MILText.Tensor("\(name)_weight", [1, x.shape.last ?? 1])
        program.reshape(weight, into: shaped, shape: [1, x.shape.last ?? 1])
        program.multiply(scaled.name, shaped.name, into: y)
        return y
    }

    private func attention(
        program: inout MILText, x: MILText.Tensor, rope: RoPETables, scalars: AttentionInputs,
        cache: LayerCache
    ) -> Attended {
        let qkv = MILText.Tensor("qkv", [steps, qDim + 2 * kvDim])
        program.matmul(x.name, weights.input.qkv, into: qkv, transposeY: true)

        let qFlat = MILText.Tensor("q_flat", [steps, qDim])
        program.sliceLast(qkv.name, into: qFlat, begin: [0, 0], size: [steps, qDim])
        let kFlat = MILText.Tensor("k_flat", [steps, kvDim])
        program.sliceLast(qkv.name, into: kFlat, begin: [0, qDim], size: [steps, kvDim])
        let vFlat = MILText.Tensor("v_flat", [steps, kvDim])
        program.sliceLast(qkv.name, into: vFlat, begin: [0, qDim + kvDim], size: [steps, kvDim])

        let q = heads3(program: &program, flat: qFlat, name: "q", heads: heads)
        let k = heads3(program: &program, flat: kFlat, name: "k", heads: kvHeads)
        let v = heads3(program: &program, flat: vFlat, name: "v", heads: kvHeads)

        let qNormed = normalized(
            program: &program, name: "q_norm", x: q, weight: weights.input.qNorm,
            into: MILText.Tensor("q_norm_out", q.shape))
        let kNormed = normalized(
            program: &program, name: "k_norm", x: k, weight: weights.input.kNorm,
            into: MILText.Tensor("k_norm_out", k.shape))

        let qRotated = rotate(program: &program, x: qNormed, name: "q_rot", rope: rope)
        let kRotated = rotate(program: &program, x: kNormed, name: "k_rot", rope: rope)

        let kept = appendToCache(program: &program, k: kRotated, v: v, cache: cache)
        let mixed = attend(program: &program, q: qRotated, cache: kept, scalars: scalars)
        return Attended(
            mixed: mixed,
            keys: MILText.Tensor(kept.keys, [1, kvHeads, slots, headDim]),
            values: MILText.Tensor(kept.values, [1, kvHeads, slots, headDim]))
    }

    /// The cache drops its oldest rows before the new ones are appended, not after: slicing the
    /// result of a concat crashes the plan builder (SIGBUS), while slicing an input is fine.
    /// That is why `slots` carries `steps - 1` rows beyond the window: the drop happens before the
    /// append, so a chunk's first query would otherwise lose rows it still attends over.
    private func appendToCache(
        program: inout MILText, k: MILText.Tensor, v: MILText.Tensor, cache: LayerCache
    ) -> LayerCache {
        let keptLength = slots - steps
        let keysIn = MILText.Tensor("k_step", [1, kvHeads, steps, headDim])
        program.reshape(k.name, into: keysIn, shape: keysIn.shape)
        let keptKeys = MILText.Tensor("keys_kept", [1, kvHeads, keptLength, headDim])
        program.sliceLast(
            cache.keys, into: keptKeys, begin: [0, 0, steps, 0],
            size: [1, kvHeads, keptLength, headDim])
        let keys = MILText.Tensor("keys_trimmed", [1, kvHeads, slots, headDim])
        program.concat([keptKeys.name, keysIn.name], into: keys, axis: 2)
        let valuesIn = MILText.Tensor("v_step", [1, kvHeads, steps, headDim])
        program.reshape(v.name, into: valuesIn, shape: valuesIn.shape)
        let keptValues = MILText.Tensor("values_kept", [1, kvHeads, keptLength, headDim])
        program.sliceLast(
            cache.values, into: keptValues, begin: [0, 0, steps, 0],
            size: [1, kvHeads, keptLength, headDim])
        let values = MILText.Tensor("values_trimmed", [1, kvHeads, slots, headDim])
        program.concat([keptValues.name, valuesIn.name], into: values, axis: 2)
        return LayerCache(keys: keys.name, values: values.name)
    }

    /// Attention written out: q @ kᵀ, scaled, softmax, then @ v. The dedicated op is newer than
    /// the opset coremlc ships, and these four are accepted by every opset. The query has more
    /// heads than the cache, so the group is a dimension of its own: the batched matmul shares one
    /// k/v head across its group, which is what GQA means. The batch is rank 3, not 4: a rank-4
    /// matmul fails the plan builder with error -14. Within the batch, each group holds its `steps`
    /// queries in order, so the mask's rows are tiled the same way.
    private func attend(
        program: inout MILText, q: MILText.Tensor, cache: LayerCache, scalars: AttentionInputs
    ) -> MILText.Tensor {
        let keysT = MILText.Tensor("keys_t", [1, kvHeads, headDim, slots])
        program.transpose(cache.keys, into: keysT, perm: [0, 1, 3, 2])
        let keysG = MILText.Tensor("keys_g", [kvHeads, headDim, slots])
        program.reshape(keysT.name, into: keysG, shape: keysG.shape)
        let qG = MILText.Tensor("q_g", [kvHeads, groupSize * steps, headDim])
        program.reshape(q.name, into: qG, shape: qG.shape)
        let scores = MILText.Tensor("scores", [kvHeads, groupSize * steps, slots])
        program.matmul(qG.name, keysG.name, into: scores)
        let scaledScores = MILText.Tensor("scores_scaled", scores.shape)
        program.multiply(scores.name, scalars.scale, into: scaledScores)
        let maskedScores = MILText.Tensor("scores_masked", scores.shape)
        program.add(scaledScores.name, scalars.mask, into: maskedScores)
        let probs = MILText.Tensor("probs", scores.shape)
        program.softmax(maskedScores.name, into: probs, axis: -1)
        let valuesG = MILText.Tensor("values_g", [kvHeads, slots, headDim])
        program.reshape(cache.values, into: valuesG, shape: valuesG.shape)
        let attendedG = MILText.Tensor("attended_g", [kvHeads, groupSize * steps, headDim])
        program.matmul(probs.name, valuesG.name, into: attendedG)
        let attended = MILText.Tensor("attended", [heads, steps, headDim])
        program.reshape(attendedG.name, into: attended, shape: attended.shape)

        let transposed = MILText.Tensor("attended_t", [steps, heads, headDim])
        program.transpose(attended.name, into: transposed, perm: [1, 0, 2])
        let merged = MILText.Tensor("merged", [steps, qDim])
        program.reshape(transposed.name, into: merged, shape: merged.shape)

        let mixed = MILText.Tensor("mixed", [steps, hidden])
        program.matmul(merged.name, weights.input.output, into: mixed, transposeY: true)
        return mixed
    }

    private func mlp(program: inout MILText, x: MILText.Tensor) -> MILText.Tensor {
        let intermediate = config.intermediateSize
        let gateUp = MILText.Tensor("gate_up", [steps, 2 * intermediate])
        program.matmul(x.name, weights.input.gateUp, into: gateUp, transposeY: true)
        let gate = MILText.Tensor("gate", [steps, intermediate])
        program.sliceLast(gateUp.name, into: gate, begin: [0, 0], size: [steps, intermediate])
        let up = MILText.Tensor("up", [steps, intermediate])
        program.sliceLast(
            gateUp.name, into: up, begin: [0, intermediate], size: [steps, intermediate])
        let activated = MILText.Tensor("activated", [steps, intermediate])
        program.sigmoid(gate.name, into: activated)
        let gated = MILText.Tensor("gated", [steps, intermediate])
        program.multiply(gate.name, activated.name, into: gated)
        let product = MILText.Tensor("product", [steps, intermediate])
        program.multiply(gated.name, up.name, into: product)
        let out = MILText.Tensor("mlp_out", [steps, hidden])
        program.matmul(product.name, weights.input.down, into: out, transposeY: true)
        return out
    }
}

extension DecoderLayerGraph {
    /// `[steps, dim]` to `[heads, steps, headDim]`.
    private func heads3(
        program: inout MILText, flat: MILText.Tensor, name: String, heads: Int
    ) -> MILText.Tensor {
        let shaped = MILText.Tensor("\(name)_shaped", [steps, heads, headDim])
        program.reshape(flat.name, into: shaped, shape: [steps, heads, headDim])
        let moved = MILText.Tensor("\(name)_heads", [heads, steps, headDim])
        program.transpose(shaped.name, into: moved, perm: [1, 0, 2])
        return moved
    }

    /// PLaMo rotates half-pairs: `x * cos + [-b, a] * sin`. The table is `[1, steps, headDim]`,
    /// which broadcasts over the head axis.
    private func rotate(
        program: inout MILText, x: MILText.Tensor, name: String, rope: RoPETables
    ) -> MILText.Tensor {
        let shape = x.shape
        let first = MILText.Tensor("\(name)_first", [shape[0], shape[1], half])
        program.sliceLast(
            x.name, into: first, begin: [0, 0, 0], size: [shape[0], shape[1], half])
        let second = MILText.Tensor("\(name)_second", [shape[0], shape[1], half])
        program.sliceLast(
            x.name, into: second, begin: [0, 0, half], size: [shape[0], shape[1], half])
        let negated = MILText.Tensor("\(name)_negated", [shape[0], shape[1], half])
        program.multiply(second.name, rope.negOne, into: negated)
        let rotated = MILText.Tensor("\(name)_swapped", [shape[0], shape[1], headDim])
        program.concat([negated.name, first.name], into: rotated, axis: 2)
        let scaled = MILText.Tensor("\(name)_scaled", shape)
        program.multiply(x.name, rope.cos, into: scaled)
        let turned = MILText.Tensor("\(name)_turned", shape)
        program.multiply(rotated.name, rope.sin, into: turned)
        let out = MILText.Tensor("\(name)_out", shape)
        program.add(scaled.name, turned.name, into: out)
        return out
    }
}
