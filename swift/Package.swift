// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "screenshot-namer",
  platforms: [.macOS("26.0")],
  targets: [
    .executableTarget(
      name: "screenshot-namer",
      swiftSettings: [.swiftLanguageMode(.v5)]
    )
  ]
)
