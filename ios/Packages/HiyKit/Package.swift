// swift-tools-version: 6.2
// HiyKit: the Swift engine behind the Hiy app, split into four modules.
//
//   HiyCore       money, addresses, network configuration (no dependencies)
//   HiyPasskey    CBOR/COSE/DER handling and the PasskeySigner implementations (CryptoKit, AuthenticationServices)
//   HiyStellar    auth digest, WebAuthn signature encoding, InvocationGuard, RelayClient, local address derivation
//   HiyOnboarding the first-launch state machine and its injected dependencies (no UI)
//   HiyOnboardingUI the SwiftUI screens, driven only by the machine's state
//
// Every target is Swift 6 language mode and treats warnings as errors, so "zero warnings in our
// modules" is enforced by the build, not by review. Run the tests with:  cd ios/Packages/HiyKit && swift test
import PackageDescription

let strict: [SwiftSetting] = [
    .swiftLanguageMode(.v6),
    .treatAllWarnings(as: .error),
]

let package = Package(
    name: "HiyKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "HiyCore", targets: ["HiyCore"]),
        .library(name: "HiyPasskey", targets: ["HiyPasskey"]),
        .library(name: "HiyStellar", targets: ["HiyStellar"]),
        .library(name: "HiyOnboarding", targets: ["HiyOnboarding"]),
        .library(name: "HiyOnboardingUI", targets: ["HiyOnboardingUI"]),
    ],
    dependencies: [
        // XDR types (credentials v2, the v2 host preimage, ScVal) and the XDR encoder. Pinned exactly:
        // docs/spikes/D-soneso-v2.md checked this version against the golden vectors.
        .package(url: "https://github.com/Soneso/stellar-ios-mac-sdk", exact: "3.18.0"),
    ],
    targets: [
        .target(
            name: "HiyCore",
            resources: [.copy("Resources/testnet.json")],
            swiftSettings: strict
        ),
        .target(name: "HiyPasskey", dependencies: ["HiyCore"], swiftSettings: strict),
        .target(
            name: "HiyStellar",
            dependencies: [
                "HiyCore", "HiyPasskey",
                .product(name: "stellarsdk", package: "stellar-ios-mac-sdk"),
            ],
            swiftSettings: strict
        ),
        .target(name: "HiyOnboarding", dependencies: ["HiyCore", "HiyPasskey", "HiyStellar"], swiftSettings: strict),
        .target(name: "HiyOnboardingUI", dependencies: ["HiyOnboarding", "HiyCore"], swiftSettings: strict),
        // Test-only helper that finds the repo's golden vectors and deployments file.
        .target(name: "HiyTestSupport", path: "Tests/HiyTestSupport", swiftSettings: strict),
        .testTarget(name: "HiyCoreTests", dependencies: ["HiyCore", "HiyTestSupport"], swiftSettings: strict),
        .testTarget(name: "HiyPasskeyTests", dependencies: ["HiyPasskey", "HiyCore", "HiyTestSupport"], swiftSettings: strict),
        .testTarget(
            name: "HiyOnboardingTests",
            dependencies: ["HiyOnboarding", "HiyStellar", "HiyPasskey", "HiyCore", "HiyTestSupport"],
            swiftSettings: strict
        ),
        .testTarget(name: "HiyOnboardingUITests", dependencies: ["HiyOnboardingUI", "HiyOnboarding", "HiyCore"], swiftSettings: strict),
        .testTarget(
            name: "HiyStellarTests",
            dependencies: [
                "HiyStellar", "HiyPasskey", "HiyCore", "HiyTestSupport",
                .product(name: "stellarsdk", package: "stellar-ios-mac-sdk"),
            ],
            swiftSettings: strict
        ),
    ]
)
