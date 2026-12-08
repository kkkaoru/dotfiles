import Foundation
import ModifierSyncCore

/// Owns the HID monitor and event tap for the lifetime of the menu bar app.
@MainActor
internal final class SyncController {
  private let store = ModifierStateStore()
  private let preferences: ModifierPreferencesStore
  private var hidMonitor: HIDMonitor?
  private var eventTap: EventTap?
  private var cachedKeyboardCount = 0
  private var cachedKeyboardCountAt = Date.distantPast
  private static let keyboardCountCacheSeconds: TimeInterval = 2

  internal private(set) var isRunning = false
  internal private(set) var lastError: String?

  internal init(preferences: ModifierPreferencesStore) {
    self.preferences = preferences
  }

  internal func startIfPermitted() -> Bool {
    guard !isRunning else { return true }
    guard SystemPermissions.current().isReady else {
      lastError = "Input Monitoring and Accessibility are required"
      return false
    }

    let monitor = HIDMonitor(store: store, verbose: false)
    let tap = EventTap(store: store, preferences: preferences, verbose: false)

    do {
      try monitor.start()
      try tap.start()
    } catch {
      monitor.stop()
      lastError = String(describing: error)
      return false
    }

    hidMonitor = monitor
    eventTap = tap
    isRunning = true
    lastError = nil
    return true
  }

  internal func stop() {
    eventTap?.stop()
    hidMonitor?.stop()
    eventTap = nil
    hidMonitor = nil
    isRunning = false
  }

  internal func restart() {
    stop()
    _ = startIfPermitted()
  }

  /// Clears modifier state a missed key-up could have left behind across sleep.
  internal func resetAfterWake() {
    hidMonitor?.reset()
    eventTap?.releaseSyntheticFunctionKeys()
  }

  internal var keyboardCount: Int {
    let now = Date()
    if now.timeIntervalSince(cachedKeyboardCountAt) >= Self.keyboardCountCacheSeconds {
      cachedKeyboardCount = HIDDeviceInventory.keyboardCount()
      cachedKeyboardCountAt = now
    }
    return cachedKeyboardCount
  }
}
