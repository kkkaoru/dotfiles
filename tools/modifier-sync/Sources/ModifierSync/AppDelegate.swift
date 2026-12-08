import AppKit

@MainActor
internal final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusBar: StatusBarController?

  internal func applicationDidFinishLaunching(_: Notification) {
    NSApp.setActivationPolicy(.accessory)
    statusBar = StatusBarController(preferences: ModifierPreferencesStore(defaults: .standard))
  }

  internal func applicationWillTerminate(_: Notification) {
    statusBar?.stop()
  }
}
