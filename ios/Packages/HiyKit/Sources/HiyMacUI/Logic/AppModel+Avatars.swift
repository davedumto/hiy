import AppKit
import Foundation
import HiyCore
import HiyStellar

/// Profile pictures (D-120). Sharing is the person's choice and off by default: turning it on sends the Mac account picture, shrunk,
/// to the relay, where only the people this wallet has dealt with can fetch it; turning it off deletes it there.
extension AppModel {
    func avatarsRepository() -> any AvatarsRepository {
        if avatarsService == nil, let descriptor { avatarsService = services.makeAvatars(descriptor) }
        return avatarsService ?? NoAvatars()
    }

    /// Whether this wallet shares its picture.
    public var sharingPicture: Bool {
        _ = pictureRevision
        guard let address else { return false }
        return services.preferences.bool(PrefKey.sharePicture(for: address.string))
    }

    /// There is a picture to share: the Mac has an account picture and it fits.
    public var canSharePicture: Bool { accountPicture.flatMap { AvatarEncoder.jpeg(from: $0) } != nil }

    /// The picture to draw for a person, or nil for their letter. My own is the Mac account picture.
    public func picture(for address: StellarAddress?) -> NSImage? {
        guard let address else { return nil }
        if address == self.address { return accountPicture }
        return pictures[address.string]
    }

    // MARK: Switching

    /// Turns sharing on or off. On: the picture is sent (one Touch ID if the day's session is not open). It stays off if that fails.
    public func setSharingPicture(_ on: Bool) {
        guard let address, avatarsTask == nil else { return }
        let key = PrefKey.sharePicture(for: address.string)
        pictureProblem = nil
        let repository = avatarsRepository()
        if on {
            guard let image = accountPicture, let jpeg = AvatarEncoder.jpeg(from: image) else {
                pictureProblem = Copy.text("settings.picture.none")
                return
            }
            avatarsTask = Task { [weak self] in
                do {
                    try await repository.share(jpeg)
                    self?.services.preferences.set(true, for: key)
                } catch is CancellationError {
                    // The person closed the Touch ID prompt: nothing to say.
                } catch {
                    self?.pictureProblem = Copy.text("settings.picture.failed")
                }
                self?.pictureRevision += 1
                self?.avatarsTask = nil
            }
        } else {
            avatarsTask = Task { [weak self] in
                do {
                    try await repository.stopSharing()
                    self?.services.preferences.set(false, for: key)
                } catch is CancellationError {
                } catch {
                    self?.pictureProblem = Copy.text("settings.picture.failed")
                }
                self?.pictureRevision += 1
                self?.avatarsTask = nil
            }
        }
    }

    public func waitForPicture() async { await avatarsTask?.value }

    // MARK: Reading

    /// How long a picture, or "none", is trusted before it is looked at again.
    static let pictureTrust: TimeInterval = 10 * 60

    /// The people on screen: the faces and the members of the hiyves, other than this wallet.
    func peopleOnScreen() -> [StellarAddress] {
        var seen = Set<String>()
        var out: [StellarAddress] = []
        let own = address
        let candidates = faces.compactMap { face in face.address.flatMap { try? StellarAddress($0) } } + knownHiyves.flatMap(\.members)
        for a in candidates where a != own && seen.insert(a.string).inserted { out.append(a) }
        return out
    }

    /// Looks for the picture of each person on screen that has not been looked at for ten minutes. A failed look keeps what is shown.
    public func refreshPictures() {
        guard address != nil, avatarsTask == nil else { return }
        let now = services.now()
        let due = peopleOnScreen().filter { now.timeIntervalSince(picturesLooked[$0.string] ?? .distantPast) >= Self.pictureTrust }
        guard !due.isEmpty else { return }
        for a in due { picturesLooked[a.string] = now }
        let repository = avatarsRepository()
        avatarsTask = Task { [weak self] in
            for person in due {
                guard let self else { return }
                do {
                    if let data = try await repository.picture(of: person), let image = NSImage(data: data) {
                        self.pictures[person.string] = image
                    } else {
                        self.pictures[person.string] = nil
                    }
                } catch {
                    self.picturesLooked[person.string] = nil // try again on the next read
                    if error is CancellationError { break }
                }
            }
            self?.avatarsTask = nil
        }
    }
}
