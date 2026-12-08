import Carbon.HIToolbox
import IOKit.hidsystem

/// A media key event sent by an Apple keyboard's F-row.
public struct MediaKeyEvent: Sendable, Equatable {
  /// The part of the key press that the event reports.
  public enum Phase: Sendable, Equatable {
    case keyDown
    case repeatKey
    case keyUp
  }

  /// The `NX_KEYTYPE_*` value carried in the event.
  public let keyType: UInt32
  /// The press, repeat, or release phase.
  public let phase: Phase

  /// Creates a media key event.
  public init(keyType: UInt32, phase: Phase) {
    self.keyType = keyType
    self.phase = phase
  }
}

/// Decodes the `data1` field of a system-defined auxiliary control event.
public enum MediaKeyDecoder {
  /// `NX_SUBTYPE_AUX_CONTROL_BUTTONS`.
  public static let auxiliaryControlSubtype: Int16 = 8

  private static let keyTypeMask: Int64 = 0xFFFF_0000
  private static let keyTypeShift: Int64 = 16
  private static let stateMask: Int64 = 0x0000_FF00
  private static let stateShift: Int64 = 8
  private static let stateDown: Int64 = 0xA
  private static let stateRepeat: Int64 = 0xC
  private static let stateUp: Int64 = 0xB

  /// Returns the media key and phase, or `nil` for another system-defined event.
  public static func decode(data1: Int64, subtype: Int16) -> MediaKeyEvent? {
    guard subtype == auxiliaryControlSubtype else { return nil }

    let keyType = UInt32((data1 & keyTypeMask) >> keyTypeShift)
    let state = (data1 & stateMask) >> stateShift
    let phase: MediaKeyEvent.Phase
    switch state {
    case stateDown:
      phase = .keyDown

    case stateRepeat:
      phase = .repeatKey

    case stateUp:
      phase = .keyUp

    default:
      return nil
    }

    return MediaKeyEvent(keyType: keyType, phase: phase)
  }
}

/// Maps the media key on an Apple keyboard's F-row to the F-key printed on it.
public enum MediaKeyMap {
  /// Mission Control has no public `NX_KEYTYPE_*` constant.
  private static let missionControlKeyType: UInt32 = 160
  /// Launchpad has no public `NX_KEYTYPE_*` constant.
  private static let launchpadKeyType: UInt32 = 131

  private static let functionKeys: [UInt32: UInt16] = [
    UInt32(NX_KEYTYPE_BRIGHTNESS_DOWN): UInt16(kVK_F1),
    UInt32(NX_KEYTYPE_BRIGHTNESS_UP): UInt16(kVK_F2),
    missionControlKeyType: UInt16(kVK_F3),
    UInt32(NX_KEYTYPE_LAUNCH_PANEL): UInt16(kVK_F3),
    launchpadKeyType: UInt16(kVK_F4),
    UInt32(NX_KEYTYPE_ILLUMINATION_DOWN): UInt16(kVK_F5),
    UInt32(NX_KEYTYPE_ILLUMINATION_UP): UInt16(kVK_F6),
    UInt32(NX_KEYTYPE_PREVIOUS): UInt16(kVK_F7),
    UInt32(NX_KEYTYPE_PLAY): UInt16(kVK_F8),
    UInt32(NX_KEYTYPE_NEXT): UInt16(kVK_F9),
    UInt32(NX_KEYTYPE_MUTE): UInt16(kVK_F10),
    UInt32(NX_KEYTYPE_SOUND_DOWN): UInt16(kVK_F11),
    UInt32(NX_KEYTYPE_SOUND_UP): UInt16(kVK_F12),
  ]

  /// Returns the virtual key code of the matching F-key, or `nil` for other media keys.
  public static func functionKeyCode(forMediaKey keyType: UInt32) -> UInt16? {
    functionKeys[keyType]
  }
}
