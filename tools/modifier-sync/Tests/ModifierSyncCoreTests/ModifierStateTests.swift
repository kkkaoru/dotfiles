@testable import ModifierSyncCore
import Testing

@Test
func modifiersFromDifferentKeyboardsAreCombined() {
  var state = ModifierState()
  state.update(.command, isDown: true, deviceID: 1)
  state.update(.shift, isDown: true, deviceID: 2)

  #expect(state.active == [.command, .shift])
  #expect(state.activeDeviceCount == 2)
}

@Test
func releasingOneKeyboardKeepsTheOtherKeyboardModifier() {
  var state = ModifierState()
  state.update(.command, isDown: true, deviceID: 1)
  state.update(.shift, isDown: true, deviceID: 2)
  state.update(.command, isDown: false, deviceID: 1)

  #expect(state.active == [.shift])
  #expect(state.activeDeviceCount == 1)
}

@Test
func releasingEveryModifierRemovesTheDevice() {
  var state = ModifierState()
  state.update(.option, isDown: true, deviceID: 7)
  state.update(.option, isDown: false, deviceID: 7)

  #expect(state.active.isEmpty)
  #expect(state.activeDeviceCount == 0)
}

@Test
func duplicatePressesAreIdempotent() {
  var state = ModifierState()
  state.update(.control, isDown: true, deviceID: 3)
  state.update(.control, isDown: true, deviceID: 3)
  state.update(.control, isDown: false, deviceID: 3)

  #expect(state.active.isEmpty)
}

@Test
func disconnectingAKeyboardDropsItsModifiers() {
  var state = ModifierState()
  state.update(.function, isDown: true, deviceID: 4)
  state.update(.shift, isDown: true, deviceID: 5)
  state.removeDevice(4)

  #expect(state.active == [.shift])
  #expect(state.activeDeviceCount == 1)
}

@Test
func removeAllClearsEveryKeyboard() {
  var state = ModifierState()
  state.update(.shift, isDown: true, deviceID: 1)
  state.update(.command, isDown: true, deviceID: 2)
  state.removeAll()

  #expect(state.active.isEmpty)
  #expect(state.activeDeviceCount == 0)
}

@Test(arguments: [
  (UInt32(0x07), UInt32(0xE0), Modifier.control),
  (UInt32(0x07), UInt32(0xE1), Modifier.shift),
  (UInt32(0x07), UInt32(0xE2), Modifier.option),
  (UInt32(0x07), UInt32(0xE3), Modifier.command),
  (UInt32(0x07), UInt32(0xE4), Modifier.control),
  (UInt32(0x07), UInt32(0xE5), Modifier.shift),
  (UInt32(0x07), UInt32(0xE6), Modifier.option),
  (UInt32(0x07), UInt32(0xE7), Modifier.command),
  (UInt32(0x00FF), UInt32(0x03), Modifier.function),
  (UInt32(0xFF01), UInt32(0x03), Modifier.function),
])
func hidUsagesMapToModifiers(usagePage: UInt32, usage: UInt32, expected: Modifier) {
  #expect(HIDModifierMap.modifier(usagePage: usagePage, usage: usage) == expected)
}

@Test(arguments: [
  (UInt32(0x07), UInt32(0x04)),
  (UInt32(0x07), UInt32(0xE8)),
  (UInt32(0x00FF), UInt32(0x04)),
  (UInt32(0xFF01), UInt32(0x04)),
  (UInt32(0x0C), UInt32(0x029D)),
])
func unknownHIDUsagesAreIgnored(usagePage: UInt32, usage: UInt32) {
  #expect(HIDModifierMap.modifier(usagePage: usagePage, usage: usage) == nil)
}
