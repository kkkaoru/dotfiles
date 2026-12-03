import Foundation
import Testing

@testable import PlamoCore

@Suite("MIL blob")
struct MILBlobTests {
    @Test("the header and metadata are little-endian and point at the tensor bytes")
    func headerAndMetadata() throws {
        let payload = Data([0xAA, 0xBB])
        let blob = MILBlob(entries: [MILBlob.Entry(dataType: 1, data: payload)])
        let bytes = [UInt8](blob.data)

        #expect(Array(bytes.prefix(8)) == [1, 0, 0, 0, 2, 0, 0, 0])
        #expect(blob.offsets == [64])
        #expect(
            Array(bytes[64..<88]) == [
                0xEF, 0xBE, 0xAD, 0xDE,
                1, 0, 0, 0,
                2, 0, 0, 0, 0, 0, 0, 0,
                128, 0, 0, 0, 0, 0, 0, 0,
            ])
        #expect(Array(bytes[128..<130]) == [0xAA, 0xBB])
    }
}
