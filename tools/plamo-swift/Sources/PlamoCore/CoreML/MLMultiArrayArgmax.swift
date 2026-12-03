import CoreML
import Foundation

/// The first index holding the largest value, matching MLX's argmax tie-breaking.
internal enum MLMultiArrayArgmax {
    /// Reads fp16 storage directly when it is contiguous; other layouts use the general path.
    internal static func argmax(in array: MLMultiArray) -> Int? {
        let shape = array.shape.map { $0.intValue }
        let count = shape.reduce(1, *)
        guard count > 0 else { return nil }
        let strides = array.strides.map { $0.intValue }
        if array.dataType == .float16, isContiguous(shape: shape, strides: strides) {
            let pointer = array.dataPointer.bindMemory(to: Float16.self, capacity: count)
            var best = 0
            for index in 1..<count where pointer[index] > pointer[best] { best = index }
            return best
        }
        var best = 0
        var bestValue = value(of: array, at: 0, shape: shape)
        for index in 1..<count {
            let candidate = value(of: array, at: index, shape: shape)
            if candidate > bestValue {
                best = index
                bestValue = candidate
            }
        }
        return best
    }

    private static func isContiguous(shape: [Int], strides: [Int]) -> Bool {
        var expected = 1
        for (size, stride) in zip(shape.reversed(), strides.reversed()) {
            guard stride == expected else { return false }
            expected *= size
        }
        return true
    }

    private static func value(of array: MLMultiArray, at linear: Int, shape: [Int]) -> Float {
        var remainder = linear
        var indices = [Int](repeating: 0, count: shape.count)
        for axis in stride(from: shape.count - 1, through: 0, by: -1) {
            indices[axis] = remainder % shape[axis]
            remainder /= shape[axis]
        }
        return array[indices.map { NSNumber(value: $0) }].floatValue
    }
}
