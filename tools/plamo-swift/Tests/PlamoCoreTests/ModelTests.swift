import Foundation
import MLX
import Testing

@testable import PlamoCore

private func tinyDirectory(_ name: String) throws -> URL {
    let directory = try Fixtures.temporaryDirectory(name)
    try TinyModel.write(to: directory)
    return directory
}

@Test func loadsATinyModelAndReportsItsShape() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-load"))
    #expect(model.config.numHiddenLayers == 2)
    #expect(model.config.windowSize == 3)
    #expect(model.position == 0)
}

@Test func aPrefillReturnsOneLogitRowPerVocabularyEntry() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-prefill"))
    let logits = try model.logits(ids: [2, 5, 7])
    MLX.eval(logits)
    // One row for the single last position: the matmul keeps the batch axis.
    #expect(logits.shape == [1, 1, model.config.vocabSize])
    #expect(model.position == 3)
    // The cache is reset for the next prompt, so positions start over instead of accumulating.
    model.resetCache()
    #expect(model.position == 0)
}

@Test func aPrefillLongerThanTheWindowMixesBothMaskKinds() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-window"))
    // The window is 3 and every second layer is full attention, so this pass needs the trimmed
    // sliding mask and the full one, and must not throw on the shorter key count.
    let logits = try model.logits(ids: [2, 3, 4, 5, 6])
    MLX.eval(logits)
    #expect(logits.shape == [1, 1, model.config.vocabSize])
    #expect(model.position == 5)
}

@Test func generateStopsAtTheEndToken() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-generate"))
    let produced = try model.generate(
        prompt: [2, 3], maxTokens: 4, stopIDs: Set(model.config.eosTokenId))
    #expect(produced.count <= 4)
    #expect(!produced.contains(where: { model.config.eosTokenId.contains($0) }))
}

@Test func steppingPastTheWindowMatchesOnePrefill() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-cache-trim"))
    // Five tokens against a window of three: the cache drops its first two keys, and a key keeps
    // the rotation it was written with, so stepping through the tokens must land exactly where one
    // pass over all five lands.
    let whole = try model.logits(ids: [2, 3, 4, 5, 6])
    MLX.eval(whole)
    model.resetCache()
    var logits = try model.logits(ids: [2, 3, 4])
    MLX.eval(logits)
    for id in [Int32(5), 6] {
        logits = try model.logits(token: MLXArray([id]))
        MLX.eval(logits)
    }
    // The two paths reduce in a different order, so the float32 logits differ by ~0.009; the trim
    // that ran before this fix moved them by 4.05, which is still 80x outside this tolerance.
    #expect(allClose(whole, logits, rtol: 1e-2, atol: 1e-2).item(Bool.self))
    #expect(
        whole.argMax(axis: -1).item(Int32.self) == logits.argMax(axis: -1).item(Int32.self))
}

@Test func generateDropsTheRestOfAChunkAtAStopToken() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-generate-stop"))
    // A chunk carries two steps, so the second is already built when the first turns out to be a
    // stop token: the reply must end before it, not include it.
    let first = try model.logits(ids: [2, 3]).argMax(axis: -1).item(Int32.self)
    model.resetCache()
    let produced = try model.generate(prompt: [2, 3], maxTokens: 4, stopIDs: [first])
    #expect(produced.isEmpty)
}

@Test func aTokenArrayProducesTheSameLogitsAsTheIDsForm() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-decode"))
    let fromIDs = try model.logits(ids: [5])
    MLX.eval(fromIDs)
    model.resetCache()
    let fromArray = try model.logits(token: MLXArray([Int32(5)]))
    MLX.eval(fromArray)
    #expect(fromIDs.shape == fromArray.shape)
    #expect(allClose(fromIDs, fromArray).item(Bool.self))
}

@Test func reportsAnEmptyPromptAndAMissingTensor() throws {
    let model = try PlamoModel.load(directory: try tinyDirectory("model-errors"))
    #expect(throws: PlamoError.self) { try model.logits(ids: []) }
    #expect(throws: PlamoError.self) {
        try PlamoModel.make(config: try TinyModel.config(), arrays: [:])
    }
}

@Test func reportsAMissingWeightsFile() throws {
    let directory = try Fixtures.temporaryDirectory("model-missing")
    try Data(TinyModel.configJSON.utf8).write(to: directory.appendingPathComponent("config.json"))
    #expect(throws: PlamoError.self) { try PlamoModel.load(directory: directory) }
}

@Test func fusedNormAddNormMatchesSeparateNormsAndAdd() throws {
    let config = try TinyModel.config()
    let hidden = config.hiddenSize
    let residual = MLXArray((0..<(hidden * 3)).map { Float($0) / 7 - 1 }).reshaped([1, 3, hidden])
    let input = MLXArray((0..<(hidden * 3)).map { Float(($0 * 5) % 11) / 11 - 0.5 }).reshaped([
        1, 3, hidden,
    ])
    let weight1 = MLXArray([Float](repeating: 1.5, count: hidden))
    let weight2 = MLXArray([Float](repeating: 0.75, count: hidden))
    let fused = fusedNormAddNorm(
        residual, input, weight1, weight2, eps: MLXArray(config.rmsNormEps))
    let normalized = MLXFast.rmsNorm(input, weight: weight1, eps: config.rmsNormEps)
    let sum = residual + normalized
    let expected = MLXFast.rmsNorm(sum, weight: weight2, eps: config.rmsNormEps)
    #expect(allClose(fused.sum, sum, rtol: 1e-5, atol: 1e-5).item(Bool.self))
    #expect(allClose(fused.normed, expected, rtol: 1e-5, atol: 1e-5).item(Bool.self))
}

@Test func qkNormRoPEMatchesSeparateNormAndRotation() throws {
    for dtype in [DType.float32, DType.bfloat16] {
        let length = 3
        let heads = 2
        let kvHeads = 1
        let headDim = 4
        let qDim = heads * headDim
        let kvDim = kvHeads * headDim
        let count = length * (qDim + 2 * kvDim)
        let values = MLXArray((0..<count).map { Float($0) / 9 - 1 })
        let qkv = values.reshaped([length, qDim + 2 * kvDim]).asType(dtype)
        let qWeight = MLXArray([Float](repeating: 1.5, count: headDim)).asType(dtype)
        let kWeight = MLXArray([Float](repeating: 0.5, count: headDim)).asType(dtype)
        let eps: Float = 1e-5
        let json = "{\"rope_type\":\"default\",\"rope_theta\":10000}"
        let parameters = try JSONDecoder().decode(PlamoRopeParameters.self, from: Data(json.utf8))
        let rotary = Rotary(parameters)
        let parts = qkv.split(indices: [qDim, qDim + kvDim], axis: -1)
        func expected(_ x: MLXArray, _ weight: MLXArray) -> MLXArray {
            let normed = MLXFast.rmsNorm(
                x.reshaped([1, length, -1, headDim]).transposed(0, 2, 1, 3), weight: weight,
                eps: eps)
            return MLXFast.RoPE(
                normed, dimensions: headDim, traditional: false, base: 10_000, scale: 1, offset: 5)
        }
        let kernel = QKNormRoPE(
            qWeight: qWeight, kWeight: kWeight, eps: MLXArray(eps), logBase: rotary.logBase,
            heads: heads, kvHeads: kvHeads, headDim: headDim)
        let fused = kernel(qkv, offset: MLXArray(Int32(5)))
        let q = fused.q.reshaped([1, length, heads, headDim]).transposed(0, 2, 1, 3)
        let k = fused.k.reshaped([1, length, kvHeads, headDim]).transposed(0, 2, 1, 3)
        #expect(allClose(q, expected(parts[0], qWeight), rtol: 1e-3, atol: 1e-3).item(Bool.self))
        #expect(allClose(k, expected(parts[1], kWeight), rtol: 1e-3, atol: 1e-3).item(Bool.self))
        #expect(allClose(fused.v, parts[2]).item(Bool.self))
    }
}
