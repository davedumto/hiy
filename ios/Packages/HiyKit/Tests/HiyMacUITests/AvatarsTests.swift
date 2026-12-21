import AppKit
import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private func person(_ seed: String) -> StellarAddress {
    try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
}

private func square(_ side: Int, noisy: Bool = false) -> NSImage {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    var generator = SystemRandomNumberGenerator()
    for x in 0..<side {
        for y in 0..<side {
            let c = noisy ? NSColor(red: .random(in: 0...1, using: &generator), green: .random(in: 0...1, using: &generator), blue: .random(in: 0...1, using: &generator), alpha: 1)
                : NSColor(red: CGFloat(x) / CGFloat(side), green: CGFloat(y) / CGFloat(side), blue: 0.4, alpha: 1)
            rep.setColor(c, atX: x, y: y)
        }
    }
    let image = NSImage(size: NSSize(width: side, height: side))
    image.addRepresentation(rep)
    return image
}

private func jpegSize(_ data: Data) -> (Int, Int)? {
    guard let rep = NSBitmapImageRep(data: data) else { return nil }
    return (rep.pixelsWide, rep.pixelsHigh)
}

private final class FakeAvatars: AvatarsRepository, @unchecked Sendable {
    private let lock = NSLock()
    private var _shared: [Data] = [], _stops = 0, _looked: [String] = []
    var pictures: [String: Data] = [:]
    var shareFails = false, readFails = false

    var shared: [Data] { lock.withLock { _shared } }
    var stops: Int { lock.withLock { _stops } }
    var looked: [String] { lock.withLock { _looked } }

    func share(_ jpeg: Data) async throws {
        if shareFails { throw URLError(.notConnectedToInternet) }
        lock.withLock { _shared.append(jpeg) }
    }
    func stopSharing() async throws {
        if shareFails { throw URLError(.notConnectedToInternet) }
        lock.withLock { _stops += 1 }
    }
    func picture(of address: StellarAddress) async throws -> Data? {
        lock.withLock { _looked.append(address.string) }
        if readFails { throw URLError(.timedOut) }
        return pictures[address.string]
    }
}

private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var t = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { t } }
    func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
}

@MainActor
final class AvatarsTests: XCTestCase {
    private let tobi = person("tobi"), ama = person("ama")
    private let preferences = MemoryPreferences()

    private func model(_ repository: FakeAvatars, clock: Clock = Clock(), picture: NSImage? = square(300), faces: [Face]? = nil) async throws -> AppModel {
        let me = person("me")
        let descriptor = try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: P256.Signing.PrivateKey().publicKey.x963Representation, cAddress: me,
            network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: me), profile: InMemoryProfileStore(name: "Kemi"),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let theFaces = faces ?? [Face(id: "tobi", name: "Tobi", tintKey: "Tobi", address: tobi.string), Face(id: "ama", name: "Ama", tintKey: "Ama", address: ama.string)]
        let m = AppModel(machine: machine, services: MacServices(
            balance: ZeroBalance(), makeSendService: { _ in NoSend() }, makeAvatars: { _ in repository }, preferences: preferences, faces: MemoryFaces(theFaces),
            now: { clock.now }, copyToPasteboard: { _ in }, openSystemSettings: {}, accountPicture: { picture }))
        m.skipTagStep()
        return m
    }

    // MARK: The encoder

    func testThePictureIsShrunkToAJpegWithinTheLimits() throws {
        let data = try XCTUnwrap(AvatarEncoder.jpeg(from: square(900)))
        XCTAssertLessThanOrEqual(data.count, AvatarLimits.maximumBytes)
        let size = try XCTUnwrap(jpegSize(data))
        XCTAssertEqual(size.0, 256)
        XCTAssertEqual(size.1, 256)
        XCTAssertEqual(Array(data.prefix(2)), [0xFF, 0xD8], "a JPEG starts with FFD8")
    }

    func testASmallPictureIsNeverEnlarged() throws {
        let size = try XCTUnwrap(jpegSize(try XCTUnwrap(AvatarEncoder.jpeg(from: square(64)))))
        XCTAssertEqual(size.0, 64)
        XCTAssertEqual(size.1, 64)
    }

    func testANoisyPictureStillFitsOrIsRefusedNeverOversize() {
        if let data = AvatarEncoder.jpeg(from: square(200, noisy: true)) { XCTAssertLessThanOrEqual(data.count, AvatarLimits.maximumBytes) }
    }

    func testAWidePictureIsCroppedToASquare() throws {
        let wide = NSImage(size: NSSize(width: 400, height: 200))
        wide.lockFocus()
        NSColor.red.setFill()
        NSRect(x: 0, y: 0, width: 400, height: 200).fill()
        wide.unlockFocus()
        let size = try XCTUnwrap(jpegSize(try XCTUnwrap(AvatarEncoder.jpeg(from: wide))))
        XCTAssertEqual(size.0, size.1)
    }

    func testAnEmptyImageGivesNothing() {
        XCTAssertNil(AvatarEncoder.jpeg(from: NSImage(size: NSSize(width: 10, height: 10))))
    }

    // MARK: Sharing

    func testSharingIsOffByDefault() async throws {
        let m = try await model(FakeAvatars())
        XCTAssertFalse(m.sharingPicture)
        XCTAssertTrue(m.canSharePicture)
    }

    func testTurningSharingOnSendsTheShrunkPictureAndRemembersTheChoice() async throws {
        let repository = FakeAvatars()
        let m = try await model(repository)
        m.setSharingPicture(true)
        await m.waitForPicture()
        XCTAssertEqual(repository.shared.count, 1)
        XCTAssertLessThanOrEqual(try XCTUnwrap(repository.shared.first).count, AvatarLimits.maximumBytes)
        XCTAssertTrue(m.sharingPicture)
        XCTAssertNil(m.pictureProblem)
    }

    func testTheChoiceSurvivesARestart() async throws {
        let repository = FakeAvatars()
        let first = try await model(repository)
        first.setSharingPicture(true)
        await first.waitForPicture()
        let second = try await model(repository)
        XCTAssertTrue(second.sharingPicture)
    }

    func testAFailedUploadLeavesSharingOffAndSaysSo() async throws {
        let repository = FakeAvatars()
        repository.shareFails = true
        let m = try await model(repository)
        m.setSharingPicture(true)
        await m.waitForPicture()
        XCTAssertFalse(m.sharingPicture)
        XCTAssertEqual(m.pictureProblem, Copy.text("settings.picture.failed"))
    }

    func testTurningSharingOffDeletesThePictureThere() async throws {
        let repository = FakeAvatars()
        let m = try await model(repository)
        m.setSharingPicture(true)
        await m.waitForPicture()
        m.setSharingPicture(false)
        await m.waitForPicture()
        XCTAssertEqual(repository.stops, 1)
        XCTAssertFalse(m.sharingPicture)
    }

    func testAFailedDeleteKeepsSharingOnSoTheChoiceMatchesTheRelay() async throws {
        let repository = FakeAvatars()
        let m = try await model(repository)
        m.setSharingPicture(true)
        await m.waitForPicture()
        repository.shareFails = true
        m.setSharingPicture(false)
        await m.waitForPicture()
        XCTAssertTrue(m.sharingPicture)
        XCTAssertNotNil(m.pictureProblem)
    }

    func testWithoutAnAccountPictureThereIsNothingToShare() async throws {
        let repository = FakeAvatars()
        let m = try await model(repository, picture: nil)
        XCTAssertFalse(m.canSharePicture)
        m.setSharingPicture(true)
        await m.waitForPicture()
        XCTAssertTrue(repository.shared.isEmpty)
        XCTAssertFalse(m.sharingPicture)
        XCTAssertEqual(m.pictureProblem, Copy.text("settings.picture.none"))
    }

    // MARK: Seeing others

    func testThePicturesOfThePeopleOnScreenAreRead() async throws {
        let repository = FakeAvatars()
        repository.pictures[tobi.string] = try XCTUnwrap(AvatarEncoder.jpeg(from: square(64)))
        let m = try await model(repository)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertNotNil(m.picture(for: tobi))
        XCTAssertNil(m.picture(for: ama), "someone who shares nothing keeps their letter")
        XCTAssertEqual(Set(repository.looked), [tobi.string, ama.string])
    }

    func testNobodyIsLookedUpAgainWithinTenMinutes() async throws {
        let repository = FakeAvatars()
        let clock = Clock()
        let m = try await model(repository, clock: clock)
        m.refreshPictures()
        await m.waitForPicture()
        let first = repository.looked.count
        clock.advance(9 * 60)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertEqual(repository.looked.count, first)
        clock.advance(2 * 60)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertEqual(repository.looked.count, first * 2)
    }

    func testAPictureThatWasTakenDownIsDropped() async throws {
        let repository = FakeAvatars()
        repository.pictures[tobi.string] = try XCTUnwrap(AvatarEncoder.jpeg(from: square(64)))
        let clock = Clock()
        let m = try await model(repository, clock: clock)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertNotNil(m.picture(for: tobi))
        repository.pictures[tobi.string] = nil
        clock.advance(11 * 60)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertNil(m.picture(for: tobi))
    }

    func testAFailedReadKeepsThePictureAndTriesAgainNextTime() async throws {
        let repository = FakeAvatars()
        repository.pictures[tobi.string] = try XCTUnwrap(AvatarEncoder.jpeg(from: square(64)))
        let clock = Clock()
        let m = try await model(repository, clock: clock)
        m.refreshPictures()
        await m.waitForPicture()
        repository.readFails = true
        clock.advance(11 * 60)
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertNotNil(m.picture(for: tobi), "a failed look keeps what is shown")
        let failed = repository.looked.count
        m.refreshPictures() // no waiting ten minutes after a failure
        await m.waitForPicture()
        XCTAssertGreaterThan(repository.looked.count, failed)
    }

    func testMyOwnFaceIsTheMacAccountPictureAndIsNeverFetched() async throws {
        let repository = FakeAvatars()
        let m = try await model(repository)
        XCTAssertNotNil(m.picture(for: m.address))
        m.refreshPictures()
        await m.waitForPicture()
        XCTAssertFalse(repository.looked.contains(try XCTUnwrap(m.address).string))
    }

    func testAFaceWithoutAnAddressHasNoPicture() async throws {
        let m = try await model(FakeAvatars())
        XCTAssertNil(m.picture(for: nil))
    }
}
