import AppKit
import CoreGraphics
import ModifierSyncCore

extension EventTap {
  // The decode plus the three media phases exceed the rule's limit of five.
  // swiftlint:disable cyclomatic_complexity
  /// Translates a media key from another keyboard into the F-key printed on it
  /// when Fn is held, so Fn+F7 behaves like F7 on a single keyboard.
  internal func handleMediaKey(event: CGEvent) -> Unmanaged<CGEvent>? {
    guard let decoded = decodeMediaKey(event) else {
      return Unmanaged.passUnretained(event)
    }
    let media = decoded.media
    let keyCode = decoded.keyCode

    let settings = preferences.current
    let modifiers = store.active.intersection(settings.linkedModifiers)
    var flags = event.flags.union(Self.eventFlags(for: modifiers))
    if Self.imeConversionKeyCodes.contains(Int64(keyCode)) {
      // The IME ignores Fn+F6–F10, so the synthetic F-key must be plain.
      flags.remove(.maskSecondaryFn)
    }

    // A synthetic F-key must be released or repeated even when Fn or the toggle
    // changed between the press and the release, or it stays down in the system.
    switch media.phase {
    case .keyUp:
      return mediaKeyUp(keyCode: keyCode, flags: flags, event: event)

    case .repeatKey where syntheticFunctionKeyCounts[keyCode] != nil:
      return mediaKeyRepeat(keyCode: keyCode, flags: flags, event: event)

    case .keyDown, .repeatKey:
      break
    }

    guard settings.isEnabled, settings.syncFunctionKeys else {
      return Unmanaged.passUnretained(event)
    }
    // F1–F12 syncing has its own toggle: Fn may be unlinked for ordinary keys
    // while Fn+F1–F12 still translates media keys. A media event can also carry
    // Fn itself when both keys arrive in the same HID report.
    guard store.active.contains(.function) || event.flags.contains(.maskSecondaryFn) else {
      return Unmanaged.passUnretained(event)
    }

    return handle(media: media, keyCode: keyCode, flags: flags, event: event)
  }
  // swiftlint:enable cyclomatic_complexity

  private func decodeMediaKey(_ event: CGEvent) -> (media: MediaKeyEvent, keyCode: UInt16)? {
    guard let subtype = NSEvent(cgEvent: event)?.subtype.rawValue else { return nil }
    guard
      let media = MediaKeyDecoder.decode(
        data1: event.getIntegerValueField(.eventSourceUserData),
        subtype: subtype
      )
    else {
      return nil
    }
    guard let keyCode = MediaKeyMap.functionKeyCode(forMediaKey: media.keyType) else {
      return nil
    }
    return (media, keyCode)
  }

  private func handle(
    media: MediaKeyEvent,
    keyCode: UInt16,
    flags: CGEventFlags,
    event: CGEvent
  ) -> Unmanaged<CGEvent>? {
    switch media.phase {
    case .keyDown:
      return mediaKeyDown(
        media: media,
        keyCode: keyCode,
        flags: flags
      )

    case .repeatKey:
      return mediaKeyRepeat(keyCode: keyCode, flags: flags, event: event)

    case .keyUp:
      return mediaKeyUp(keyCode: keyCode, flags: flags, event: event)
    }
  }

  private func mediaKeyDown(
    media: MediaKeyEvent,
    keyCode: UInt16,
    flags: CGEventFlags
  ) -> Unmanaged<CGEvent>? {
    syntheticFunctionKeyCounts[keyCode, default: 0] += 1
    postFunctionKey(keyCode: keyCode, isDown: true, flags: flags)
    Log.info("fn applied to media key \(media.keyType) as keycode \(keyCode)")
    return nil
  }

  private func mediaKeyRepeat(
    keyCode: UInt16,
    flags: CGEventFlags,
    event: CGEvent
  ) -> Unmanaged<CGEvent>? {
    guard syntheticFunctionKeyCounts[keyCode] != nil else {
      return Unmanaged.passUnretained(event)
    }
    postFunctionKey(keyCode: keyCode, isDown: true, flags: flags, isRepeat: true)
    return nil
  }

  private func mediaKeyUp(
    keyCode: UInt16,
    flags: CGEventFlags,
    event: CGEvent
  ) -> Unmanaged<CGEvent>? {
    guard let count = syntheticFunctionKeyCounts[keyCode] else {
      return Unmanaged.passUnretained(event)
    }
    if count > 1 {
      syntheticFunctionKeyCounts[keyCode] = count - 1
      return nil
    }
    syntheticFunctionKeyCounts.removeValue(forKey: keyCode)
    postFunctionKey(keyCode: keyCode, isDown: false, flags: flags)
    return nil
  }

  /// Releases every F-key that was created from a media key.
  internal func releaseSyntheticFunctionKeys() {
    guard !syntheticFunctionKeyCounts.isEmpty else { return }
    for keyCode in syntheticFunctionKeyCounts.keys {
      postFunctionKey(keyCode: keyCode, isDown: false, flags: [])
    }
    syntheticFunctionKeyCounts.removeAll()
  }

  private func postFunctionKey(
    keyCode: UInt16,
    isDown: Bool,
    flags: CGEventFlags,
    isRepeat: Bool = false
  ) {
    guard
      let synthetic = CGEvent(
        keyboardEventSource: nil,
        virtualKey: CGKeyCode(keyCode),
        keyDown: isDown
      )
    else {
      return
    }
    // Fn is only the trigger for media-key translation. On the IME conversion
    // keys, keeping it makes macOS reinterpret the event as a media key and the
    // Japanese IME ignores it. Other F-keys keep Fn so system shortcuts survive.
    if Self.imeConversionKeyCodes.contains(Int64(keyCode)) {
      synthetic.flags = flags.subtracting(.maskSecondaryFn)
    } else {
      synthetic.flags = flags
    }
    if isRepeat {
      synthetic.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
    }
    // Session-level posting keeps the synthetic event out of this HID tap.
    synthetic.post(tap: .cgSessionEventTap)
  }
}
