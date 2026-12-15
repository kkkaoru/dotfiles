import Foundation

/// Vectorised primitives for the CPU-side buffers beside the MLX/Metal graph.
internal enum Vector {
    /// Lanes in one 16-byte/32-byte/64-byte SIMD register on Apple Silicon.
    internal static let lanes = 16

    /// Fills `count` floats with `value` using 16-lane stores.
    internal static func fill(
        _ pointer: UnsafeMutablePointer<Float>, count: Int, with value: Float
    ) {
        let vector = SIMD16<Float>(repeating: value)
        var index = 0
        while index + lanes <= count {
            UnsafeMutableRawPointer(pointer).advanced(by: index * MemoryLayout<Float>.stride)
                .storeBytes(of: vector, as: SIMD16<Float>.self)
            index += lanes
        }
        while index < count {
            pointer[index] = value
            index += 1
        }
    }

    /// Fills a float buffer, including an empty one.
    internal static func fill(_ buffer: UnsafeMutableBufferPointer<Float>, with value: Float) {
        guard let base = buffer.baseAddress else { return }
        fill(base, count: buffer.count, with: value)
    }

    /// Fills a slice of a float buffer starting at `offset`.
    internal static func fill(
        _ buffer: UnsafeMutableBufferPointer<Float>, at offset: Int, count: Int, with value: Float
    ) {
        guard let base = buffer.baseAddress else { return }
        fill(base.advanced(by: offset), count: count, with: value)
    }

    /// Fills `count` 16-bit words with `value` using 16-lane stores.
    internal static func fill(
        _ pointer: UnsafeMutablePointer<UInt16>, count: Int, with value: UInt16
    ) {
        let vector = SIMD16<UInt16>(repeating: value)
        var index = 0
        while index + lanes <= count {
            UnsafeMutableRawPointer(pointer).advanced(by: index * MemoryLayout<UInt16>.stride)
                .storeBytes(of: vector, as: SIMD16<UInt16>.self)
            index += lanes
        }
        while index < count {
            pointer[index] = value
            index += 1
        }
    }

    /// Fills a 16-bit word buffer, including an empty one.
    internal static func fill(_ buffer: UnsafeMutableBufferPointer<UInt16>, with value: UInt16) {
        guard let base = buffer.baseAddress else { return }
        fill(base, count: buffer.count, with: value)
    }

    /// Copies `count` 16-bit words using 16-lane loads and stores.
    internal static func copy(
        _ destination: UnsafeMutablePointer<UInt16>, _ source: UnsafePointer<UInt16>, count: Int
    ) {
        var index = 0
        while index + lanes <= count {
            let byteOffset = index * MemoryLayout<UInt16>.stride
            let chunk = UnsafeRawPointer(source).advanced(by: byteOffset).loadUnaligned(
                as: SIMD16<UInt16>.self)
            UnsafeMutableRawPointer(destination).advanced(by: byteOffset).storeBytes(
                of: chunk, as: SIMD16<UInt16>.self)
            index += lanes
        }
        while index < count {
            destination[index] = source[index]
            index += 1
        }
    }

    /// Multiplies `count` floats by `factor` using 16-lane loads, multiplies and stores.
    internal static func scale(
        _ destination: UnsafeMutablePointer<Float>, _ source: UnsafePointer<Float>, count: Int,
        by factor: Float
    ) {
        let scaled = SIMD16<Float>(repeating: factor)
        var index = 0
        while index + lanes <= count {
            let byteOffset = index * MemoryLayout<Float>.stride
            let chunk = UnsafeRawPointer(source).advanced(by: byteOffset).loadUnaligned(
                as: SIMD16<Float>.self)
            UnsafeMutableRawPointer(destination).advanced(by: byteOffset).storeBytes(
                of: chunk * scaled, as: SIMD16<Float>.self)
            index += lanes
        }
        while index < count {
            destination[index] = source[index] * factor
            index += 1
        }
    }

    /// Converts fp32 values to fp16 and writes each value into both halves of a `2 * count` row:
    /// the RoPE table repeats the frequency vector so cos/sin match the graph's `headDim`.
    internal static func mirror(
        _ destination: UnsafeMutablePointer<UInt16>, from source: UnsafePointer<Float>, count: Int
    ) {
        var index = 0
        while index + lanes <= count {
            let chunk = UnsafeRawPointer(source).advanced(by: index * MemoryLayout<Float>.stride)
                .loadUnaligned(as: SIMD16<Float>.self)
            let bits = SIMD16<Float16>(chunk)
            for lane in 0..<lanes {
                let pattern = bits[lane].bitPattern
                destination[index + lane] = pattern
                destination[index + lane + count] = pattern
            }
            index += lanes
        }
        while index < count {
            let pattern = Float16(source[index]).bitPattern
            destination[index] = pattern
            destination[index + count] = pattern
            index += 1
        }
    }

    /// Converts fp32 values to fp16 storage using 16-lane stores.
    internal static func float16(
        _ destination: UnsafeMutablePointer<Float16>, from source: UnsafeBufferPointer<Float>
    ) {
        guard let base = source.baseAddress else { return }
        let count = source.count
        var index = 0
        while index + lanes <= count {
            let chunk = UnsafeRawPointer(base).advanced(by: index * MemoryLayout<Float>.stride)
                .loadUnaligned(as: SIMD16<Float>.self)
            let converted = SIMD16<Float16>(chunk)
            UnsafeMutableRawPointer(destination)
                .advanced(by: index * MemoryLayout<Float16>.stride)
                .storeBytes(of: converted, as: SIMD16<Float16>.self)
            index += lanes
        }
        while index < count {
            destination[index] = Float16(base[index])
            index += 1
        }
    }

    /// Converts fp16 storage to fp32 values using 16-lane loads and stores.
    internal static func floats(
        _ source: UnsafePointer<Float16>, into destination: UnsafeMutableBufferPointer<Float>
    ) {
        guard let base = destination.baseAddress else { return }
        let count = destination.count
        var index = 0
        while index + lanes <= count {
            let chunk = UnsafeRawPointer(source)
                .advanced(by: index * MemoryLayout<Float16>.stride)
                .loadUnaligned(as: SIMD16<Float16>.self)
            let converted = SIMD16<Float>(chunk)
            UnsafeMutableRawPointer(base).advanced(by: index * MemoryLayout<Float>.stride)
                .storeBytes(of: converted, as: SIMD16<Float>.self)
            index += lanes
        }
        while index < count {
            base[index] = Float(source[index])
            index += 1
        }
    }
}
