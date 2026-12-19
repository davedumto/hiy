// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "soneso-check",
    platforms: [.macOS(.v14), .iOS(.v17)],
    dependencies: [
        .package(url: "https://github.com/Soneso/stellar-ios-mac-sdk", exact: "3.18.0")
    ],
    targets: [
        .executableTarget(
            name: "check",
            dependencies: [.product(name: "stellarsdk", package: "stellar-ios-mac-sdk")],
            swiftSettings: [.swiftLanguageMode(.v6)]
        )
    ]
)
