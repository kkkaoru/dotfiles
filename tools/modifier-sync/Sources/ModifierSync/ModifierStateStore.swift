import Foundation
import ModifierSyncCore

/// Shares the per-keyboard modifier state between the HID and event-tap callbacks.
///
/// The lock keeps the two callback sources independent of their run-loop ordering.
internal final class ModifierStateStore: @unchecked Sendable {
  private let lock = NSLock()
  private var state = ModifierState()

  internal func update(_ modifier: Modifier, isDown: Bool, deviceID: UInt64) {
    lock.lock()
    defer { lock.unlock() }
    state.update(modifier, isDown: isDown, deviceID: deviceID)
  }

  internal func removeDevice(_ deviceID: UInt64) {
    lock.lock()
    defer { lock.unlock() }
    state.removeDevice(deviceID)
  }

  internal func removeAll() {
    lock.lock()
    defer { lock.unlock() }
    state.removeAll()
  }

  internal var active: Set<Modifier> {
    lock.lock()
    defer { lock.unlock() }
    return state.active
  }
}
