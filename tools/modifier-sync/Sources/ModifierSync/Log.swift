import Foundation

internal enum Log {
  internal static func info(_ message: String) {
    write("modifier-sync: \(message)\n")
  }

  internal static func error(_ message: String) {
    write("modifier-sync: \(message)\n")
  }

  private static func write(_ message: String) {
    guard let data = message.data(using: .utf8) else { return }
    try? FileHandle.standardError.write(contentsOf: data)
  }
}
