@testable import ModifierSyncCore
import Testing

@Test
func decodesMediaKeyDown() {
  let data1 = Int64(18 << 16) | Int64(0xA << 8)

  #expect(
    MediaKeyDecoder.decode(data1: data1, subtype: 8)
      == MediaKeyEvent(keyType: 18, phase: .keyDown)
  )
}

@Test
func decodesMediaKeyRepeat() {
  let data1 = Int64(16 << 16) | Int64(0xC << 8)

  #expect(
    MediaKeyDecoder.decode(data1: data1, subtype: 8)
      == MediaKeyEvent(keyType: 16, phase: .repeatKey)
  )
}

@Test
func decodesMediaKeyUp() {
  let data1 = Int64(0 << 16) | Int64(0xB << 8)

  #expect(
    MediaKeyDecoder.decode(data1: data1, subtype: 8)
      == MediaKeyEvent(keyType: 0, phase: .keyUp)
  )
}

@Test
func ignoresOtherSystemDefinedSubtypes() {
  let data1 = Int64(18 << 16) | Int64(0xA << 8)

  #expect(MediaKeyDecoder.decode(data1: data1, subtype: 7) == nil)
}

@Test(arguments: [
  Int64(18 << 16) | Int64(0xE << 8),
  Int64(18 << 16) | Int64(0x1 << 8),
  Int64(18 << 16) | Int64(0xD << 8),
])
func ignoresUnknownMediaKeyStates(data1: Int64) {
  #expect(MediaKeyDecoder.decode(data1: data1, subtype: 8) == nil)
}

@Test(arguments: [
  (UInt32(3), UInt16(122)),
  (UInt32(2), UInt16(120)),
  (UInt32(160), UInt16(99)),
  (UInt32(13), UInt16(99)),
  (UInt32(131), UInt16(118)),
  (UInt32(22), UInt16(96)),
  (UInt32(21), UInt16(97)),
  (UInt32(18), UInt16(98)),
  (UInt32(16), UInt16(100)),
  (UInt32(17), UInt16(101)),
  (UInt32(7), UInt16(109)),
  (UInt32(1), UInt16(103)),
  (UInt32(0), UInt16(111)),
])
func mediaKeysMapToTheirFunctionKey(keyType: UInt32, expected: UInt16) {
  #expect(MediaKeyMap.functionKeyCode(forMediaKey: keyType) == expected)
}

@Test(arguments: [UInt32(4), UInt32(5), UInt32(255)])
func unknownMediaKeysAreIgnored(keyType: UInt32) {
  #expect(MediaKeyMap.functionKeyCode(forMediaKey: keyType) == nil)
}
