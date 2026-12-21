import Foundation
import HiyCore
import HiyStellar

/// What the "Start a hiyve" and "Share a bill" screens are doing.
public enum HiyveActionState: Equatable, Sendable {
    case idle
    case working
    case failed(String)
}

/// Why a hiyve or a bill cannot be made yet, from what was typed.
public enum HiyveProblem: Equatable, Sendable {
    case needsSomeone
    case tooManyPeople
    case noAmount
    case noTitle
    case amountTooSmall
}

extension AppModel {
    func hiyvesRepository() -> any HiyvesRepository {
        if hiyvesService == nil, let descriptor { hiyvesService = services.makeHiyves(descriptor) }
        return hiyvesService ?? NoHiyves()
    }

    /// The hiyves this wallet is in, newest first.
    public var hiyves: [Hiyve] { knownHiyves }

    public func hiyve(withID id: String) -> Hiyve? { knownHiyves.first { $0.id == id } }

    /// The hiyve the open conversation is, if it is one.
    public var selectedHiyve: Hiyve? { knownHiyves.first { $0.conversationID == selectedConversationID } }

    /// The bill a hiy paid, found by its transaction: the relay marks a share paid with the transaction of the hiy that paid it.
    /// `nil` for an ordinary hiy. The words for it are "You hiy'd {hiyve} for {bill}", not "You hiy'd {the person who made the bill}".
    public func billOfHiy(forTx txHash: String?) -> (hiyve: String, title: String)? {
        guard let txHash, !txHash.isEmpty else { return nil }
        for hiyve in knownHiyves {
            if let bill = knownBills[hiyve.id]?.first(where: { $0.shares.contains { $0.paidTxHash == txHash } }) { return (hiyve.name, bill.title) }
        }
        return nil
    }

    /// The sentence for a hiy, from this side: a hiy that paid a bill share says what it was for.
    public static func billHiyText(sent: Bool, counterpart: String, forBill: (hiyve: String, title: String)) -> String {
        sent ? Copy.text("hiyve.card.paidFor", ["name": forBill.hiyve, "title": forBill.title])
             : Copy.text("hiyve.card.paidForYou", ["name": counterpart, "title": forBill.title])
    }

    // MARK: Reading

    /// Reads the wallet's hiyves and their bills from the relay and shows them. A failed read leaves everything as it was.
    /// Like asks, this needs the session (one Touch ID a day); a cancelled one is not asked for again by itself for 15 minutes.
    public func refreshHiyves() {
        guard address != nil, hiyvesTask == nil else { return }
        let repository = hiyvesRepository()
        hiyvesTask = Task { [weak self] in
            var hiyves: [Hiyve]?
            var bills: [String: [Bill]] = [:]
            do {
                let list = try await repository.hiyves()
                for hiyve in list { bills[hiyve.id] = try await repository.bills(of: hiyve.id) }
                hiyves = list
            } catch { hiyves = nil }
            guard let self else { return }
            self.hiyvesTask = nil
            if let hiyves { self.applyHiyves(hiyves, bills: bills, now: self.services.now()) }
        }
    }

    public func waitForHiyves() async {
        await hiyvesTask?.value
        await hiyveActionTask?.value
    }

    /// Shows `hiyves` as conversations: the members at the top, then one card per bill.
    public func applyHiyves(_ hiyves: [Hiyve], bills: [String: [Bill]], now: Date) {
        guard let me = address else { return }
        var settledNow = false
        for hiyve in hiyves.sorted(by: { $0.createdAt > $1.createdAt }) {
            let members = members(of: hiyve, me: me)
            let conversationID = hiyve.conversationID
            let subtitle = Copy.text("hiyve.sample.members", ["count": "\(hiyve.members.count)"])
            let conversation = Conversation(id: conversationID, title: hiyve.name, subtitle: subtitle, kind: .hiyve, tintKey: hiyve.tintKey, person: nil)
            if let index = hiyConversations.firstIndex(where: { $0.id == conversationID }) { hiyConversations[index] = conversation } else { hiyConversations.append(conversation) }
            keepSelectionValid()

            var items = threads[conversationID] ?? []
            let header = ThreadItem.hiyve(HiyveCard(hiyveID: hiyve.id, name: hiyve.name, members: members))
            if let index = items.firstIndex(where: { $0.id == header.id }) { items[index] = header } else { items.insert(header, at: 0) }
            for bill in (bills[hiyve.id] ?? []).sorted(by: { $0.createdAt < $1.createdAt }) {
                let card = BillCard(bill: bill, members: members, me: me)
                if let index = items.firstIndex(where: { $0.id == card.id }) {
                    items[index] = .bill(card)
                } else {
                    items.append(.day(id: "day-\(card.id)", label: DayLabel.text(for: bill.createdAt, now: now)))
                    items.append(.bill(card))
                }
                if bill.isSettled, !seenSettled.contains(bill.id) {
                    // A bill already settled when the app first sees it is not news; one that settles while it is open is.
                    if knownBills[hiyve.id]?.contains(where: { $0.id == bill.id && !$0.isSettled }) == true {
                        settledNow = true
                        justSettledBillID = bill.id
                    }
                    seenSettled.insert(bill.id)
                }
            }
            threads[conversationID] = items
        }
        knownHiyves = hiyves.sorted { $0.createdAt > $1.createdAt }
        knownBills = bills
        if settledNow { refreshBalance() }
    }

    /// Everyone in the hiyve, named the way this Mac knows them: itself, a face it has hiy'd, or the start of the account.
    func members(of hiyve: Hiyve, me: StellarAddress) -> [HiyveMember] {
        hiyve.members.map { address in
            if address == me { return HiyveMember(address: address, name: displayName, tintKey: "Me / Kemi", isMe: true) }
            let person = faces.first { $0.address == address.string }?.person() ?? person(forAddress: address, key: "hiyve-\(hiyve.id)-\(address.string)")
            return HiyveMember(address: address, name: person.name, tintKey: person.tintKey, isMe: false)
        }
    }

    /// The other people in a hiyve, as people the amount sheet can pay or ask: this Mac's face for them when it has one, else a Hiy account.
    public func otherMembers(of hiyveID: String) -> [Person] {
        guard let hiyve = hiyve(withID: hiyveID), let me = address else { return [] }
        return members(of: hiyve, me: me).filter { !$0.isMe }.map { member in
            faces.first { $0.address == member.address.string }?.person()
                ?? Person(id: member.address.string, name: member.name, tintKey: member.tintKey, address: member.address, isOnHiy: true)
        }
    }

    /// A member was chosen in a hiyve: the amount sheet for a hiy, or for an ask.
    public func chooseMember(_ person: Person, asking: Bool) {
        pop()
        if asking { beginAsk(from: person) } else { beginHiy(to: person) }
    }

    // MARK: Starting a hiyve

    /// What is wrong with a hiyve of these people, or nil. The wallet itself is one of the members, so `others` is at most 11.
    public func problem(forHiyveWith others: [Person]) -> HiyveProblem? {
        let accounts = Set(others.compactMap(\.address))
        if accounts.isEmpty { return .needsSomeone }
        if accounts.count + 1 > Hiyve.maxMembers { return .tooManyPeople }
        return nil
    }

    /// People who can be in a hiyve: a hiyve is members-only, so only people with a Hiy account (a phone number or a pasted
    /// account has no session to see it with).
    public var hiyveCandidates: [Person] {
        faces.map { $0.person() }.filter { $0.isOnHiy && $0.address?.kind == .contract && $0.address != address }
    }

    public func startHiyve(name: String, with others: [Person]) {
        guard hiyveActionTask == nil, problem(forHiyveWith: others) == nil, address != nil else { return }
        let label = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Hiyve.maxNameLength))
        let members = others.compactMap(\.address)
        let key = RelayClient.newIdempotencyKey()
        hiyveAction = .working
        let repository = hiyvesRepository()
        hiyveActionTask = Task { [weak self] in
            var created: Hiyve?
            var failure: HiyveFailure?
            do throws(HiyveFailure) { created = try await repository.create(name: label.isEmpty ? Copy.text("hiyve.start.defaultName") : label, members: members, idempotencyKey: key) } catch { failure = error }
            guard let self else { return }
            self.hiyveActionTask = nil
            if let created {
                for person in others { self.saveFace(person) }
                self.hiyveAction = .idle
                self.applyHiyves([created] + self.knownHiyves.filter { $0.id != created.id }, bills: self.knownBills, now: self.services.now())
                self.selectedConversationID = created.conversationID
                self.path.removeAll()
            } else {
                self.hiyveAction = failure?.cancelled == true ? .idle : .failed(failure?.message ?? Copy.text("error.hiyve.failed"))
            }
        }
    }

    // MARK: Sharing a bill

    /// What is wrong with a bill as typed, or nil.
    public func problem(forBill total: USDCAmount?, title: String, people: Int) -> HiyveProblem? {
        guard let total, total.baseUnits > 0 else { return .noAmount }
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .noTitle }
        if people < 1 { return .needsSomeone }
        // Every share needs at least one base unit.
        if total.baseUnits < Int64(people) { return .amountTooSmall }
        return nil
    }

    /// Shares out a bill the wallet paid. `owing` are the other members who owe a share; the wallet carries its own share when `includeMe`.
    public func shareBill(in hiyveID: String, title: String, total: USDCAmount, owing: [StellarAddress], includeMe: Bool) {
        guard hiyveActionTask == nil, address != nil, !owing.isEmpty else { return }
        let label = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Hiyve.maxNameLength))
        let key = RelayClient.newIdempotencyKey()
        hiyveAction = .working
        let repository = hiyvesRepository()
        hiyveActionTask = Task { [weak self] in
            var created: Bill?
            var failure: HiyveFailure?
            do throws(HiyveFailure) { created = try await repository.createBill(in: hiyveID, title: label, total: total, owing: owing, includeMe: includeMe, idempotencyKey: key) } catch { failure = error }
            guard let self else { return }
            self.hiyveActionTask = nil
            if let created {
                self.hiyveAction = .idle
                var bills = self.knownBills
                bills[hiyveID] = [created] + (bills[hiyveID] ?? []).filter { $0.id != created.id }
                self.applyHiyves(self.knownHiyves, bills: bills, now: self.services.now())
                self.path.removeAll()
            } else {
                self.hiyveAction = failure?.cancelled == true ? .idle : .failed(failure?.message ?? Copy.text("error.hiyve.failed"))
            }
        }
    }

    public func clearHiyveAction() { if hiyveAction != .working { hiyveAction = .idle } }

    // MARK: Paying a share

    /// "Pay my $12.00": the amount sheet with the share's amount, which cannot be changed. The hiy goes to whoever paid the bill and carries the bill's id.
    public func payShare(billID: String) {
        guard let me = address, let bill = knownBills.values.joined().first(where: { $0.id == billID }), let share = bill.owed(by: me) else { return }
        let creator = person(forAddress: bill.creator, key: "bill-\(bill.id)")
        let known = faces.first { $0.address == bill.creator.string }?.person() ?? creator
        guard beginHiy(to: known, payingBill: ShareToPay(billID: bill.id, title: bill.title, amount: share.amount)), let flow = send else { return }
        flow.reason = bill.title
    }
}
