/// The union of modifier keys currently held on all attached keyboards.
public struct ModifierState: Sendable, Equatable {
  private var modifiersByDevice: [UInt64: Set<Modifier>] = [:]

  /// Creates an empty state.
  public init() {
    // Empty until a keyboard reports a modifier.
  }

  /// The modifiers held on at least one keyboard.
  public var active: Set<Modifier> {
    modifiersByDevice.values.reduce(into: Set<Modifier>()) { result, modifiers in
      result.formUnion(modifiers)
    }
  }

  /// The number of keyboards currently holding at least one modifier.
  public var activeDeviceCount: Int {
    modifiersByDevice.count
  }

  /// Records a press or release for one keyboard.
  public mutating func update(_ modifier: Modifier, isDown: Bool, deviceID: UInt64) {
    if isDown {
      modifiersByDevice[deviceID, default: []].insert(modifier)
      return
    }

    modifiersByDevice[deviceID]?.remove(modifier)
    if modifiersByDevice[deviceID]?.isEmpty == true {
      modifiersByDevice.removeValue(forKey: deviceID)
    }
  }

  /// Drops every modifier held by a keyboard that was disconnected.
  public mutating func removeDevice(_ deviceID: UInt64) {
    modifiersByDevice.removeValue(forKey: deviceID)
  }

  /// Drops all state, for example when the daemon starts or stops.
  public mutating func removeAll() {
    modifiersByDevice.removeAll()
  }
}
