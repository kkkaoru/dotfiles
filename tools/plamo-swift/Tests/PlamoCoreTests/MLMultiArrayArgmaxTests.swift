import CoreML
import Foundation
import Testing

@testable import PlamoCore

@Suite("MLMultiArray argmax")
struct MLMultiArrayArgmaxTests {
    @Test("the first fp16 maximum wins a tie")
    func fp16Tie() throws {
        let array = try MLMultiArray.fp16([1, 3, 3, 2], shape: [1, 4])
        #expect(MLMultiArrayArgmax.argmax(in: array) == 1)
    }

    @Test("a non-fp16 array uses the general path")
    func float32Fallback() throws {
        let array = try MLMultiArray(shape: [1, 4], dataType: .float32)
        let pointer = array.dataPointer.bindMemory(to: Float32.self, capacity: 4)
        pointer[0] = 1
        pointer[1] = 5
        pointer[2] = 5
        pointer[3] = -1
        #expect(MLMultiArrayArgmax.argmax(in: array) == 1)
    }

    @Test("a strided fp16 array uses the general path")
    func stridedFallback() throws {
        let array = MLMultiArray(
            shape: [2, 3], dataType: .float16, strides: [4, 1])
        let pointer = array.dataPointer.bindMemory(to: Float16.self, capacity: 8)
        for index in 0..<8 { pointer[index] = Float16(index) }
        // Logical row-major values are [0,1,2,4,5,6], so the first maximum is index 5.
        #expect(MLMultiArrayArgmax.argmax(in: array) == 5)
    }

    @Test("an empty array has no maximum")
    func empty() throws {
        let array = try MLMultiArray(shape: [0], dataType: .float16)
        #expect(MLMultiArrayArgmax.argmax(in: array) == nil)
    }
}
