import Foundation
import HiyCore

// The client side of voice notes (D-079): docs/relay-v1.md, "Voice notes". An m4a of at most 1 MB and 60 seconds, for one other wallet.

/// A voice note the relay stored.
public struct VoiceUpload: Sendable, Equatable, Decodable {
    public let id: String
    public let durationMs: Int
    public let size: Int
    public init(id: String, durationMs: Int, size: Int) {
        self.id = id
        self.durationMs = durationMs
        self.size = size
    }
}

public enum VoiceLimits {
    public static let maximumBytes = 1_048_576
    public static let maximumSeconds = 60
}

public enum VoiceError: Error, Equatable, Sendable {
    case empty
    case tooLarge
}

extension RelayClient {
    /// A voice note id is 16 random bytes in lower-case hex.
    static func isVoiceID(_ text: String) -> Bool { isAskID(text) }

    /// `POST /v1/voice?to=`: sends the recording for `recipient`. Refuses locally what the relay would refuse for size.
    public func uploadVoice(token: String, to recipient: StellarAddress, m4a: Data) async throws -> VoiceUpload {
        guard !m4a.isEmpty else { throw VoiceError.empty }
        guard m4a.count <= VoiceLimits.maximumBytes else { throw VoiceError.tooLarge }
        var request = self.request(method: "POST", path: "/v1/voice", body: m4a, query: [URLQueryItem(name: "to", value: recipient.string)])
        request.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let upload: VoiceUpload = try await send(request)
        guard Self.isVoiceID(upload.id) else { throw RelayError.invalidResponse("not a voice note id") }
        return upload
    }

    /// `GET /v1/voice/:id`: the recording, for the wallet that sent it or the wallet it is for.
    public func downloadVoice(token: String, id: String) async throws -> Data {
        guard Self.isVoiceID(id) else { throw RelayError.invalidResponse("not a voice note id") }
        var request = self.request(method: "GET", path: "/v1/voice/\(id)", body: nil)
        request.setValue("audio/mp4", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let data = try await sendRaw(request)
        guard !data.isEmpty, data.count <= VoiceLimits.maximumBytes else { throw RelayError.invalidResponse("a voice note of \(data.count) bytes") }
        return data
    }
}
