import AppKit
import CoreFoundation
import Dispatch
import Foundation

@MainActor
internal enum ModifierSyncMain {
  private static let permissionDialogSeconds: TimeInterval = 20
  private static let permissionPollSeconds: TimeInterval = 0.25

  // Command dispatch is one switch; the rule's limit of five cases is too tight.
  // swiftlint:disable:next cyclomatic_complexity
  internal static func main() {
    // LaunchServices adds a -psn_… argument when the bundle is opened from
    // Finder; it is not a subcommand.
    let arguments = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn_") }
    switch arguments.first {
    case nil, "app":
      runApp()

    case "run":
      runDaemon(verbose: arguments.contains("--verbose"))

    case "status":
      printStatus()

    case "request-permissions":
      requestPermissions()

    case "-h", "--help", "help":
      printUsage()

    default:
      Log.error("unknown command: \(arguments[0])")
      printUsage()
      exit(EXIT_FAILURE)
    }
  }

  private static func runApp() {
    guard SingleInstance.acquire(blocking: true) else { return }
    ProcessInfo.processInfo.disableAutomaticTermination("modifier-sync runs in the menu bar")
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    withExtendedLifetime(delegate) {
      app.run()
    }
  }

  private static func runDaemon(verbose: Bool) {
    guard SingleInstance.acquire(blocking: false) else {
      Log.error("another modifier-sync instance is running")
      exit(EXIT_FAILURE)
    }
    let permissions = SystemPermissions.current()
    guard permissions.isReady else {
      Log.error("permissions missing: \(describe(permissions))")
      Log.error("run `modifier-sync request-permissions` and grant both permissions")
      exit(EXIT_FAILURE)
    }

    let preferences = ModifierPreferencesStore(defaults: .standard)
    let store = ModifierStateStore()
    let hidMonitor = HIDMonitor(store: store, verbose: verbose)
    let eventTap = EventTap(store: store, preferences: preferences, verbose: verbose)

    do {
      try hidMonitor.start()
      try eventTap.start()
    } catch {
      Log.error("startup failed: \(error)")
      exit(EXIT_FAILURE)
    }

    let signalSources = installSignalHandlers()
    CFRunLoopRun()
    withExtendedLifetime(signalSources) {
      hidMonitor.stop()
      eventTap.stop()
    }
  }

  private static func printStatus() {
    let permissions = SystemPermissions.current()
    let count = HIDDeviceInventory.keyboardCount()
    print("input-monitoring=\(permissions.inputMonitoring.rawValue)")
    print("accessibility=\(permissions.accessibility.rawValue)")
    print("keyboards=\(count)")
    exit(permissions.isReady ? EXIT_SUCCESS : EXIT_FAILURE)
  }

  private static func requestPermissions() {
    SystemPermissions.request()
    // Keep the process alive while macOS shows the consent dialogs, but stop
    // as soon as both grants are in place instead of sleeping for a fixed time.
    let deadline = Date().addingTimeInterval(permissionDialogSeconds)
    while Date() < deadline, !SystemPermissions.current().isReady {
      Thread.sleep(forTimeInterval: permissionPollSeconds)
    }
    let permissions = SystemPermissions.current()
    print("input-monitoring=\(permissions.inputMonitoring.rawValue)")
    print("accessibility=\(permissions.accessibility.rawValue)")
    print("Grant both in System Settings > Privacy & Security, then restart the agent.")
    exit(permissions.isReady ? EXIT_SUCCESS : EXIT_FAILURE)
  }

  private static func describe(_ permissions: PermissionStatus) -> String {
    "input-monitoring=\(permissions.inputMonitoring.rawValue) "
      + "accessibility=\(permissions.accessibility.rawValue)"
  }

  private static func installSignalHandlers() -> [DispatchSourceSignal] {
    [SIGINT, SIGTERM].map { signalNumber in
      signal(signalNumber, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
      source.setEventHandler {
        CFRunLoopStop(CFRunLoopGetMain())
      }
      source.resume()
      return source
    }
  }

  private static func printUsage() {
    print(
      """
      Usage: modifier-sync <command>

      Commands:
        app                  Run the menu bar app (default).
        run                  Run the headless daemon.
        status               Show permissions and connected keyboard count.
        request-permissions  Ask macOS for Input Monitoring and Accessibility.
        help                 Show this message.
      """
    )
  }
}

ModifierSyncMain.main()
