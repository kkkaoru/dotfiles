/// User-controlled on/off state for modifier sharing.
public struct SyncPreferences: Sendable, Equatable {
  /// Whether modifier sharing is active at all.
  public var isEnabled: Bool

  /// The modifiers that may be copied from another keyboard.
  public var linkedModifiers: Set<Modifier>

  /// Whether Fn is copied onto F1–F12 on another keyboard.
  public var syncFunctionKeys: Bool

  /// Creates preferences with sharing on, every modifier linked, and F1–F12 synced.
  public init(
    isEnabled: Bool = true,
    linkedModifiers: Set<Modifier> = Set(Modifier.allCases),
    syncFunctionKeys: Bool = true
  ) {
    self.isEnabled = isEnabled
    self.linkedModifiers = linkedModifiers
    self.syncFunctionKeys = syncFunctionKeys
  }

  /// Whether one modifier is currently linked.
  public func isLinked(_ modifier: Modifier) -> Bool {
    linkedModifiers.contains(modifier)
  }

  /// Turns one modifier link on or off without changing the others.
  public mutating func setLinked(_ modifier: Modifier, _ linked: Bool) {
    if linked {
      linkedModifiers.insert(modifier)
    } else {
      linkedModifiers.remove(modifier)
    }
  }

  /// Turns Fn copying onto F1–F12 on or off without changing the other links.
  public mutating func setSyncFunctionKeys(_ enabled: Bool) {
    syncFunctionKeys = enabled
  }
}
