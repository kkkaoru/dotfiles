import MLX

/// RMSNorm on q and k, RoPE on both, and the v slice copied into a contiguous output: one Metal
/// kernel per layer instead of the contiguous copies, two norms, two rotations and the v reshape.
/// The arithmetic matches MLX's `rms_norm` (float squares, precise rsqrt, weight after the T
/// rounding) and `MLXFast.RoPE` (frequency from `exp2(-i / half * log2(theta))`, fast cos/sin in
/// float32, forward rotation).
private let qkNormRoPEKernel = MLXFast.metalKernel(
    name: "qk_norm_rope",
    inputNames: ["qkv", "qw", "kw", "eps", "logBase", "offset"],
    outputNames: ["qOut", "kOut", "vOut"],
    source: """
        const uint row = threadgroup_position_in_grid.y;
        const uint lane = thread_position_in_threadgroup.x;
        const uint width = threads_per_threadgroup.x;
        const uint laneId = lane & 31;
        const uint groupId = lane >> 5;
        const uint groups = width >> 5;
        const uint length = uint(qkv_shape[0]);
        const uint qDim = H * N;
        const uint kvDim = KV * N;
        const uint stride = qDim + 2 * kvDim;
        const uint qRows = length * H;
        const uint kvRows = length * KV;

        const device T* source;
        device T* destination;
        uint token;
        if (row < qRows) {
            token = row / H;
            source = qkv + size_t(token) * stride + (row % H) * N;
            destination = qOut + size_t(row) * N;
        } else if (row < qRows + kvRows) {
            const uint local = row - qRows;
            token = local / KV;
            source = qkv + size_t(token) * stride + qDim + (local % KV) * N;
            destination = kOut + size_t(local) * N;
        } else {
            const uint local = row - qRows - kvRows;
            const uint valueToken = local / KV;
            const device T* value =
                qkv + size_t(valueToken) * stride + qDim + kvDim + (local % KV) * N;
            device T* valueDestination = vOut + size_t(local) * N;
            for (uint chunk = 0; chunk < N; chunk += width * 4) {
                for (uint i = 0; i < 4; i++) {
                    const uint index = chunk + lane * 4 + i;
                    if (index < N) {
                        valueDestination[index] = value[index];
                    }
                }
            }
            return;
        }

        threadgroup float partial[32];
        float total = 0.0f;
        for (uint chunk = 0; chunk < N; chunk += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = chunk + lane * 4 + i;
                if (index < N) {
                    const float value = static_cast<float>(source[index]);
                    total += value * value;
                }
            }
        }
        total = simd_sum(total);
        if (laneId == 0) {
            partial[groupId] = total;
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (groupId == 0) {
            const float value = laneId < groups ? partial[laneId] : 0.0f;
            const float reduced = simd_sum(value);
            if (laneId == 0) {
                partial[0] = metal::precise::rsqrt(reduced / static_cast<float>(N) + eps);
            }
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        const float inverse = partial[0];
        const float position = static_cast<float>(offset + int(token));
        if (row < qRows) {
            rotate<T, N>(source, qw, destination, lane, width, inverse, position, logBase);
        } else {
            rotate<T, N>(source, kw, destination, lane, width, inverse, position, logBase);
        }
        """,
    header: """
        template <typename T, int N, typename W>
        inline void rotate(
            const device T* source, W weight, device T* destination, uint lane, uint width,
            float inverse, float position, float logBase) {
            const uint halfDim = N / 2;
            for (uint index = lane; index < halfDim; index += width) {
                const uint partner = index + halfDim;
                const float x1 = static_cast<float>(source[index]);
                const float x2 = static_cast<float>(source[partner]);
                const float d = static_cast<float>(index) / static_cast<float>(halfDim);
                const float invFreq = metal::exp2(-d * logBase);
                const float theta = position * invFreq;
                const float costheta = metal::fast::cos(theta);
                const float sintheta = metal::fast::sin(theta);
                const float y1 =
                    static_cast<float>(weight[index] * static_cast<T>(x1 * inverse));
                const float y2 =
                    static_cast<float>(weight[partner] * static_cast<T>(x2 * inverse));
                destination[index] = static_cast<T>(y1 * costheta - y2 * sintheta);
                destination[partner] = static_cast<T>(y1 * sintheta + y2 * costheta);
            }
        }
        """)

/// The q, k and v slices of a fused norm-and-rotation pass.
internal struct QKNormRoPEOutput {
    internal let q: MLXArray
    internal let k: MLXArray
    internal let v: MLXArray
}

/// One layer's q/k norm weights, rotation constant and head shape, ready to launch the fused
/// kernel over a `[length, qkvDim]` projection.
internal struct QKNormRoPE {
    internal let qWeight: MLXArray
    internal let kWeight: MLXArray
    internal let eps: MLXArray
    internal let logBase: MLXArray
    internal let heads: Int
    internal let kvHeads: Int
    internal let headDim: Int

    internal func callAsFunction(_ qkv: MLXArray, offset: MLXArray) -> QKNormRoPEOutput {
        let length = qkv.dim(0)
        let qDim = heads * headDim
        let kvDim = kvHeads * headDim
        let rows = length * (heads + 2 * kvHeads)
        // Four elements per lane, rounded to whole simdgroups: 32 threads cover the 128-wide head
        // in one pass and the tests' 4-wide head with one active lane.
        let width = min(512, max(32, ((headDim + 3) / 4 + 31) / 32 * 32))
        let results = qkNormRoPEKernel(
            [qkv, qWeight, kWeight, eps, logBase, offset],
            template: [
                ("T", qkv.dtype), ("N", headDim), ("H", heads), ("KV", kvHeads),
            ],
            grid: (width, rows, 1),
            threadGroup: (width, 1, 1),
            outputShapes: [[length, qDim], [length, kvDim], [length, kvDim]],
            outputDTypes: [qkv.dtype, qkv.dtype, qkv.dtype])
        return QKNormRoPEOutput(q: results[0], k: results[1], v: results[2])
    }
}
