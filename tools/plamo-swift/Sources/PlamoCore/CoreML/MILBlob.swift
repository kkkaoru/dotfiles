import Foundation

/// MIL blob storage v2, the file Core ML's `const` op reads through `BlobFileValue`.
///
/// A blob starts with a 64-byte header, then 64-byte-aligned entries. Each entry has a 64-byte
/// metadata block followed by its raw tensor bytes; the offset in the MIL text points at the
/// metadata block, not at the tensor data. Keeping weights here instead of inline makes the model
/// text small and lets Core ML load the bytes as resident constants.
internal struct MILBlob {
    /// One raw tensor in the blob.
    internal struct Entry {
        /// The MIL blob data type. `1` is float16, which is the decoder's storage format.
        internal let dataType: UInt32
        /// The tensor's bytes in row-major order.
        internal let data: Data
    }

    /// The complete `weight.bin` bytes.
    internal let data: Data
    /// Metadata offsets, one per entry, in the order the entries were supplied.
    internal let offsets: [UInt64]

    private static let alignment = 64
    private static let version: UInt32 = 2
    private static let sentinel: UInt32 = 0xDEAD_BEEF

    /// Writes `entries` in order and records each entry's metadata offset.
    internal init(entries: [Entry]) {
        var data = Data()
        appendLittleEndian(UInt32(entries.count), to: &data)
        appendLittleEndian(Self.version, to: &data)
        data.append(Data(repeating: 0, count: Self.alignment - data.count))

        var offsets = [UInt64]()
        for entry in entries {
            data.append(Data(repeating: 0, count: Self.padding(for: data.count)))
            let metadataOffset = UInt64(data.count)
            let dataOffset = metadataOffset + UInt64(Self.alignment)

            var metadata = Data()
            appendLittleEndian(Self.sentinel, to: &metadata)
            appendLittleEndian(entry.dataType, to: &metadata)
            appendLittleEndian(UInt64(entry.data.count), to: &metadata)
            appendLittleEndian(dataOffset, to: &metadata)
            metadata.append(Data(repeating: 0, count: Self.alignment - metadata.count))

            data.append(metadata)
            data.append(entry.data)
            offsets.append(metadataOffset)
        }
        self.data = data
        self.offsets = offsets
    }

    private static func padding(for count: Int) -> Int {
        let remainder = count % alignment
        return remainder == 0 ? 0 : alignment - remainder
    }
}

private func appendLittleEndian<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
    var remaining = value.littleEndian
    for _ in 0..<(T.bitWidth / 8) {
        data.append(UInt8(truncatingIfNeeded: remaining))
        remaining >>= 8
    }
}
