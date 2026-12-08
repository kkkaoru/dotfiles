import CoreFoundation
import Foundation
import IOKit.hid

internal enum HIDDeviceInventory {
  internal static func keyboardCount() -> Int {
    let manager = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
    IOHIDManagerSetDeviceMatchingMultiple(manager, Self.deviceMatching as CFArray)
    guard let devices = IOHIDManagerCopyDevices(manager) else { return 0 }
    return CFSetGetCount(devices)
  }

  private static let deviceMatching: [[String: NSNumber]] = [
    [
      kIOHIDDeviceUsagePageKey: NSNumber(value: kHIDPage_GenericDesktop),
      kIOHIDDeviceUsageKey: NSNumber(value: kHIDUsage_GD_Keyboard),
    ],
    [
      kIOHIDDeviceUsagePageKey: NSNumber(value: kHIDPage_GenericDesktop),
      kIOHIDDeviceUsageKey: NSNumber(value: kHIDUsage_GD_Keypad),
    ],
  ]
}
