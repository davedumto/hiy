import HiyTestSupport
import XCTest
@testable import HiyCore

final class CopyTests: XCTestCase {
    // MARK: Filling placeholders

    func testAPlainLineComesBackAsWritten() {
        XCTAssertEqual(Copy.text("common.done"), "Done")
    }

    func testPlaceholdersAreFilledInOrder() {
        XCTAssertEqual(Copy.text("hiy.card.waitingTitle", ["name": "Tobi", "amount": "$12.00"]), "$12.00 is waiting for Tobi")
    }

    func testTheSameValuesServeAnyLine() {
        let values = ["name": "Ama", "amount": "$5.00"]
        XCTAssertEqual(Copy.text("hiy.card.receivedTitle", values), "Ama hiy'd you")
        XCTAssertEqual(Copy.text("claim.card.refunded", values), "$5.00 came back to you. Ama didn't join in time.")
    }

    func testAValueNobodyUsesIsIgnored() {
        XCTAssertEqual(Copy.text("common.done", ["name": "Tobi"]), "Done")
    }

    func testBiometricIsTouchIDOnTheMacUnlessTheCallerSaysOtherwise() {
        #if os(macOS)
        XCTAssertEqual(Copy.biometric, "Touch ID")
        XCTAssertEqual(Copy.text("onboarding.welcome.title"), "No sign-up. Just your Touch ID.")
        #endif
        XCTAssertEqual(Copy.text("onboarding.welcome.title", ["biometric": "Face ID"]), "No sign-up. Just your Face ID.")
    }

    func testAMissingKeyIsReportedAndNeverBlank() {
        XCTAssertThrowsError(try Copy.render("no.such.key", [:])) { XCTAssertEqual($0 as? Copy.Failure, .missingKey("no.such.key")) }
    }

    func testAMissingValueIsReportedWithTheKeyAndThePlaceholder() {
        XCTAssertThrowsError(try Copy.render("hiy.card.waitingTitle", ["name": "Tobi"])) {
            XCTAssertEqual($0 as? Copy.Failure, .missingValue(key: "hiy.card.waitingTitle", placeholder: "amount"))
        }
    }

    func testPlaceholdersAreListedInOrder() {
        XCTAssertEqual(Copy.placeholders(in: "web.join.subtitle"), ["title", "amount"])
        XCTAssertEqual(Copy.placeholders(in: "common.done"), [])
        XCTAssertEqual(Copy.placeholders(in: "no.such.key"), [])
    }

    func testAValueMayContainBracesWithoutBeingReadAgain() throws {
        XCTAssertEqual(try Copy.render("hiy.card.waitingTitle", ["name": "{amount}", "amount": "$1.00"]), "$1.00 is waiting for {amount}")
    }

    // MARK: The file itself

    private func canonical() throws -> [String: String] {
        let data = try Data(contentsOf: RepoFiles.repoFile("shared/copy/en.json"))
        return try JSONDecoder().decode([String: String].self, from: data)
    }

    /// The bundled file is a copy. If `shared/copy/en.json` changes, this fails until the copy is made again.
    func testTheBundledCopyIsByteForByteTheCanonicalFile() throws {
        let canonical = try Data(contentsOf: RepoFiles.repoFile("shared/copy/en.json"))
        let bundled = try Data(contentsOf: RepoFiles.packageRoot().appendingPathComponent("Sources/HiyCore/Resources/copy-en.json"))
        XCTAssertEqual(bundled, canonical, "copy shared/copy/en.json to HiyCore/Resources/copy-en.json again")
    }

    func testTheLoadedEntriesAreTheCanonicalFile() throws {
        XCTAssertEqual(Copy.allKeys, try canonical().keys.sorted())
    }

    /// D-052: `feature.screen.element`, except the keys no single screen owns (`common.*`, `error.*`), which are `group.element`.
    func testEveryKeyIsFeatureScreenElementOrShared() throws {
        for key in try canonical().keys {
            let parts = key.split(separator: ".")
            let shared = ["common", "error"].contains(String(parts[0]))
            XCTAssertGreaterThanOrEqual(parts.count, shared ? 2 : 3, "\(key) is not feature.screen.element")
            XCTAssertEqual(key, key.trimmingCharacters(in: .whitespaces))
        }
    }

    func testEveryPlaceholderIsOneTheCodeKnows() throws {
        let known: Set<String> = [
            "name", "amount", "title", "count", "tag", "suggestion", "organizer", "biometric", "limit", "n", "settled", "total",
            "countdown", "reason", "duration", "verb", "time", "max", "paid", "version",
        ]
        for key in try canonical().keys {
            for placeholder in Copy.placeholders(in: key) { XCTAssertTrue(known.contains(placeholder), "\(key) uses {\(placeholder)}") }
        }
    }

    func testPendingKeysAreRealKeys() throws {
        let pending = try JSONDecoder().decode([String].self, from: Data(contentsOf: RepoFiles.repoFile("shared/copy/pending.json")))
        let keys = Set(try canonical().keys)
        XCTAssertEqual(pending.count, Set(pending).count, "a pending key is listed twice")
        for key in pending { XCTAssertTrue(keys.contains(key), "\(key) is pending but not in en.json") }
    }

    // MARK: The deck, word for word (D-048). Mac wording: {biometric} is Touch ID.

    func testTheMacDeckReadsExactlyAsWritten() {
        let who = ["name": "Tobi", "amount": "$20.00", "title": "Flat", "count": "2", "tag": "kemi", "suggestion": "kemi2", "organizer": "Kemi"]
        let deck: [(String, String)] = [
            ("onboarding.welcome.title", "No sign-up. Just your Touch ID."),
            ("onboarding.welcome.body", "Your Hiy is ready in one touch. No passwords, no seed phrase."),
            ("onboarding.welcome.cta", "Get Hiy"),
            ("onboarding.name.title", "What should friends call you?"),
            ("onboarding.name.cta", "Continue"),
            ("onboarding.name.skip", "Skip"),
            ("onboarding.tag.title", "Pick your Hiy tag"),
            ("onboarding.tag.body", "Friends can hiy you with just this."),
            ("onboarding.tag.cta", "Get @kemi"),
            ("onboarding.tag.taken", "@kemi is taken. Try @kemi2?"),
            ("onboarding.ready.title", "Welcome to the Hiylife, Tobi."),
            ("onboarding.ready.body", "Anyone can hiy you now. Share your tag to get started."),
            ("home.empty.title", "No hiys yet. Share @kemi and let the money say hi."),
            ("home.actions.hiy", "Hiy"),
            ("home.actions.hiyve", "Start a hiyve"),
            ("home.actions.share", "Share my tag"),
            ("hiy.send.search", "@tag, name or phone"),
            ("hiy.send.amount.title", "Hiy Tobi"),
            ("amount.sheet.reason", "What's it for?"),
            ("hiy.send.voice", "Hold to add a voice note"),
            ("hiy.card.waitingTitle", "$20.00 is waiting for Tobi"),
            ("hiy.send.confirm.newFace", "New to you. Check this is the right Tobi."),
            ("amount.sheet.confirmHiy", "Hiy with Touch ID"),
            ("hiy.send.success.title", "You hiy'd Tobi $20.00"),
            ("hiy.send.success.voice", "Your voice note is on its way."),
            ("hiy.send.failed.title", "That hiy didn't go through. Your money hasn't moved."),
            ("hiy.card.receivedTitle", "Tobi hiy'd you"),
            ("hiy.receive.voice", "Tobi left you a voice note"),
            ("hiy.receive.cta", "Hiy back"),
            ("claim.card.pending", "Waiting for Tobi to join Hiy. If they don't, it comes back to you in 24 hours."),
            ("claim.card.refunded", "$20.00 came back to you. Tobi didn't join in time."),
            ("hiyve.create.title", "Start a hiyve"),
            ("hiyve.create.purpose", "What's this hiyve for?"),
            ("hiyve.create.total", "Total"),
            ("hiyve.create.members", "How many people?"),
            ("hiyve.create.cta", "Open the hiyve"),
            ("hiyve.live.invite", "Scan or share to join the Flat hiyve"),
            ("hiyve.live.each", "$20.00 each"),
            ("hiyve.live.waiting", "Waiting on 2"),
            ("hiyve.live.memberPaid", "Tobi hiy'd their share"),
            ("hiyve.live.buzz", "Your hiyve is buzzing. Tobi hiy'd their share."),
            ("hiyve.settled.title", "Sweet. Everyone's in."),
            ("hiyve.settled.body", "The Flat hiyve is settled. Nobody had to chase anybody."),
            ("error.generic", "Something went wrong. Try again."),
            ("error.syncing", "Still syncing. Give it a moment."),
            ("error.safetyStop", "We paused your Hiy to keep it safe. Your money is not lost."),
            ("web.join.title", "Kemi invited you to a hiyve"),
            ("web.join.subtitle", "Flat · $20.00 is your share"),
            ("web.join.cta", "Hiy your share with Touch ID"),
            ("web.join.new", "First time? Your Hiy is made right here. No app, no sign-up."),
            ("web.join.paying", "Hiying Kemi..."),
            ("web.join.done", "Sweet. You hiy'd Kemi $20.00."),
            ("web.join.footer", "Hiy. Living the Hiylife."),
        ]
        XCTAssertEqual(deck.count, 53, "the deck has 53 lines")
        #if os(macOS)
        for (key, expected) in deck { XCTAssertEqual(Copy.text(key, who), expected, key) }
        #endif
    }

    /// The web says Face ID or fingerprint (D-057), so its join button is not the Mac's.
    func testTheWebJoinButtonTakesTheBiometricOfItsPlatform() {
        XCTAssertEqual(Copy.text("web.join.cta", ["biometric": "Face ID"]), "Hiy your share with Face ID")
    }

    func testNoLineSaysHiyedOrSpray() throws {
        for (key, text) in try canonical() {
            XCTAssertFalse(text.localizedCaseInsensitiveContains("hiyed"), key)
            XCTAssertFalse(text.localizedCaseInsensitiveContains("spray"), key)
        }
    }
}
