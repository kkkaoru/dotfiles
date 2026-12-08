import CoreGraphics
import Foundation
import ModifierSyncCore

/// Adds the union of all keyboard modifiers to events before applications see them.
internal final class EventTap {
  internal let store: ModifierStateStore
  internal let preferences: ModifierPreferencesStore
  private let verbose: Bool
  internal private(set) var tap: CFMachPort?
  private var source: CFRunLoopSource?
  /// F-keys currently held because a media key was translated into them.
  internal var syntheticFunctionKeyCounts: [UInt16: Int] = [:]

  internal init(
    store: ModifierStateStore,
    preferences: ModifierPreferencesStore,
    verbose: Bool
  ) {
    self.store = store
    self.preferences = preferences
    self.verbose = verbose
  }

  internal func start() throws {
    let mask = Self.eventMask
    guard
      let tap = CGEvent.tapCreate(
        tap: .cghidEventTap,
        place: .headInsertEventTap,
        options: .defaultTap,
        eventsOfInterest: mask,
        callback: Self.callback,
        userInfo: Unmanaged.passUnretained(self).toOpaque()
      )
    else {
      throw ModifierSyncError.eventTapUnavailable
    }

    guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
      throw ModifierSyncError.eventTapUnavailable
    }

    self.tap = tap
    self.source = source
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    Log.info("event tap started")
  }

  internal func stop() {
    releaseSyntheticFunctionKeys()
    if let tap {
      CGEvent.tapEnable(tap: tap, enable: false)
    }
    if let source {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
    }
    source = nil
    tap = nil
  }

  private func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      reenableTap()
      return Unmanaged.passUnretained(event)
    }
    trackFunctionKey(type: type, event: event)
    if type.rawValue == Self.systemDefinedRawValue {
      return handleMediaKey(event: event)
    }
    return applyModifiers(type: type, event: event)
  }

  private func trackFunctionKey(type: CGEventType, event: CGEvent) {
    guard type == .flagsChanged, let isDown = Self.functionKeyIsDown(for: event) else {
      return
    }
    store.update(.function, isDown: isDown, deviceID: Self.functionDeviceID)
    if !isDown {
      releaseSyntheticFunctionKeys()
    }
    Log.info("fn \(isDown ? "down" : "up")")
  }

  private func applyModifiers(
    type: CGEventType,
    event: CGEvent
  ) -> Unmanaged<CGEvent> {
    let settings = preferences.current
    guard settings.isEnabled else {
      return Unmanaged.passUnretained(event)
    }

    let modifiers = linkedModifiers(type: type, event: event, settings: settings)
    // macOS can carry the Fn state onto a key from another keyboard. The IME
    // conversion keys must stay plain, even when no linked modifier is left.
    if Self.isIMEConversionKey(event) {
      event.flags.remove(.maskSecondaryFn)
    }
    guard !modifiers.isEmpty, Self.eventTypes.contains(type) else {
      return Unmanaged.passUnretained(event)
    }

    event.flags = event.flags.union(Self.eventFlags(for: modifiers))
    if verbose {
      Log.info("applied \(modifiers) to \(type)")
    }
    return Unmanaged.passUnretained(event)
  }

  private func linkedModifiers(
    type: CGEventType,
    event: CGEvent,
    settings: SyncPreferences
  ) -> Set<Modifier> {
    var modifiers = store.active.intersection(settings.linkedModifiers)
    if type == .flagsChanged, let changed = Self.releasedModifier(for: event) {
      // A release must not be re-added from a stale HID sample, or the key sticks.
      modifiers.remove(changed)
    }
    if settings.syncFunctionKeys, Self.isFunctionKey(event), store.active.contains(.function) {
      // F1–F12 syncing has its own toggle, so it also applies when the Fn link
      // itself is off: the user may want Fn for the F-row only.
      modifiers.insert(.function)
    }
    if Self.isIMEConversionKey(event) {
      // Fn is the trigger for media-key translation, not a modifier to forward:
      // macOS turns Fn+F6–F10 back into media keys and the Japanese IME ignores them.
      modifiers.remove(.function)
    }
    if !settings.syncFunctionKeys, Self.isFunctionKey(event) {
      modifiers.remove(.function)
    }
    return modifiers
  }

  private static let callback: CGEventTapCallBack = { _, type, event, context in
    guard let context else { return Unmanaged.passUnretained(event) }
    let tap = Unmanaged<EventTap>.fromOpaque(context).takeUnretainedValue()
    return tap.handle(type: type, event: event)
  }
}
