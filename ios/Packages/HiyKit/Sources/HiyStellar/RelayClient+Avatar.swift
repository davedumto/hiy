import Foundation
import HiyCore

// The client side of profile pictures (D-120): docs/relay-v1.md, "Profile pictures". A JPEG of at most 64 KB and 512 by 512 pixels
// that a person chose to share; only wallets they have dealt with can fetch it.

public enum AvatarLimits {
    public static let maximumBytes = 64 * 1024
    public static let maximumSide = 512
}

public enum AvatarError: Error, Equatable, Sendable {
    case empty
    case tooLarge
}

extension RelayClient {
    /// `PUT /v1/avatar`: shares this wallet's picture, replacing the last. Refuses locally what the relay would refuse for size.
    public func uploadAvatar(token: String, jpeg: Data) async throws {
        guard !jpeg.isEmpty else { throw AvatarError.empty }
        guard jpeg.count <= AvatarLimits.maximumBytes else { throw AvatarError.tooLarge }
        var request = self.request(method: "PUT", path: "/v1/avatar", body: jpeg)
        request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        _ = try await sendRaw(request)
    }

    /// `DELETE /v1/avatar`: stops sharing and deletes the picture from the relay.
    public func deleteAvatar(token: String) async throws {
        var request = self.request(method: "DELETE", path: "/v1/avatar", body: nil)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        _ = try await sendRaw(request)
    }

    /// `GET /v1/avatar/:address`: the picture of a wallet this one has dealt with. `nil` when there is none to see (the relay answers
    /// the same for "has none" and "not yours to see").
    public func downloadAvatar(token: String, address: StellarAddress) async throws -> Data? {
        var request = self.request(method: "GET", path: "/v1/avatar/\(address.string)", body: nil)
        request.setValue("image/jpeg", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let data = try await sendRaw(request)
            guard !data.isEmpty, data.count <= AvatarLimits.maximumBytes else { return nil }
            return data
        } catch RelayError.server(404, _, _, _) {
            return nil
        }
    }
}
