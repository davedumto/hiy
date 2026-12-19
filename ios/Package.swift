// swift-tools-version: 6.0
// Host-testable slice of the iOS app: the pure passkey logic in HiyApp/Passkey.
// The same files are compiled into the app by the Xcode project's synchronized group.
// Run the tests with:  cd ios && swift test
import PackageDescription

let package = Package(
    name: "HiyPasskey",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "HiyPasskey", targets: ["HiyPasskey"]),
    ],
    targets: [
        .target(name: "HiyPasskey", path: "HiyApp/Passkey"),
        .testTarget(
            name: "HiyPasskeyTests",
            dependencies: ["HiyPasskey"],
            path: "Tests/HiyPasskeyTests"
        ),
    ]
)
