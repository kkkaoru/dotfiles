/// A modifier key that must be shared by every attached keyboard.
public enum Modifier: UInt64, CaseIterable, Sendable {
  case shift = 1
  case control = 2
  case option = 4
  case command = 8
  case function = 16
}
