// swift-tools-version: 6.2

import PackageDescription

internal let package = Package(
  name: "ModifierSync",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "modifier-sync", targets: ["ModifierSync"])
  ],
  targets: [
    .target(name: "ModifierSyncCore"),
    .executableTarget(
      name: "ModifierSync",
      dependencies: ["ModifierSyncCore"]
    ),
    .testTarget(
      name: "ModifierSyncCoreTests",
      dependencies: ["ModifierSyncCore"]
    ),
  ]
)
