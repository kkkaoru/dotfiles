import Foundation
import MLX
import Testing

@testable import PlamoCore

private func parameters(theta: Float) throws -> PlamoRopeParameters {
    let json = "{\"rope_type\":\"default\",\"rope_theta\":\(theta)}"
    return try JSONDecoder().decode(PlamoRopeParameters.self, from: Data(json.utf8))
}

@Test func aLargerThetaChangesTheFrequencies() throws {
    let slow = Rotary(try parameters(theta: 1_000_000))
    let fast = Rotary(try parameters(theta: 10_000))
    MLX.eval(slow.logBase, fast.logBase)
    #expect(slow.logBase.item(Float.self) > fast.logBase.item(Float.self))
}
