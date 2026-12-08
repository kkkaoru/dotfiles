import CoreFoundation
import Foundation
import IOKit
import IOKit.hid
import ModifierSyncCore

/// Observes raw modifier elements on every attached keyboard.
internal final class HIDMonitor {
  private let manager: IOHIDManager
  private let store: ModifierStateStore
  private let verbose: Bool
  private let callbackBox: CallbackBox

  internal init(store: ModifierStateStore, verbose: Bool) {
    self.store = store
    self.verbose = verbose
    callbackBox = CallbackBox(store: store, verbose: verbose)
    manager = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
  }

  internal func start() throws {
    IOHIDManagerSetDeviceMatchingMultiple(manager, Self.deviceMatching as CFArray)

    let context = Unmanaged.passUnretained(callbackBox).toOpaque()
    IOHIDManagerRegisterDeviceMatchingCallback(manager, Self.deviceMatched, context)
    IOHIDManagerRegisterDeviceRemovalCallback(manager, Self.deviceRemoved, context)
    IOHIDManagerRegisterInputValueCallback(manager, Self.inputValue, context)
    IOHIDManagerScheduleWithRunLoop(
      manager,
      CFRunLoopGetMain(),
      CFRunLoopMode.commonModes.rawValue
    )

    let result = IOHIDManagerOpen(manager, IOOptionBits(kIOHIDOptionsTypeNone))
    guard result == kIOReturnSuccess else {
      throw ModifierSyncError.hidOpenFailed(result)
    }
    Log.info("keyboard monitor started")
  }

  internal func stop() {
    IOHIDManagerUnscheduleFromRunLoop(
      manager,
      CFRunLoopGetMain(),
      CFRunLoopMode.commonModes.rawValue
    )
    IOHIDManagerClose(manager, IOOptionBits(kIOHIDOptionsTypeNone))
    store.removeAll()
  }

  /// Drops state that sleep can leave behind when a key-up was never delivered.
  internal func reset() {
    store.removeAll()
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

  private static let deviceMatched: IOHIDDeviceCallback = { context, _, _, device in
    guard let context else { return }
    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
    guard let deviceID = box.registryID(for: device) else { return }
    // A reconnect can reuse the registry ID; drop any state left by the old one.
    box.store.removeDevice(deviceID)
    if box.verbose {
      Log.info("keyboard connected id=\(deviceID)")
    }
  }

  private static let deviceRemoved: IOHIDDeviceCallback = { context, _, _, device in
    guard let context else { return }
    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
    guard let deviceID = box.registryID(for: device) else { return }
    box.store.removeDevice(deviceID)
    if box.verbose {
      Log.info("keyboard disconnected id=\(deviceID)")
    }
  }

  private static let inputValue: IOHIDValueCallback = { context, _, _, value in
    guard let context else { return }
    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
    box.handle(value: value)
  }
}

/// Owns the callback context and keeps it alive for the lifetime of the HID manager.
private final class CallbackBox {
  let store: ModifierStateStore
  let verbose: Bool

  init(store: ModifierStateStore, verbose: Bool) {
    self.store = store
    self.verbose = verbose
  }

  func handle(value: IOHIDValue) {
    let element = IOHIDValueGetElement(value)
    let usagePage = IOHIDElementGetUsagePage(element)
    let usage = IOHIDElementGetUsage(element)
    // Fn comes from flagsChanged: Apple top-case reports it inside a bitfield,
    // not as a boolean element, so HID and event tracking must not both count it.
    guard
      let modifier = HIDModifierMap.modifier(usagePage: usagePage, usage: usage),
      modifier != .function
    else {
      return
    }
    guard let deviceID = registryID(for: IOHIDElementGetDevice(element)) else {
      return
    }

    let isDown = IOHIDValueGetIntegerValue(value) != 0
    store.update(modifier, isDown: isDown, deviceID: deviceID)
    if verbose {
      Log.info("\(modifier) \(isDown ? "down" : "up") id=\(deviceID)")
    }
  }

  func registryID(for device: IOHIDDevice) -> UInt64? {
    let service = IOHIDDeviceGetService(device)
    guard service != 0 else { return nil }

    var registryID: UInt64 = 0
    let result = IORegistryEntryGetRegistryEntryID(service, &registryID)
    guard result == KERN_SUCCESS else { return nil }
    return registryID
  }
}

internal enum ModifierSyncError: Error {
  case hidOpenFailed(IOReturn)
  case eventTapUnavailable
}
