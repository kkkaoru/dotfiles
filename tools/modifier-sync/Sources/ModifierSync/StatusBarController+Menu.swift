import AppKit
import ModifierSyncCore

extension StatusBarController {
  private static let inputMonitoringURL =
    "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent"
  private static let accessibilityURL =
    "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"

  internal func populate(_ menu: NSMenu) {
    menu.removeAllItems()

    let status = NSMenuItem(title: statusTitle(), action: nil, keyEquivalent: "")
    status.isEnabled = false
    menu.addItem(status)
    menu.addItem(.separator())

    let enabled = item("Sync enabled", action: #selector(toggleEnabled))
    enabled.state = preferences.current.isEnabled ? .on : .off
    menu.addItem(enabled)

    let functionKeys = item("Sync F1–F12", action: #selector(toggleFunctionKeys))
    functionKeys.state = preferences.current.syncFunctionKeys ? .on : .off
    menu.addItem(functionKeys)

    let linked = NSMenuItem(title: "Linked modifiers", action: nil, keyEquivalent: "")
    linked.submenu = modifierMenu()
    menu.addItem(linked)

    menu.addItem(.separator())

    if SystemPermissions.current().isReady {
      menu.addItem(item("Restart Sync", action: #selector(restartSync)))
      if let error = controller.lastError {
        let errorItem = NSMenuItem(title: "Error: \(error)", action: nil, keyEquivalent: "")
        errorItem.isEnabled = false
        menu.addItem(errorItem)
      }
    } else {
      menu.addItem(item("Request Permissions…", action: #selector(requestPermissions)))
      menu.addItem(item("Open Input Monitoring…", action: #selector(openInputMonitoring)))
      menu.addItem(item("Open Accessibility…", action: #selector(openAccessibility)))
    }

    menu.addItem(.separator())
    menu.addItem(item("Quit Modifier Sync", action: #selector(quit), keyEquivalent: "q"))
  }

  internal func statusTitle() -> String {
    let permissions = SystemPermissions.current()
    guard permissions.isReady else {
      return "Permissions needed: \(permissions.missingDescription)"
    }
    guard preferences.current.isEnabled else {
      return "Off — \(controller.keyboardCount) keyboards"
    }
    guard controller.isRunning else { return "Starting…" }
    return "On — \(controller.keyboardCount) keyboards"
  }

  @objc
  private func openInputMonitoring() {
    openSettings(Self.inputMonitoringURL)
  }

  @objc
  private func openAccessibility() {
    openSettings(Self.accessibilityURL)
  }

  private func modifierMenu() -> NSMenu {
    let menu = NSMenu()
    for modifier in Modifier.allCases {
      let entry = item(Self.title(for: modifier), action: #selector(toggleModifier(_:)))
      entry.representedObject = NSNumber(value: modifier.rawValue)
      entry.state = preferences.current.isLinked(modifier) ? .on : .off
      menu.addItem(entry)
    }
    return menu
  }

  private func item(
    _ title: String,
    action: Selector,
    keyEquivalent: String = ""
  ) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: keyEquivalent)
    item.target = self
    return item
  }

  private func openSettings(_ url: String) {
    guard let url = URL(string: url) else { return }
    NSWorkspace.shared.open(url)
  }

  private static func title(for modifier: Modifier) -> String {
    switch modifier {
    case .shift:
      "Shift"

    case .control:
      "Control"

    case .option:
      "Option"

    case .command:
      "Command"

    case .function:
      "Fn"
    }
  }
}
