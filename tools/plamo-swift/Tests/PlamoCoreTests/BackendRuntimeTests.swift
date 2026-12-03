import CoreML
import Foundation
import MLX
import Testing

@testable import PlamoCore

/// A mutable counter the loader closures can update. The loaders run synchronously from the
/// runtime initializer, so the test only needs a reference box, not an actor.
private final class LoadCounts: @unchecked Sendable {
    var coreMLUnits: [MLComputeUnits] = []
    var mlxLoads = 0
}

private func runtimeDirectory(_ name: String) throws -> URL {
    let directory = try Fixtures.temporaryDirectory(name)
    try TinyModel.write(to: directory)
    for file in ["mini-tokenizer.bin", "mini-tokenizer.json"] {
        try FileManager.default.copyItem(
            at: Fixtures.directory.appendingPathComponent(file),
            to: directory.appendingPathComponent(file))
    }
    return directory
}

private func runtime(
    _ name: String,
    backend: InferenceBackend,
    counts: LoadCounts
) throws -> ModelRuntime {
    let directory = try runtimeDirectory(name)
    return try ModelRuntime(
        modelDirectory: directory,
        tokenizerBlob: directory.appendingPathComponent("mini-tokenizer.bin"),
        backend: backend,
        coreMLLoader: { units in
            counts.coreMLUnits.append(units)
            return try CoreMLDecoder(directory: directory, computeUnits: units)
        },
        mlxLoader: {
            counts.mlxLoads += 1
            return try PlamoModel.load(directory: directory)
        })
}

@Test func theDefaultBackendIsTheCoreMLNPUPath() {
    #expect(InferenceBackend.default == .npu)
}

@Test func coreMLComputeUnitCandidatesMatchTheBackend() {
    #expect(coreMLComputeUnitCandidates(for: .npu, neuralEngineAvailable: true) == [.all])
    #expect(coreMLComputeUnitCandidates(for: .cpu, neuralEngineAvailable: true) == [.cpuOnly])
    #expect(coreMLComputeUnitCandidates(for: .gpu, neuralEngineAvailable: true).isEmpty)
}

@Test func aNormalCoreMLStartNeverLoadsTheMLXModel() async throws {
    let counts = LoadCounts()
    let model = try runtime("runtime-coreml-lazy", backend: .npu, counts: counts)
    #expect(counts.coreMLUnits == [.all])
    #expect(counts.mlxLoads == 0)
    #expect(await model.activeBackend == .npu)
    #expect(await model.activeEngine == .coreML)
    #expect(await model.fallbackReason == nil)
    #expect(await model.backendDescription.contains("npu (Core ML: all"))
    #expect(await model.layerCount == 2)
    #expect(await model.windowSize > 0)
    #expect(await model.countTokens("hello") > 0)
    let completion = try await model.complete(
        CompletionRequest(prompt: "hello", maxTokens: 2, stop: []))
    #expect(completion.tokens > 0)
}

@Test func explicitGPUUsesMLXAndNeverTriesCoreML() async throws {
    let counts = LoadCounts()
    let model = try runtime("runtime-explicit-gpu", backend: .gpu, counts: counts)
    #expect(counts.coreMLUnits.isEmpty)
    #expect(counts.mlxLoads == 1)
    #expect(await model.activeBackend == .gpu)
    #expect(await model.activeEngine == .mlx)
    #expect(await model.fallbackReason == nil)
    let completion = try await model.complete(
        CompletionRequest(prompt: "hello", maxTokens: 2, stop: []))
    #expect(completion.tokens > 0)
}

@Test func explicitCPUUsesCoreMLCPUOnly() async throws {
    let counts = LoadCounts()
    let model = try runtime("runtime-explicit-cpu", backend: .cpu, counts: counts)
    #expect(counts.coreMLUnits == [.cpuOnly])
    #expect(counts.mlxLoads == 0)
    #expect(await model.activeBackend == .cpu)
    #expect(await model.activeEngine == .coreML)
}

@Test func explicitCPUFailureDoesNotFallBackToTheGPU() throws {
    let counts = LoadCounts()
    let directory = try runtimeDirectory("runtime-cpu-failure")
    #expect(throws: PlamoError.self) {
        _ = try ModelRuntime(
            modelDirectory: directory,
            tokenizerBlob: directory.appendingPathComponent("mini-tokenizer.bin"),
            backend: .cpu,
            coreMLLoader: { units in
                counts.coreMLUnits.append(units)
                throw PlamoError.coreMLTool(tool: "coremlc", message: "forced CPU failure")
            },
            mlxLoader: {
                counts.mlxLoads += 1
                return try PlamoModel.load(directory: directory)
            })
    }
    #expect(counts.coreMLUnits == [.cpuOnly])
    #expect(counts.mlxLoads == 0)
}

@Test func aFailedCoreMLAndMLXFallbackReportsBoth() throws {
    let directory = try runtimeDirectory("runtime-total-failure")
    #expect(throws: PlamoError.self) {
        _ = try ModelRuntime(
            modelDirectory: directory,
            tokenizerBlob: directory.appendingPathComponent("mini-tokenizer.bin"),
            backend: .npu,
            coreMLLoader: { _ in
                throw PlamoError.coreMLTool(tool: "coremlc", message: "forced Core ML failure")
            },
            mlxLoader: {
                throw PlamoError.invalidRequest(reason: "forced MLX failure")
            })
    }
}

@Test func mlxWarmUpDebugAndTimingPathsRun() async throws {
    let counts = LoadCounts()
    let model = try runtime("runtime-mlx-tools", backend: .gpu, counts: counts)
    #expect(try await model.warmUp() >= 0)

    let trace = try await model.stages(prompt: "hello")
    #expect(!trace.ids.isEmpty)
    #expect(!trace.top.isEmpty)
    #expect(!trace.stages.isEmpty)

    let prefill = try await model.timePrefill([2, 3, 4])
    #expect(prefill.tokens == 3)
    #expect(prefill.build >= 0 && prefill.eval >= 0)

    let decode = try await model.timeDecode(prompt: [2, 3], steps: 2)
    #expect(decode.tokens == 2)
    #expect(decode.build >= 0 && decode.eval >= 0)
}

@Test func aCoreMLFailureFallsBackToMLXAndReportsIt() async throws {
    let counts = LoadCounts()
    let directory = try runtimeDirectory("runtime-coreml-fallback")
    let model = try ModelRuntime(
        modelDirectory: directory,
        tokenizerBlob: directory.appendingPathComponent("mini-tokenizer.bin"),
        backend: .npu,
        coreMLLoader: { units in
            counts.coreMLUnits.append(units)
            throw PlamoError.coreMLTool(tool: "coremlc", message: "forced failure")
        },
        mlxLoader: {
            counts.mlxLoads += 1
            return try PlamoModel.load(directory: directory)
        })
    #expect(counts.coreMLUnits == [.all])
    #expect(counts.mlxLoads == 1)
    #expect(await model.activeBackend == .gpu)
    #expect(await model.activeEngine == .mlx)
    #expect(await model.fallbackReason?.contains("forced failure") == true)
    #expect(await model.backendDescription.contains("fallback"))
    let completion = try await model.complete(
        CompletionRequest(prompt: "hello", maxTokens: 2, stop: []))
    #expect(completion.tokens > 0)

    // The lukewarm reload must stay on the MLX engine that actually loaded, not retry Core ML.
    #expect(await model.releaseWeights())
    let reloaded = try await model.complete(
        CompletionRequest(prompt: "hello", maxTokens: 2, stop: []))
    #expect(reloaded.tokens > 0)
    #expect(await model.activeBackend == .gpu)
    #expect(await model.fallbackReason?.contains("forced failure") == true)
}
