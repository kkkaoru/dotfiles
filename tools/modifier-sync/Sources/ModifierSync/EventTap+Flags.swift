import Carbon.HIToolbox
import CoreGraphics
import ModifierSyncCore

extension EventTap {
  internal static let modifierKeyCodes: [Int64: Modifier] = [
    Int64(kVK_Shift): .shift,
    Int64(kVK_RightShift): .shift,
    Int64(kVK_Control): .control,
    Int64(kVK_RightControl): .control,
    Int64(kVK_Option): .option,
    Int64(kVK_RightOption): .option,
    Int64(kVK_Command): .command,
    Int64(kVK_RightCommand): .command,
    Int64(kVK_Function): .function,
  ]

  /// F1–F12 are the keys whose Fn state the menu can turn off.
  internal static let functionKeyCodes: Set<Int64> = [
    Int64(kVK_F1),
    Int64(kVK_F2),
    Int64(kVK_F3),
    Int64(kVK_F4),
    Int64(kVK_F5),
    Int64(kVK_F6),
    Int64(kVK_F7),
    Int64(kVK_F8),
    Int64(kVK_F9),
    Int64(kVK_F10),
    Int64(kVK_F11),
    Int64(kVK_F12),
  ]

  /// F6–F10 are the Japanese IME conversion keys.
  ///
  /// They must arrive without Fn, or macOS reinterprets them as media keys and
  /// the IME ignores them.
  internal static let imeConversionKeyCodes: Set<Int64> = [
    Int64(kVK_F6),
    Int64(kVK_F7),
    Int64(kVK_F8),
    Int64(kVK_F9),
    Int64(kVK_F10),
  ]

  /// Newer Apple keyboards can report the globe/Fn key with this keycode.
  private static let globeKeyCode: Int64 = 0xB3

  /// Returns the Fn state for an Fn flags-changed event, or `nil` for other keys.
  internal static func functionKeyIsDown(for event: CGEvent) -> Bool? {
    let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
    guard keyCode == Int64(kVK_Function) || keyCode == globeKeyCode else {
      return nil
    }
    return event.flags.contains(.maskSecondaryFn)
  }

  internal static func isFunctionKey(_ event: CGEvent) -> Bool {
    functionKeyCodes.contains(event.getIntegerValueField(.keyboardEventKeycode))
  }

  internal static func isIMEConversionKey(_ event: CGEvent) -> Bool {
    imeConversionKeyCodes.contains(event.getIntegerValueField(.keyboardEventKeycode))
  }

  internal static func releasedModifier(for event: CGEvent) -> Modifier? {
    let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
    guard let modifier = modifierKeyCodes[keyCode] else { return nil }
    guard !event.flags.contains(eventFlag(for: modifier)) else { return nil }
    return modifier
  }

  internal static func eventFlag(for modifier: Modifier) -> CGEventFlags {
    switch modifier {
    case .shift:
      .maskShift

    case .control:
      .maskControl

    case .option:
      .maskAlternate

    case .command:
      .maskCommand

    case .function:
      .maskSecondaryFn
    }
  }

  internal static func eventFlags(for modifiers: Set<Modifier>) -> CGEventFlags {
    modifiers.reduce(into: CGEventFlags()) { flags, modifier in
      flags.insert(eventFlag(for: modifier))
    }
  }
}

extension EventTap {
  internal static let functionDeviceID = UInt64.max

  /// `NX_SYSDEFINED`; CoreGraphics imports the value without a Swift case name.
  internal static let systemDefinedRawValue: UInt32 = 14

  internal static let eventTypes: Set<CGEventType> = [
    .keyDown,
    .keyUp,
    .flagsChanged,
    .leftMouseDown,
    .leftMouseUp,
    .rightMouseDown,
    .rightMouseUp,
    .otherMouseDown,
    .otherMouseUp,
    .leftMouseDragged,
    .rightMouseDragged,
    .otherMouseDragged,
    .mouseMoved,
    .scrollWheel,
  ]

  internal static let eventMask: CGEventMask = {
    let modifiers = eventTypes.reduce(CGEventMask(0)) { mask, type in
      mask | (CGEventMask(1) << CGEventMask(type.rawValue))
    }
    return modifiers | (CGEventMask(1) << CGEventMask(systemDefinedRawValue))
  }()
}

extension EventTap {
  /// Re-enables a tap the system disabled and clears Fn lost while it was off.
  internal func reenableTap() {
    store.update(.function, isDown: false, deviceID: Self.functionDeviceID)
    releaseSyntheticFunctionKeys()
    if let tap {
      CGEvent.tapEnable(tap: tap, enable: true)
    }
  }
}
