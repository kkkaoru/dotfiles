import Foundation
import ModifierSyncCore

/// Persists the menu bar choices and gives the event tap a thread-safe snapshot.
internal final class ModifierPreferencesStore: @unchecked Sendable {
  private enum Keys {
    static let enabled = "modifierSync.enabled"
    static let linked = "modifierSync.linkedModifiers"
    static let functionKeys = "modifierSync.syncFunctionKeys"
  }

  private let lock = NSLock()
  private let defaults: UserDefaults
  private var value: SyncPreferences

  internal init(defaults: UserDefaults) {
    self.defaults = defaults
    var loaded = SyncPreferences()

    if defaults.object(forKey: Keys.enabled) != nil {
      loaded.isEnabled = defaults.bool(forKey: Keys.enabled)
    }
    if let rawValues = defaults.array(forKey: Keys.linked) as? [NSNumber] {
      loaded.linkedModifiers = Set(
        rawValues.compactMap { Modifier(rawValue: $0.uint64Value) }
      )
    }
    if defaults.object(forKey: Keys.functionKeys) != nil {
      loaded.syncFunctionKeys = defaults.bool(forKey: Keys.functionKeys)
    }
    value = loaded
  }

  internal var current: SyncPreferences {
    lock.lock()
    defer { lock.unlock() }
    return value
  }

  internal func setEnabled(_ enabled: Bool) {
    update { $0.isEnabled = enabled }
  }

  internal func setLinked(_ modifier: Modifier, _ linked: Bool) {
    update { $0.setLinked(modifier, linked) }
  }

  internal func setSyncFunctionKeys(_ enabled: Bool) {
    update { $0.setSyncFunctionKeys(enabled) }
  }

  private func update(_ body: (inout SyncPreferences) -> Void) {
    lock.lock()
    body(&value)
    let snapshot = value
    lock.unlock()

    defaults.set(snapshot.isEnabled, forKey: Keys.enabled)
    defaults.set(
      snapshot.linkedModifiers.map(\.rawValue).sorted(),
      forKey: Keys.linked
    )
    defaults.set(snapshot.syncFunctionKeys, forKey: Keys.functionKeys)
  }
}
