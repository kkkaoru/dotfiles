import AppKit
import ModifierSyncCore

/// The menu bar item, its menu, and the permission hand-off to macOS.
@MainActor
internal final class StatusBarController: NSObject, NSMenuDelegate {
  private let statusItem: NSStatusItem
  internal let preferences: ModifierPreferencesStore
  internal let controller: SyncController
  private var isRequestingPermissions = false

  internal init(preferences: ModifierPreferencesStore) {
    self.preferences = preferences
    controller = SyncController(preferences: preferences)
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    super.init()

    statusItem.menu = NSMenu()
    statusItem.menu?.delegate = self
    updateButton()

    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(workspaceDidActivate),
      name: NSWorkspace.didActivateApplicationNotification,
      object: nil
    )
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(sessionDidBecomeActive),
      name: NSWorkspace.sessionDidBecomeActiveNotification,
      object: nil
    )
    NSWorkspace.shared.notificationCenter.addObserver(
      self,
      selector: #selector(workspaceDidWake),
      name: NSWorkspace.didWakeNotification,
      object: nil
    )

    requestPermissions()
  }

  deinit {
    NSWorkspace.shared.notificationCenter.removeObserver(self)
  }

  internal func stop() {
    controller.stop()
  }

  internal func menuWillOpen(_ menu: NSMenu) {
    populate(menu)
    guard !controller.isRunning, SystemPermissions.current().isReady else { return }
    // Starting the HID manager and event tap can block briefly; do it after
    // the menu is visible instead of delaying the menu itself.
    DispatchQueue.main.async { [weak self] in
      guard let self, !controller.isRunning else { return }
      _ = controller.startIfPermitted()
      updateButton()
    }
  }

  @objc
  private func workspaceDidActivate() {
    guard !controller.isRunning, SystemPermissions.current().isReady else { return }
    // Starting the HID manager and event tap can block briefly; let the
    // activation finish first so switching apps never waits on it.
    DispatchQueue.main.async { [weak self] in
      guard let self, !controller.isRunning else { return }
      _ = controller.startIfPermitted()
      updateButton()
    }
  }

  @objc
  private func sessionDidBecomeActive() {
    guard !SystemPermissions.current().isReady else { return }
    requestPermissions()
  }

  @objc
  private func workspaceDidWake() {
    controller.resetAfterWake()
  }

  @objc
  internal func requestPermissions() {
    guard !isRequestingPermissions else { return }
    isRequestingPermissions = true
    // TCC can hold the caller until the user answers a consent dialog. Keep
    // that off the main thread so the menu bar stays responsive.
    DispatchQueue.global(qos: .userInitiated).async {
      SystemPermissions.request()
      DispatchQueue.main.async {
        self.isRequestingPermissions = false
        _ = self.controller.startIfPermitted()
        self.updateButton()
      }
    }
  }

  @objc
  internal func toggleEnabled() {
    preferences.setEnabled(!preferences.current.isEnabled)
    updateButton()
  }

  @objc
  internal func toggleFunctionKeys() {
    preferences.setSyncFunctionKeys(!preferences.current.syncFunctionKeys)
    updateButton()
  }

  @objc
  internal func toggleModifier(_ sender: NSMenuItem) {
    guard
      let rawValue = (sender.representedObject as? NSNumber)?.uint64Value,
      let modifier = Modifier(rawValue: rawValue)
    else { return }

    preferences.setLinked(modifier, !preferences.current.isLinked(modifier))
    updateButton()
  }

  @objc
  internal func restartSync() {
    // Stop and start off the menu action so the menu closes immediately.
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      controller.restart()
      updateButton()
    }
  }

  @objc
  internal func quit() {
    NSApp.terminate(nil)
  }

  private func updateButton() {
    let permissions = SystemPermissions.current()
    let symbol = permissions.isReady ? "keyboard" : "exclamationmark.triangle"
    let image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Modifier Sync")
    image?.isTemplate = true
    statusItem.button?.image = image
    statusItem.button?.appearsDisabled = !permissions.isReady || !preferences.current.isEnabled
    statusItem.button?.toolTip = statusTitle()
  }
}
