import Foundation
import HiyCore
import HiyStellar

extension AppModel {
    /// Handles a `hiy://` link. Before the wallet is ready the link is kept and run once it is. A link that cannot be
    /// followed (the tag is unknown, the lookup failed) opens the usual "who" screen so the person can go on by hand.
    public func open(_ url: URL) async {
        guard let link = DeepLink(url) else { return }
        guard machine.canSend, address != nil else {
            pendingLink = link
            return
        }
        await run(link)
    }

    func runPendingLink() async {
        guard let link = pendingLink else { return }
        pendingLink = nil
        await run(link)
    }

    private func run(_ link: DeepLink) async {
        switch link {
        case .open:
            return
        case .hiy(let tag, let amount, let reason):
            guard let person = await person(taggedInLink: tag) else { return openChoosePayee() }
            await chooseRecipient(person)
            fill(amount: amount, reason: reason)
        case .ask(let tag, let amount, let reason):
            guard let person = await person(taggedInLink: tag) else { return openChoosePayee() }
            beginAsk(from: person)
            fill(amount: amount, reason: reason)
        }
    }

    private func person(taggedInLink tag: String) async -> Person? {
        await recipients(matching: "@\(tag)").tagged
    }

    private func openChoosePayee() {
        if path.last != .choosePayee { path = [.choosePayee] }
    }

    /// Only into a sheet that is open and still empty: a link never overwrites what the person has typed.
    private func fill(amount: String?, reason: String?) {
        guard let flow = send, path.last == .send, flow.step == .amount, flow.entry.text.isEmpty, flow.payingAsk == nil, flow.payingBill == nil else { return }
        if let amount { for character in amount { flow.entry.press(character == "." ? .point : .digit(Int(String(character))!)) } }
        if let reason, flow.reason.isEmpty { flow.reason = reason }
    }
}
