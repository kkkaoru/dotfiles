import CoreML
import Foundation

/// Where a command runs the decoder. `gpu` is the default: it is the MLX/Metal path, measured
/// 6.6× faster per decode step and ~200× faster at a 500-token prefill than the Core ML path on
/// this model. `npu` is opt-in: Core ML first asks for the Neural Engine, then falls back to Core
/// ML's other compute units and finally to MLX/Metal when the Core ML path cannot be built.
public enum InferenceBackend: String, CaseIterable, Sendable {
    case npu
    case gpu
    case cpu

    /// The backend every command uses unless `--backend` says otherwise.
    public static let `default`: InferenceBackend = .gpu
}

/// Core ML compute-unit requests for the requested backend.
///
/// The default NPU path uses `.all`: Core ML keeps the Neural Engine eligible and may place work
/// on the GPU or CPU when an operation or the machine requires it. `.cpuAndNeuralEngine` would
/// exclude the GPU, so it cannot provide the automatic GPU fallback the server promises.
/// Explicit `gpu` is the MLX/Metal path and has no Core ML entries; explicit `cpu` never falls
/// back to the GPU.
internal func coreMLComputeUnitCandidates(
    for backend: InferenceBackend, neuralEngineAvailable: Bool
) -> [MLComputeUnits] {
    switch backend {
    case .npu:
        return [.all]
    case .cpu:
        return [.cpuOnly]
    case .gpu:
        return []
    }
}
