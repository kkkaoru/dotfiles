import CoreGraphics
import Foundation
import IOKit.hid

internal enum PermissionState: String, Sendable {
  case granted
  case denied
  case unknown
}

internal struct PermissionStatus: Sendable {
  internal let inputMonitoring: PermissionState
  internal let accessibility: PermissionState

  internal var isReady: Bool {
    inputMonitoring == .granted && accessibility == .granted
  }

  /// The permissions that still need a grant, for the menu bar title.
  internal var missingDescription: String {
    var missing: [String] = []
    if inputMonitoring != .granted {
      missing.append("Input Monitoring")
    }
    if accessibility != .granted {
      missing.append("Accessibility")
    }
    return missing.joined(separator: ", ")
  }
}

internal enum SystemPermissions {
  internal static func current() -> PermissionStatus {
    PermissionStatus(
      inputMonitoring: inputMonitoringState(),
      accessibility: accessibilityState()
    )
  }

  internal static func request() {
    _ = IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
    _ = CGRequestListenEventAccess()
    _ = CGRequestPostEventAccess()
  }

  private static func inputMonitoringState() -> PermissionState {
    switch IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) {
    case kIOHIDAccessTypeGranted:
      .granted

    case kIOHIDAccessTypeDenied:
      .denied

    default:
      .unknown
    }
  }

  private static func accessibilityState() -> PermissionState {
    CGPreflightPostEventAccess() ? .granted : .denied
  }
}
