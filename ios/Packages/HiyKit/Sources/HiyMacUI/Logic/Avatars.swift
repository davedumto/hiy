import AppKit
import Foundation
import HiyCore
import HiyStellar

/// Profile pictures (D-120): the picture a person chose to share, which the people they have dealt with see on their face.
public protocol AvatarsRepository: Sendable {
    /// Shares this wallet's picture (a JPEG within the limits). A person action, so it may ask for Touch ID.
    func share(_ jpeg: Data) async throws
    /// Stops sharing: the relay deletes the picture.
    func stopSharing() async throws
    /// The picture of someone this wallet has dealt with, or nil. A background read: it never starts a prompt by itself after a cancel.
    func picture(of address: StellarAddress) async throws -> Data?
}

public struct NoAvatars: AvatarsRepository {
    public init() {}
    public func share(_ jpeg: Data) async throws {}
    public func stopSharing() async throws {}
    public func picture(of address: StellarAddress) async throws -> Data? { nil }
}

public struct RelayAvatars: AvatarsRepository {
    private let relay: RelayClient
    private let auth: SessionAuthorizer

    public init(relay: RelayClient, sessions: SessionKeeper) {
        self.relay = relay
        self.auth = SessionAuthorizer(sessions: sessions)
    }

    public func share(_ jpeg: Data) async throws {
        try await auth.run(userInitiated: true) { [relay] token in try await relay.uploadAvatar(token: token, jpeg: jpeg) }
    }

    public func stopSharing() async throws {
        try await auth.run(userInitiated: true) { [relay] token in try await relay.deleteAvatar(token: token) }
    }

    public func picture(of address: StellarAddress) async throws -> Data? {
        try await auth.run(userInitiated: false) { [relay] token in try await relay.downloadAvatar(token: token, address: address) }
    }
}

/// Makes the JPEG that is shared: the picture shrunk to fit 256 by 256 (never enlarged), small enough for the relay.
public enum AvatarEncoder {
    public static let side: CGFloat = 256

    /// `nil` when the image cannot be drawn or will not fit in 64 KB at any quality worth sharing.
    public static func jpeg(from image: NSImage) -> Data? {
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let width = CGFloat(source.width), height = CGFloat(source.height)
        guard width > 0, height > 0 else { return nil }
        // A square from the middle, then down to `side` (a Mac account picture is square already).
        let edge = min(width, height)
        let crop = CGRect(x: (width - edge) / 2, y: (height - edge) / 2, width: edge, height: edge)
        guard let square = source.cropping(to: crop) else { return nil }
        let target = Int(min(edge, side))
        guard let context = CGContext(
            data: nil, width: target, height: target, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        context.interpolationQuality = .high
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: target, height: target))
        context.draw(square, in: CGRect(x: 0, y: 0, width: target, height: target))
        guard let drawn = context.makeImage() else { return nil }
        let bitmap = NSBitmapImageRep(cgImage: drawn)
        for quality in [0.85, 0.7, 0.55, 0.4] as [CGFloat] {
            if let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]), data.count <= AvatarLimits.maximumBytes { return data }
        }
        return nil
    }
}
