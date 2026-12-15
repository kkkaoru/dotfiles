import Foundation
import Testing

@testable import PlamoCore

@Test func fillsFloatBuffersWithAndWithoutRemainders() {
    var values = [Float](repeating: 1, count: 37)
    values.withUnsafeMutableBufferPointer { Vector.fill($0, with: 2.5) }
    #expect(values == [Float](repeating: 2.5, count: 37))

    var slice = [Float](repeating: 1, count: 8)
    slice.withUnsafeMutableBufferPointer { Vector.fill($0, at: 2, count: 5, with: 0) }
    #expect(slice == [1, 1, 0, 0, 0, 0, 0, 1])

    var empty = [Float]()
    empty.withUnsafeMutableBufferPointer { Vector.fill($0, with: 1) }
    empty.withUnsafeMutableBufferPointer { Vector.fill($0, at: 0, count: 0, with: 1) }
    #expect(empty.isEmpty)
}

@Test func fillsAndCopiesWordBuffersWithAndWithoutRemainders() {
    let source = (0..<37).map { UInt16($0) }
    var copied = [UInt16](repeating: 0, count: 37)
    source.withUnsafeBufferPointer { sourceBuffer in
        copied.withUnsafeMutableBufferPointer { destinationBuffer in
            guard let sourceBase = sourceBuffer.baseAddress,
                let destinationBase = destinationBuffer.baseAddress
            else { return }
            Vector.copy(destinationBase, sourceBase, count: sourceBuffer.count)
        }
    }
    #expect(copied == source)

    var filled = [UInt16](repeating: 0, count: 20)
    filled.withUnsafeMutableBufferPointer { Vector.fill($0, with: 7) }
    #expect(filled == [UInt16](repeating: 7, count: 20))

    var empty = [UInt16]()
    empty.withUnsafeMutableBufferPointer { Vector.fill($0, with: 7) }
    #expect(empty.isEmpty)
}

@Test func convertsBetweenFloatAndFloat16() {
    let source = (0..<37).map { Float($0) / 4 }
    var half = [Float16](repeating: 0, count: source.count)
    source.withUnsafeBufferPointer { sourceBuffer in
        half.withUnsafeMutableBufferPointer { destinationBuffer in
            guard let destinationBase = destinationBuffer.baseAddress else { return }
            Vector.float16(destinationBase, from: sourceBuffer)
        }
    }
    #expect(half.map { Float($0) } == source)

    var roundTrip = [Float](repeating: 0, count: half.count)
    half.withUnsafeBufferPointer { sourceBuffer in
        roundTrip.withUnsafeMutableBufferPointer { destinationBuffer in
            guard let sourceBase = sourceBuffer.baseAddress else { return }
            Vector.floats(sourceBase, into: destinationBuffer)
        }
    }
    #expect(roundTrip == source)
}

@Test func conversionsAcceptEmptyInputs() {
    let emptyFloats = [Float]()
    var half = [Float16](repeating: 0, count: 1)
    half.withUnsafeMutableBufferPointer { destinationBuffer in
        guard let destinationBase = destinationBuffer.baseAddress else { return }
        emptyFloats.withUnsafeBufferPointer { Vector.float16(destinationBase, from: $0) }
    }

    let source: [Float16] = [1]
    var empty = [Float]()
    source.withUnsafeBufferPointer { sourceBuffer in
        guard let sourceBase = sourceBuffer.baseAddress else { return }
        empty.withUnsafeMutableBufferPointer { Vector.floats(sourceBase, into: $0) }
    }
    #expect(empty.isEmpty)
}

@Test func scalesAndMirrorsRopeFrequencies() {
    let frequencies = (0..<37).map { Float($0) / 8 }
    var angles = [Float](repeating: 0, count: frequencies.count)
    frequencies.withUnsafeBufferPointer { source in
        angles.withUnsafeMutableBufferPointer { destination in
            guard let sourceBase = source.baseAddress, let destinationBase = destination.baseAddress
            else { return }
            Vector.scale(destinationBase, sourceBase, count: source.count, by: 2)
        }
    }
    #expect(angles == frequencies.map { $0 * 2 })

    let short = [Float](repeating: 1, count: 5)
    var scaled = [Float](repeating: 0, count: 5)
    short.withUnsafeBufferPointer { source in
        scaled.withUnsafeMutableBufferPointer { destination in
            guard let sourceBase = source.baseAddress, let destinationBase = destination.baseAddress
            else { return }
            Vector.scale(destinationBase, sourceBase, count: source.count, by: 0.5)
        }
    }
    #expect(scaled == [Float](repeating: 0.5, count: 5))

    var mirrored = [UInt16](repeating: 0, count: 74)
    angles.withUnsafeBufferPointer { source in
        mirrored.withUnsafeMutableBufferPointer { destination in
            guard let sourceBase = source.baseAddress, let destinationBase = destination.baseAddress
            else { return }
            Vector.mirror(destinationBase, from: sourceBase, count: source.count)
        }
    }
    let expected = angles.map { Float16($0).bitPattern }
    #expect(Array(mirrored[0..<37]) == expected)
    #expect(Array(mirrored[37..<74]) == expected)

    var shortMirror = [UInt16](repeating: 0, count: 10)
    short.withUnsafeBufferPointer { source in
        shortMirror.withUnsafeMutableBufferPointer { destination in
            guard let sourceBase = source.baseAddress, let destinationBase = destination.baseAddress
            else { return }
            Vector.mirror(destinationBase, from: sourceBase, count: source.count)
        }
    }
    #expect(shortMirror == [UInt16](repeating: Float16(1).bitPattern, count: 10))
}
