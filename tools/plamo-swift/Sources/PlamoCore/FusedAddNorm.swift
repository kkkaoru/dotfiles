import MLX

/// `b = rmsNorm(x, w1)`, `sum = a + b` and `normed = rmsNorm(sum, w2, eps)` in one Metal kernel.
///
/// A block's two norms and residual add were three kernels per pair; fusing them removes two
/// launches and one write/read of the hidden row per fusion. The arithmetic matches MLX's
/// `rms_norm` kernel: each norm rounds to the activation dtype, squares accumulate in fp32, and
/// `rsqrt` runs in fp32.
private let fusedNormAddNormKernel = MLXFast.metalKernel(
    name: "fused_norm_add_rms_norm",
    inputNames: ["a", "x", "w1", "w2", "eps"],
    outputNames: ["sum", "normed"],
    source: """
        const uint row = threadgroup_position_in_grid.x;
        const uint lane = thread_position_in_threadgroup.x;
        const uint width = threads_per_threadgroup.x;
        const uint laneId = lane & 31;
        const uint groupId = lane >> 5;
        const uint groups = width >> 5;
        const device T* aRow = a + size_t(row) * N;
        const device T* xRow = x + size_t(row) * N;
        device T* sumRow = sum + size_t(row) * N;
        device T* outRow = normed + size_t(row) * N;

        threadgroup float partial[32];
        float total = 0.0f;
        for (uint chunk = 0; chunk < N; chunk += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = chunk + lane * 4 + i;
                if (index < N) {
                    const float x = static_cast<float>(xRow[index]);
                    total += x * x;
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
        const float inverse1 = partial[0];
        threadgroup_barrier(mem_flags::mem_threadgroup);

        total = 0.0f;
        for (uint chunk = 0; chunk < N; chunk += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = chunk + lane * 4 + i;
                if (index < N) {
                    const T normalized =
                        w1[index] * static_cast<T>(static_cast<float>(xRow[index]) * inverse1);
                    const T value = aRow[index] + normalized;
                    sumRow[index] = value;
                    const float x = static_cast<float>(value);
                    total += x * x;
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
        const float inverse2 = partial[0];
        for (uint chunk = 0; chunk < N; chunk += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = chunk + lane * 4 + i;
                if (index < N) {
                    outRow[index] =
                        w2[index] * static_cast<T>(static_cast<float>(sumRow[index]) * inverse2);
                }
            }
        }
        """)

/// Runs `rmsNorm(x, w1)`, the residual add into `a` and `rmsNorm(sum, w2)` over rows of `a`.
internal func fusedNormAddNorm(
    _ a: MLXArray, _ x: MLXArray, _ w1: MLXArray, _ w2: MLXArray, eps: MLXArray
) -> (sum: MLXArray, normed: MLXArray) {
    let hidden = a.dim(-1)
    let rows = a.size / hidden
    // Four elements per lane, rounded to whole simdgroups: 384 threads cover the 1536-wide model
    // in one pass and 32 threads cover the tests' 8-wide fixture.
    let width = min(512, max(32, ((hidden + 3) / 4 + 31) / 32 * 32))
    let results = fusedNormAddNormKernel(
        [a, x, w1, w2, eps],
        template: [("T", a.dtype), ("N", hidden)],
        grid: (rows * width, 1, 1),
        threadGroup: (width, 1, 1),
        outputShapes: [a.shape, a.shape],
        outputDTypes: [a.dtype, a.dtype])
    return (results[0], results[1])
}
