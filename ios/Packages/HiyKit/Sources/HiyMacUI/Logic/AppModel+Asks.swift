import Foundation
import HiyCore
import HiyStellar

extension AppModel {
    /// Asks are on: the Ask button shows in every thread of a person on Hiy (D-077).
    public var asksEnabled: Bool { true }

    func asksRepository() -> any AsksRepository {
        if asksService == nil, let descriptor { asksService = services.makeAsks(descriptor) }
        return asksService ?? NoAsks()
    }

    /// Opens the amount sheet in ask mode for `person`. Someone not on Hiy cannot be asked; the sheet says so.
    func beginAsk(from person: Person) {
        guard beginHiy(to: person, mode: .ask) else { return }
    }

    /// Pays an ask: the amount sheet with the ask's amount, which cannot be changed. The hiy carries the ask's id.
    public func payAsk(id: String) {
        guard let ask = knownAsks.first(where: { $0.id == id }), ask.role == .payer, ask.state == .open else { return }
        let person = person(forAddress: ask.counterpart, key: "ask-\(ask.id)")
        guard beginHiy(to: person, paying: ask), let flow = send else { return }
        flow.reason = ask.reason.isEmpty ? Copy.text("ask.pay.reason") : ask.reason
    }

    public func cancelAsk(id: String) { closeAsk(id: id, mine: true) }
    public func declineAsk(id: String) { closeAsk(id: id, mine: false) }

    private func closeAsk(id: String, mine: Bool) {
        guard askActionTasks[id] == nil, let account = address, let ask = knownAsks.first(where: { $0.id == id }), ask.state == .open,
              ask.role == (mine ? .asker : .payer) else { return }
        setAskCard(id) { $0.isWorking = true; $0.failure = nil }
        let repository = asksRepository()
        askActionTasks[id] = Task { [weak self] in
            var failure: AskFailure?
            do throws(AskFailure) {
                if mine { try await repository.cancel(id: id, as: account) } else { try await repository.decline(id: id, as: account) }
            } catch { failure = error }
            guard let self else { return }
            self.askActionTasks[id] = nil
            if let failure {
                self.setAskCard(id) { $0.isWorking = false; $0.failure = failure.cancelled ? nil : failure.message }
            } else {
                self.refreshAsks()
            }
        }
    }

    /// Reads the wallet's asks from the relay and shows them in the threads. A failed read leaves everything as it was.
    /// Reading asks needs a session, which is one Touch ID per day while the app is open (D-078). If the person cancels it,
    /// the app does not ask again by itself for 15 minutes.
    public func refreshAsks() {
        guard let account = address, asksTask == nil else { return }
        let repository = asksRepository()
        asksTask = Task { [weak self] in
            let asks = try? await repository.asks(for: account)
            guard let self else { return }
            self.asksTask = nil
            if let asks { self.applyAsks(asks, now: self.services.now()) }
        }
    }

    public func waitForAsks() async {
        await asksTask?.value
        for task in Array(askActionTasks.values) { await task.value }
    }

    /// Shows `asks` in the threads: one card per ask, in the conversation of the person on the other side.
    public func applyAsks(_ asks: [Ask], now: Date) {
        var paidByOther = false
        var arrivals: [Arrival] = []
        for ask in asks.reversed() {
            let person = person(forAddress: ask.counterpart, key: "ask-\(ask.id)")
            // Someone asking this wallet for money, seen for the first time after the first read.
            if asksLoaded, ask.role == .payer, ask.state == .open, seenAskStates[ask.id] == nil {
                arrivals.append(Arrival(kind: .ask, name: person.name, amount: ask.amount.dollarsDisplay, reason: ask.reason))
            }
            let conversationID = conversationID(for: person)
            ensureConversation(conversationID, for: person)
            var card = AskCard(ask: ask, counterpart: person.name)
            var items = threads[conversationID] ?? []
            if let index = items.firstIndex(where: { $0.id == card.id }) {
                if case .ask(let existing) = items[index] { card.isWorking = existing.isWorking && ask.state == .open; card.failure = existing.failure }
                items[index] = .ask(card)
            } else {
                items.append(.day(id: "day-\(card.id)", label: DayLabel.text(for: ask.createdAt, now: now)))
                items.append(.ask(card))
            }
            threads[conversationID] = items
            if ask.role == .asker, ask.state == .paid, let seen = seenAskStates[ask.id], seen == .open { paidByOther = true }
            seenAskStates[ask.id] = ask.state
        }
        knownAsks = asks
        asksLoaded = true
        for arrival in arrivals { onArrival?(arrival) }
        if paidByOther { refreshBalance() }
    }

    private func setAskCard(_ id: String, _ change: (inout AskCard) -> Void) {
        for (conversationID, items) in threads {
            guard let index = items.firstIndex(where: { $0.id == "ask-\(id)" }), case .ask(var card) = items[index] else { continue }
            change(&card)
            var updated = items
            updated[index] = .ask(card)
            threads[conversationID] = updated
            return
        }
    }

    /// Called when an ask was just made: shows the new one at once.
    func askWasMade(_ ask: Ask) {
        applyAsks([ask] + knownAsks.filter { $0.id != ask.id }, now: services.now())
    }
}
