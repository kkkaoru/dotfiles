import Darwin
import Foundation

/// Keeps one menu bar instance alive even if launchd and LaunchServices both start it.
@MainActor
internal enum SingleInstance {
  private static var descriptor: Int32 = -1

  internal static func acquire(blocking: Bool) -> Bool {
    let directory = FileManager.default.homeDirectoryForCurrentUser
      .appending(path: "Library/Application Support/Modifier Sync", directoryHint: .isDirectory)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

    let path = directory.appending(path: "instance.lock").path(percentEncoded: false)
    let descriptor = open(path, O_CREAT | O_RDWR, 0o600)
    guard descriptor >= 0 else { return true }

    // The launchd copy waits here instead of exiting, so it can take over if a
    // copy started by LaunchServices quits or crashes.
    let operation = blocking ? LOCK_EX : (LOCK_EX | LOCK_NB)
    guard flock(descriptor, operation) == 0 else {
      close(descriptor)
      return false
    }

    Self.descriptor = descriptor
    return true
  }
}
