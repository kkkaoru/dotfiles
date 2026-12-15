import MLX

/// `sum = a + b` and `normed = rmsNorm(sum, w, eps)` in one Metal kernel.
///
/// A block's residual add and the RMSNorm after it were two kernels; fusing them removes 33
/// launches per decode step and one read of the hidden row per fusion. The arithmetic matches
/// MLX's `rms_norm` kernel: the sum is rounded to the activation dtype, the squares accumulate in
/// fp32, and `rsqrt` runs in fp32.
private let fusedAddNormKernel = MLXFast.metalKernel(
    name: "fused_add_rms_norm",
    inputNames: ["a", "b", "w", "eps"],
    outputNames: ["sum", "normed"],
    source: """
        const uint row = threadgroup_position_in_grid.x;
        const uint lane = thread_position_in_threadgroup.x;
        const uint width = threads_per_threadgroup.x;
        const uint laneId = lane & 31;
        const uint groupId = lane >> 5;
        const uint groups = width >> 5;
        const device T* aRow = a + size_t(row) * N;
        const device T* bRow = b + size_t(row) * N;
        device T* sumRow = sum + size_t(row) * N;
        device T* outRow = normed + size_t(row) * N;

        threadgroup float partial[32];
        float total = 0.0f;
        for (uint base = 0; base < N; base += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = base + lane * 4 + i;
                if (index < N) {
                    const T value = aRow[index] + bRow[index];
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
        const float inverse = partial[0];
        for (uint base = 0; base < N; base += width * 4) {
            for (uint i = 0; i < 4; i++) {
                const uint index = base + lane * 4 + i;
                if (index < N) {
                    outRow[index] =
                        w[index] * static_cast<T>(static_cast<float>(sumRow[index]) * inverse);
                }
            }
        }
        """)

/// Runs the fused residual add and RMSNorm over `residual` and `output`, both `[..., hidden]`.
internal func fusedAddNorm(
    _ residual: MLXArray, _ output: MLXArray, _ weight: MLXArray, eps: Float, hidden: Int
) -> (sum: MLXArray, normed: MLXArray) {
    let rows = residual.size / hidden
    // Four elements per lane, rounded to whole simdgroups: 384 threads cover the 1536-wide model
    // in one pass and 32 threads cover the tests' 8-wide fixture.
    let width = min(512, max(32, ((hidden + 3) / 4 + 31) / 32 * 32))
    let results = fusedAddNormKernel(
        [residual, output, weight, MLXArray(eps)],
        template: [("T", residual.dtype), ("N", hidden)],
        grid: (rows * width, 1, 1),
        threadGroup: (width, 1, 1),
        outputShapes: [residual.shape, residual.shape],
        outputDTypes: [residual.dtype, residual.dtype])
    return (results[0], results[1])
}
