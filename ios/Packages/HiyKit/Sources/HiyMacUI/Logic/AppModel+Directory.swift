import Foundation
import HiyCore
import HiyStellar

public enum TagStatus: Equatable, Sendable {
    case idle
    case working
    case failed(String)
}

public enum TestMoneyState: Equatable, Sendable {
    case notAsked
    case asking
    case received(USDCAmount)
    /// Not received (offline, already given, off on this relay). The balance is read as usual.
    case unavailable
}

/// A face whose tag now points at another wallet than the one this Mac used before (W16).
public struct AddressChange: Equatable, Sendable {
    public let face: Face
    public let person: Person
}

/// What a search found.
public struct RecipientResults: Equatable, Sendable {
    public var faces: [Person] = []
    /// Someone found by their exact tag.
    public var tagged: Person?
    /// The tag looked up when nobody has it.
    public var tagNotFound: String?
    /// A phone number typed in full: not on Hiy until they join, so the money waits for them.
    public var phone: Person?
    /// The tag lookup could not be made (offline).
    public var lookupFailed = false
    public init() {}
}

extension AppModel {
    // MARK: Directory

    func directory() -> (any DirectoryService)? {
        if directoryService == nil, let descriptor { directoryService = services.makeDirectory(descriptor) }
        return directoryService
    }

    /// Brings a wallet that exists on this Mac and on chain back to a relay that may not know it (a new host, a wiped
    /// database). It never makes a wallet. In order:
    /// 1. tells the relay the wallet exists (no Touch ID, nothing sent), so it can be found and paid;
    /// 2. asks for the wallet's tag, which is all there is to do when the relay still has it;
    /// 3. if the relay has none but this Mac remembers one, signs for that tag once (Touch ID) and reserves it again.
    /// A tag someone else has taken meanwhile is dropped and the tag step is offered again. Offline: nothing changes, the
    /// next launch tries again. Touch ID cancelled: the next launch asks again.
    func loadOwnTag() {
        guard myTag == nil, let directory = directory() else { return }
        let remembered = address.flatMap { services.preferences.string(PrefKey.rememberedTag(for: $0.string)) }
        tagTask = Task { [weak self] in
            try? await directory.register()
            let own: String?
            do { own = try await directory.ownTag() } catch { return }
            if let own {
                self?.adopt(tag: own)
                // A wallet that already has a tag does not need the step.
                self?.finishTagStep()
            } else if let remembered {
                await self?.restore(tag: remembered, with: directory)
            }
        }
    }

    private func restore(tag: String, with directory: any DirectoryService) async {
        do throws(DirectoryFailure) {
            adopt(tag: try await directory.reserve(tag: tag))
            finishTagStep()
        } catch {
            guard case .taken = error, let address else { return }
            services.preferences.setString(nil, for: PrefKey.rememberedTag(for: address.string))
            tagStepDone = false
            services.preferences.set(false, for: PrefKey.tagStepDone)
        }
    }

    /// This wallet's tag, as the relay confirmed it. Remembered here so a relay that loses it can be told again.
    func adopt(tag: String) {
        myTag = tag
        if let address { services.preferences.setString(tag, for: PrefKey.rememberedTag(for: address.string)) }
    }

    /// The tag step shows after the wallet is ready and the name is done, until a tag is reserved or the step is skipped.
    public var showsTagStep: Bool { descriptor != nil && !showingWalletReady && !tagStepDone && !isAskingForName }

    private var isAskingForName: Bool {
        if case .askName = machine.state { return true }
        return false
    }

    /// What the person typed, as a tag, or `nil` when it cannot be one. Nothing is sent.
    public func previewTag(_ input: String) -> String? { TagRules.normalized(input) }

    public func reserveTag(_ input: String) {
        guard tagStatus != .working, let directory = directory() else { return }
        guard TagRules.normalized(input) != nil else { tagStatus = .failed(DirectoryFailure.invalid.message); return }
        tagStatus = .working
        tagTask = Task { [weak self] in
            do throws(DirectoryFailure) {
                let tag = try await directory.reserve(tag: input)
                self?.adopt(tag: tag)
                self?.tagStatus = .idle
                self?.finishTagStep()
            } catch {
                // Touch ID cancelled is not an error to show: the person is still choosing.
                self?.tagStatus = error == .cancelled ? .idle : .failed(error.message)
            }
        }
    }

    public func changeTag(_ input: String) {
        guard tagStatus != .working, let directory = directory() else { return }
        guard TagRules.normalized(input) != nil else { tagStatus = .failed(DirectoryFailure.invalid.message); return }
        tagStatus = .working
        tagTask = Task { [weak self] in
            do throws(DirectoryFailure) {
                self?.adopt(tag: try await directory.change(tag: input))
                self?.tagStatus = .idle
            } catch {
                self?.tagStatus = error == .cancelled ? .idle : .failed(error.message)
            }
        }
    }

    public func skipTagStep() { finishTagStep() }

    func finishTagStep() {
        tagStepDone = true
        services.preferences.set(true, for: PrefKey.tagStepDone)
    }

    public func waitForTag() async { await tagTask?.value }

    // MARK: Test money

    func requestTestMoney() {
        guard testMoneyTask == nil, testMoney == .notAsked || testMoney == .unavailable, let directory = directory() else { return }
        testMoney = .asking
        testMoneyTask = Task { [weak self] in
            do {
                let amount = try await directory.requestTestMoney()
                self?.testMoney = .received(amount)
                self?.recordFriendbot(amount)
            } catch {
                self?.testMoney = .unavailable
            }
            self?.testMoneyTask = nil
            self?.refreshBalance()
        }
    }

    public func waitForTestMoney() async { await testMoneyTask?.value }

    // MARK: Friendbot

    /// One grant of test money, remembered on this Mac so it shows as "Friendbot hiy'd you $10" and not as a wallet.
    struct FriendbotGrant: Codable, Equatable {
        let id: String
        let baseUnits: Int64
        let at: Date
    }

    private var friendbotGrants: [FriendbotGrant] {
        guard let address, let text = services.preferences.string(PrefKey.friendbot(for: address.string)), let data = text.data(using: .utf8) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return (try? decoder.decode([FriendbotGrant].self, from: data)) ?? []
    }

    func recordFriendbot(_ amount: USDCAmount) {
        guard let address else { return }
        let now = services.now()
        var grants = friendbotGrants
        grants.append(FriendbotGrant(id: "friendbot-\(Int(now.timeIntervalSince1970 * 1000))", baseUnits: amount.baseUnits, at: now))
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        if let data = try? encoder.encode(grants), let text = String(data: data, encoding: .utf8) {
            services.preferences.setString(text, for: PrefKey.friendbot(for: address.string))
        }
        applyFriendbot(now: now)
    }

    /// Puts the remembered grants into the Friendbot chat and the wallet history. Safe to repeat.
    func applyFriendbot(now: Date) {
        let grants = friendbotGrants
        guard !grants.isEmpty else { return }
        let name = Copy.text("friendbot.chat.name")
        let person = Person(id: "friendbot", name: name, tintKey: "Cash", address: nil)
        ensureConversation(person.id, for: person)
        var items = threads[person.id] ?? []
        for grant in grants where !items.contains(where: { $0.id == grant.id }) {
            guard let amount = try? USDCAmount(baseUnits: grant.baseUnits) else { continue }
            let card = HiyCard(
                id: grant.id, direction: .received, counterpart: name, amount: amount, reason: "", status: .received, isSample: false,
                claimID: nil, heldForNonUser: false, createdAt: grant.at, counterpartTag: nil, txHash: nil, voice: nil)
            items.append(.day(id: "day-\(grant.id)", label: DayLabel.text(for: grant.at, now: now)))
            items.append(.hiy(card))
        }
        threads[person.id] = items
        friendbotWalletHistory = grants.reversed().map {
            WalletEntry(id: "wallet-\($0.id)", day: DayLabel.text(for: $0.at, now: now), title: Copy.text("balance.history.from", ["name": name]), detail: "",
                        amountText: "+\((try? USDCAmount(baseUnits: $0.baseUnits))?.dollarsDisplay ?? "")", tintKey: "Cash")
        }
    }

    // MARK: Faces

    /// Remembers a person after a hiy to them starts. A face is the same person again by tag, then by phone, then by wallet.
    func saveFace(_ person: Person) {
        guard person.id.hasPrefix("pasted-") == false else { return }
        let wallet = person.address.map(\.string)
        var face = Face(id: person.id, name: person.name, tintKey: person.tintKey, tag: person.tag, address: wallet, phone: person.phone)
        if let index = faces.firstIndex(where: { match($0, face) }) {
            face = Face(id: faces[index].id, name: faces[index].name, tintKey: faces[index].tintKey, tag: face.tag ?? faces[index].tag, address: wallet ?? faces[index].address, phone: face.phone ?? faces[index].phone)
            guard faces[index] != face else { return }
            faces[index] = face
        } else {
            faces.insert(face, at: 0)
        }
        services.faces.save(faces)
    }

    private func match(_ a: Face, _ b: Face) -> Bool {
        if let x = a.tag, let y = b.tag { return x == y }
        if let x = a.phone, let y = b.phone { return x == y }
        if let x = a.address, let y = b.address { return x == y }
        return a.id == b.id
    }

    /// The faces that match what was typed: by name, `@tag` or phone.
    public func faces(matching query: String) -> [Person] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: "@", with: "")
        return faces.filter { q.isEmpty || $0.name.lowercased().contains(q) || ($0.tag?.contains(q) ?? false) || ($0.phone?.contains(q) ?? false) }.map { $0.person() }
    }

    /// Looks up what was typed: faces, an exact `@tag`, a full phone number. Only a tag or a phone ever reaches the relay.
    public func recipients(matching query: String) async -> RecipientResults {
        var results = RecipientResults()
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        results.faces = faces(matching: text)
        if let phone = Self.phoneNumber(text) {
            results.phone = Person(id: "phone-\(phone)", name: phone, tintKey: "Cash", address: nil, phone: phone)
        }
        if text.hasPrefix("@"), let tag = TagRules.normalized(text), let directory = directory() {
            do {
                if let match = try await directory.lookup(tag: tag) {
                    let known = faces.first { $0.tag == match.tag }
                    results.tagged = Person(
                        id: known?.id ?? "tag-\(match.tag)", name: known?.name ?? "@\(match.tag)", tintKey: known?.tintKey ?? "Cash", address: match.address,
                        phone: known?.phone, isOnHiy: true, tag: match.tag)
                } else {
                    results.tagNotFound = tag
                }
            } catch {
                results.lookupFailed = true
            }
        }
        return results
    }

    /// `+2348012345678` or `0801 234 5678`-style input as E.164, or nil. A number without a country code is not guessed.
    static func phoneNumber(_ text: String) -> String? {
        let compact = text.filter { !" -().".contains($0) }
        guard compact.hasPrefix("+"), compact.dropFirst().allSatisfy(\.isASCII), compact.dropFirst().allSatisfy(\.isNumber), (8...15).contains(compact.count) else { return nil }
        return compact.dropFirst().first == "0" ? nil : compact
    }

    /// Starts a hiy to someone chosen from the list. A face found by tag is looked up again first: if the tag now points at
    /// another wallet, the hiy is blocked until the person has seen a full-screen warning (W16).
    public func chooseRecipient(_ person: Person) async {
        if let tag = person.tag, let known = faces.first(where: { $0.tag == tag }), let directory = directory(),
           let match = try? await directory.lookup(tag: tag), let old = known.address, old != match.address.string {
            let changed = Person(id: person.id, name: person.name, tintKey: person.tintKey, address: match.address, phone: person.phone, isOnHiy: true, tag: tag)
            addressChange = AddressChange(face: known, person: changed)
            return
        }
        beginHiy(to: person, mode: payeeMode)
    }

    /// The person saw the warning and still wants to hiy the new wallet: the face is updated and the hiy goes on.
    public func confirmAddressChange() {
        guard let change = addressChange else { return }
        addressChange = nil
        if let index = faces.firstIndex(where: { $0.id == change.face.id }) {
            faces[index].address = change.person.address?.string
            services.faces.save(faces)
        }
        beginHiy(to: change.person)
    }

    public func cancelAddressChange() { addressChange = nil }
}
