import CoreML
import Dispatch
import Foundation
import MLX

/// MLX's Metal buffer cache. The default limit is the device's recommended maximum, so a burst of
/// prefills leaves hundreds of MB the server never asks for again.
public enum MLXMemory {
    /// 32 MB: enough for one decode step's buffers, far below the device maximum.
    public static let defaultCacheLimitBytes = 32 * 1_024 * 1_024

    /// Caps the Metal buffer cache so a burst of prefills does not stay resident.
    public static func configure(cacheLimitBytes: Int = MLXMemory.defaultCacheLimitBytes) {
        Memory.cacheLimit = cacheLimitBytes
    }

    /// Returns the cached buffers to the system.
    public static func release() {
        Memory.clearCache()
    }
}

/// One debug forward pass: the per-stage norms, the final logits and the prompt ids.
public struct StageTrace: Sendable {
    public let stages: [(String, [Float])]
    public let top: [Float]
    public let ids: [Int32]
}

/// Which implementation is executing the decoder. `coreML` may still use the GPU or CPU through
/// Core ML's automatic placement; `mlx` is the explicit MLX/Metal path.
public enum InferenceEngine: String, Sendable {
    case coreML = "Core ML"
    case mlx = "MLX/Metal"
}

/// The model and its tokenizer, owned by one actor that runs on its own serial queue: a decode step
/// blocks that queue instead of a cooperative-pool thread, and only one decode runs at a time.
public actor ModelRuntime: CompletionProviding, TokenCounting {
    private enum Engine {
        case mlx(PlamoModel)
        case coreML(CoreMLDecoder)
    }

    private struct LoadedEngine {
        let engine: Engine
        let backend: InferenceBackend
        let computeUnits: MLComputeUnits?
        let fallbackReason: String?
    }

    /// The two construction hooks are grouped so `loadInitial` stays a small, explicit call.
    private struct Loaders {
        let coreML: ((MLComputeUnits) throws -> CoreMLDecoder)?
        let mlx: (() throws -> PlamoModel)?
    }

    private let modelDirectory: URL
    private let tokenizer: PlamoTokenizer
    /// Small enough to keep while the weights are gone: the router reads the shape in every state.
    private let config: PlamoConfig
    private let queue = DispatchSerialQueue(label: "plamo-swift.model")
    private let coreMLCache: URL?
    private let neuralEngineAvailable: Bool

    /// The backend the caller asked for. `npu` is the default and may fall back to MLX.
    public let requestedBackend: InferenceBackend
    /// The backend actually serving requests. It changes when Core ML cannot load and `npu` falls
    /// back to MLX, which is the one fallback a caller cannot infer from its own argument.
    public private(set) var activeBackend: InferenceBackend
    /// The implementation behind `activeBackend`.
    public private(set) var activeEngine: InferenceEngine
    /// Why the requested backend is not the active one, when that happened.
    public private(set) var fallbackReason: String?
    /// The Core ML compute-unit configuration in use, when the active engine is Core ML.
    private var activeComputeUnits: MLComputeUnits?

    /// nil in the lukewarm state, where the weights are released and the next request reads them.
    private var engine: Engine?

    nonisolated public var unownedExecutor: UnownedSerialExecutor {
        queue.asUnownedSerialExecutor()
    }

    public init(
        modelDirectory: URL,
        tokenizerBlob: URL,
        backend: InferenceBackend = .default,
        coreMLCache: URL? = nil,
        neuralEngineAvailable: Bool = EnvironmentProbe.current().neuralEngine
    ) throws {
        try self.init(
            modelDirectory: modelDirectory,
            tokenizerBlob: tokenizerBlob,
            backend: backend,
            coreMLCache: coreMLCache,
            neuralEngineAvailable: neuralEngineAvailable,
            coreMLLoader: nil,
            mlxLoader: nil)
    }

    /// Test seam: the two loaders are used for the initial selection only. A normal Core ML start
    /// therefore never calls `mlxLoader`, which is how the test proves the MLX 4-bit decoder was
    /// not constructed. Reloads after `releaseWeights()` use the real loaders for the active
    /// engine.
    internal init(
        modelDirectory: URL,
        tokenizerBlob: URL,
        backend: InferenceBackend,
        coreMLCache: URL? = nil,
        neuralEngineAvailable: Bool = true,
        coreMLLoader: ((MLComputeUnits) throws -> CoreMLDecoder)?,
        mlxLoader: (() throws -> PlamoModel)?
    ) throws {
        let meta = tokenizerBlob.deletingPathExtension().appendingPathExtension("json")
        // Ask the kernel for the weights before the tokenizer decode runs: a cold start reads
        // 478 MB from disk, and the tokenizer work is free cover for the first part of that read.
        Prefetch.weights(in: modelDirectory)
        Timing.mark("prefetch")
        let tokenizer = try PlamoTokenizer(blob: tokenizerBlob, meta: meta)
        Timing.mark("tokenizer")
        let config = try PlamoConfig.load(directory: modelDirectory)
        self.modelDirectory = modelDirectory
        self.tokenizer = tokenizer
        self.config = config
        self.coreMLCache = coreMLCache
        self.neuralEngineAvailable = neuralEngineAvailable
        self.requestedBackend = backend
        let loaders = Loaders(coreML: coreMLLoader, mlx: mlxLoader)
        let loaded = try Self.loadInitial(
            requested: backend,
            modelDirectory: modelDirectory,
            coreMLCache: coreMLCache,
            neuralEngineAvailable: neuralEngineAvailable,
            loaders: loaders)
        engine = loaded.engine
        activeBackend = loaded.backend
        activeEngine = Self.engineKind(loaded.engine)
        activeComputeUnits = loaded.computeUnits
        fallbackReason = loaded.fallbackReason
        Timing.mark("weights")
    }

    /// Loads the requested path. `npu` tries Core ML compute-unit configurations before MLX;
    /// `gpu` is deliberately a direct MLX/Metal choice, and `cpu` never silently moves to the GPU.
    private static func loadInitial(
        requested: InferenceBackend,
        modelDirectory: URL,
        coreMLCache: URL?,
        neuralEngineAvailable: Bool,
        loaders: Loaders
    ) throws -> LoadedEngine {
        func coreML(_ units: MLComputeUnits) throws -> CoreMLDecoder {
            if let loader = loaders.coreML { return try loader(units) }
            return try CoreMLDecoder(
                directory: modelDirectory, computeUnits: units, cache: coreMLCache)
        }
        func mlx() throws -> PlamoModel {
            if let loader = loaders.mlx { return try loader() }
            return try PlamoModel.load(directory: modelDirectory)
        }

        switch requested {
        case .gpu:
            return LoadedEngine(
                engine: .mlx(try mlx()), backend: .gpu, computeUnits: nil, fallbackReason: nil)
        case .cpu:
            let units = coreMLComputeUnitCandidates(
                for: .cpu, neuralEngineAvailable: neuralEngineAvailable)
            var failures = [String]()
            for candidate in units {
                do {
                    return LoadedEngine(
                        engine: .coreML(try coreML(candidate)), backend: .cpu,
                        computeUnits: candidate, fallbackReason: nil)
                } catch {
                    failures.append("Core ML CPU: \(error)")
                }
            }
            throw PlamoError.invalidRequest(
                reason: failures.last ?? "Core ML CPU is unavailable")
        case .npu:
            let candidates = coreMLComputeUnitCandidates(
                for: .npu, neuralEngineAvailable: neuralEngineAvailable)
            var failures = [String]()
            for candidate in candidates {
                do {
                    return LoadedEngine(
                        engine: .coreML(try coreML(candidate)),
                        backend: candidate == .cpuOnly ? .cpu : .npu,
                        computeUnits: candidate, fallbackReason: nil)
                } catch {
                    failures.append("\(computeUnitsName(candidate)): \(error)")
                }
            }
            // The Core ML path could not be built at all. Fall back to MLX/Metal and report it:
            // a silent fallback would make the server's backend impossible to diagnose.
            do {
                return LoadedEngine(
                    engine: .mlx(try mlx()), backend: .gpu, computeUnits: nil,
                    fallbackReason:
                        "Core ML unavailable (\(failures.joined(separator: "; "))); using MLX/Metal"
                )
            } catch {
                let detail = failures.joined(separator: "; ")
                throw PlamoError.invalidRequest(
                    reason:
                        "Core ML unavailable (\(detail)); MLX fallback failed: \(error)"
                )
            }
        }
    }

    private static func engineKind(_ engine: Engine) -> InferenceEngine {
        switch engine {
        case .mlx: return .mlx
        case .coreML: return .coreML
        }
    }

    private static func computeUnitsName(_ units: MLComputeUnits) -> String {
        switch units {
        case .all: return "all (Neural Engine/GPU/CPU)"
        case .cpuAndNeuralEngine: return "CPU + Neural Engine"
        case .cpuOnly: return "CPU"
        case .cpuAndGPU: return "CPU + GPU"
        @unknown default: return "unknown"
        }
    }

    /// A one-line backend for `load`, `generate`, `bench` and the server log.
    public var backendDescription: String {
        var text: String
        switch activeEngine {
        case .coreML:
            let units = activeComputeUnits.map(Self.computeUnitsName) ?? "automatic"
            text = "\(activeBackend.rawValue) (Core ML: \(units))"
        case .mlx:
            text = "gpu (MLX/Metal)"
        }
        if let fallbackReason { text += " [fallback: \(fallbackReason)]" }
        return text
    }

    /// The weights, read again when the lukewarm state released them. Deliberately no second
    /// warm-up: the kernels are still compiled in this process, so the request's own prefill is the
    /// first thing that touches the arrays and there is nothing left to warm.
    private func current() throws -> Engine {
        if let engine { return engine }
        Timing.mark("reload.begin")
        let previousFallback = fallbackReason
        let loaded = try Self.loadInitial(
            requested: activeBackend,
            modelDirectory: modelDirectory,
            coreMLCache: coreMLCache,
            neuralEngineAvailable: neuralEngineAvailable,
            loaders: Loaders(coreML: nil, mlx: nil))
        engine = loaded.engine
        activeBackend = loaded.backend
        activeEngine = Self.engineKind(loaded.engine)
        activeComputeUnits = loaded.computeUnits
        fallbackReason = loaded.fallbackReason ?? previousFallback
        Timing.mark("lukewarm.reload")
        return loaded.engine
    }

    /// Drops the weights for the lukewarm state: the process keeps its compiled kernels, its
    /// tokenizer and its request cache, the weights go back to the system, and the next request
    /// reads them again. Returns whether there was anything to release.
    @discardableResult
    public func releaseWeights() -> Bool {
        guard engine != nil else { return false }
        Timing.mark("lukewarm.begin")
        engine = nil
        MLXMemory.release()
        Timing.mark("lukewarm")
        return true
    }

    /// Whether the weights are resident; false is the lukewarm state.
    public var isWarm: Bool { engine != nil }

    /// One forward pass compiles the kernels; it is what keeps the first completion cheap.
    /// The prompt is request-shaped because a single token leaves the multi-token prefill path
    /// cold: measured 11.1 ms on the first request against 4.3–5.8 ms once that shape is warm.
    /// Returns the seconds the warm-up took.
    public func warmUp() throws -> Double {
        let started = Date()
        let ids = tokenizer.promptIDs(ModelRuntime.warmPrompt, bos: config.bosTokenId)
        switch try current() {
        case .mlx(let model):
            var logits = try model.logits(ids: ids)
            MLX.eval(logits)
            Timing.mark("warm.prefill")
            // The template prefill leaves the single-token decode step cold, and every request
            // runs it: measured 26.3 ms for the first request against 19.1 ms for the next one.
            let next = logits.argMax(axis: -1).item(Int32.self)
            logits = try model.logits(ids: [next])
            MLX.eval(logits)
            Timing.mark("warm.decode")
            model.resetCache()
        case .coreML(var decoder):
            // Core ML has no separate graph-build phase, so warm both the prefill/head and one
            // cached decode step through the same entry point requests use.
            _ = try decoder.generate(prompt: ids, maxTokens: 2, stopIDs: [])
            decoder.reset()
            engine = .coreML(decoder)
            Timing.mark("warm.coreml")
        }
        MLXMemory.release()
        return Date().timeIntervalSince(started)
    }

    /// The translation template the mods send, which is what the first completion actually looks
    /// like; its token count is what makes the warm-up touch the prefill shapes.
    private static let warmPrompt =
        "<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>ja<|plamo:msg|>こんにちは、世界。"
        + "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>"

    /// One forward pass split into the time the CPU spends building the graph and the time the
    /// accelerator spends running it. Core ML has no separate graph-build phase, so its time is
    /// reported as eval and build is zero.
    public struct ForwardTiming: Sendable {
        public let tokens: Int
        public let build: Double
        public let eval: Double
    }

    public var layerCount: Int { config.numHiddenLayers }
    public var windowSize: Int { config.windowSize }

    public func complete(_ request: CompletionRequest) async throws -> Completion {
        let started = Date()
        let promptIDs = tokenizer.promptIDs(request.prompt, bos: config.bosTokenId)
        Timing.mark("req.encode")
        let produced: [Int32]
        switch try current() {
        case .mlx(let model):
            produced = try model.generate(
                prompt: promptIDs, maxTokens: request.maxTokens,
                stopIDs: Set(config.eosTokenId))
        case .coreML(var decoder):
            produced = try decoder.generate(
                prompt: promptIDs, maxTokens: request.maxTokens,
                stopIDs: Set(config.eosTokenId))
            engine = .coreML(decoder)
        }
        Timing.mark("req.generated")
        var text = try tokenizer.decode(produced)
        text = StopMarker.truncate(text, at: request.stop)
        return Completion(
            text: text, promptTokens: promptIDs.count, tokens: produced.count,
            seconds: Date().timeIntervalSince(started))
    }

    public func encode(_ text: String) -> [Int32] {
        tokenizer.promptIDs(text, bos: config.bosTokenId)
    }

    /// What `complete` would count as prompt tokens for the same text, without touching the model.
    public func countTokens(_ text: String) -> Int {
        encode(text).count
    }

    public func decode(_ ids: [Int32]) throws -> String {
        try tokenizer.decode(ids)
    }

    /// Stage-by-stage norms for `debug`: the numbers the Python server prints for the same prompt.
    public func stages(prompt: String) throws -> StageTrace {
        let ids = tokenizer.promptIDs(prompt, bos: config.bosTokenId)
        switch try current() {
        case .mlx(let model):
            var captured = [(String, [Float])]()
            let scores = try model.logits(ids: ids) { stage, hidden in
                let last = hidden[0..., (hidden.dim(1) - 1)..<hidden.dim(1), 0...]
                captured.append((stage, last.asArray(Float.self)))
            }
            return StageTrace(stages: captured, top: scores.asArray(Float.self), ids: ids)
        case .coreML(var decoder):
            let trace = try decoder.trace(prompt: ids)
            engine = .coreML(decoder)
            return StageTrace(stages: trace.stages, top: trace.top, ids: trace.ids)
        }
    }

    public var eosTokenIDs: [Int32] {
        config.eosTokenId
    }
}

/// Timing stays on the runtime's serial executor while keeping the actor declaration itself small.
extension ModelRuntime {
    /// One prefill pass, split into graph construction and accelerator execution where the engine
    /// exposes them. Core ML reports its whole forward pass as evaluation time.
    public func timePrefill(_ ids: [Int32]) throws -> ForwardTiming {
        switch try current() {
        case .mlx(let model):
            model.resetCache()
            let buildStarted = Date()
            let logits = try model.logits(ids: ids)
            let build = Date().timeIntervalSince(buildStarted)
            let evalStarted = Date()
            MLX.eval(logits)
            return ForwardTiming(
                tokens: ids.count, build: build, eval: Date().timeIntervalSince(evalStarted))
        case .coreML(var decoder):
            let started = Date()
            _ = try decoder.prefill(ids)
            let elapsed = Date().timeIntervalSince(started)
            engine = .coreML(decoder)
            return ForwardTiming(tokens: ids.count, build: 0, eval: elapsed)
        }
    }

    /// Decode steps after a prefill of `prompt`, averaged per step.
    public func timeDecode(prompt: [Int32], steps: Int) throws -> ForwardTiming {
        switch try current() {
        case .mlx(let model):
            model.resetCache()
            var logits = try model.logits(ids: prompt)
            MLX.eval(logits)
            var build = 0.0
            var eval = 0.0
            for _ in 0..<steps {
                let next = logits.argMax(axis: -1).item(Int32.self)
                let buildStarted = Date()
                logits = try model.logits(ids: [next])
                build += Date().timeIntervalSince(buildStarted)
                let evalStarted = Date()
                MLX.eval(logits)
                eval += Date().timeIntervalSince(evalStarted)
            }
            let count = Double(max(steps, 1))
            return ForwardTiming(tokens: steps, build: build / count, eval: eval / count)
        case .coreML(var decoder):
            var logits = try decoder.prefill(prompt)
            var elapsed = 0.0
            for _ in 0..<steps {
                guard let next = Self.argmax(logits) else { break }
                let started = Date()
                logits = try decoder.logits(forToken: next)
                elapsed += Date().timeIntervalSince(started)
            }
            engine = .coreML(decoder)
            let count = Double(max(steps, 1))
            return ForwardTiming(tokens: steps, build: 0, eval: elapsed / count)
        }
    }

    /// The first index holding the largest value, matching MLX's argmax tie-breaking.
    private static func argmax(_ values: [Float]) -> Int? {
        guard var best = values.indices.first else { return nil }
        for index in values.indices.dropFirst() where values[index] > values[best] {
            best = index
        }
        return best
    }
}
