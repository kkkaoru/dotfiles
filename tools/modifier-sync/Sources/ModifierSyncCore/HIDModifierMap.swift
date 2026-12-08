/// Maps raw HID usages from a keyboard element to a shared modifier.
public enum HIDModifierMap {
  private enum UsagePage {
    static let keyboard: UInt32 = 0x07
    static let appleVendorTopCase: UInt32 = 0x00FF
    static let appleVendorKeyboard: UInt32 = 0xFF01
  }

  private enum Usage {
    static let leftControl: UInt32 = 0xE0
    static let leftShift: UInt32 = 0xE1
    static let leftOption: UInt32 = 0xE2
    static let leftCommand: UInt32 = 0xE3
    static let rightControl: UInt32 = 0xE4
    static let rightShift: UInt32 = 0xE5
    static let rightOption: UInt32 = 0xE6
    static let rightCommand: UInt32 = 0xE7
    static let function: UInt32 = 0x03
  }

  /// Returns the modifier represented by a HID element, or `nil` for other keys.
  public static func modifier(usagePage: UInt32, usage: UInt32) -> Modifier? {
    if usagePage == UsagePage.keyboard {
      return keyboardModifier(usage: usage)
    }

    if usagePage == UsagePage.appleVendorTopCase || usagePage == UsagePage.appleVendorKeyboard {
      return usage == Usage.function ? .function : nil
    }

    return nil
  }

  private static func keyboardModifier(usage: UInt32) -> Modifier? {
    switch usage {
    case Usage.leftControl, Usage.rightControl:
      .control

    case Usage.leftShift, Usage.rightShift:
      .shift

    case Usage.leftOption, Usage.rightOption:
      .option

    case Usage.leftCommand, Usage.rightCommand:
      .command

    default:
      nil
    }
  }
}
