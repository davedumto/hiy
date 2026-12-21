import HiyCore
import SwiftUI

extension HiyveMember {
    /// The honeycomb cell of this person for a bill: filled when they paid or are the one who paid the bill.
    func cell(for bill: Bill?) -> HoneycombCell {
        let state: HoneycombCell.State
        if let bill {
            if address == bill.creator { state = .paid } else if let share = bill.share(of: address) { state = share.isPaid ? .paid : .owes } else { state = .member }
        } else {
            state = .member
        }
        return HoneycombCell(id: id, initial: String(name.prefix(1)).uppercased(), tintKey: tintKey, name: name, state: state)
    }
}

/// The top of a hiyve's thread: its people as a honeycomb. Once there is a bill the bills carry the honeycomb, so this shrinks to one line.
struct HiyveMembersCard: View {
    let card: HiyveCard
    let model: AppModel

    private var hasBills: Bool { !(model.knownBills[card.hiyveID] ?? []).isEmpty }

    var body: some View {
        Group {
            if hasBills {
                HStack(spacing: 10) {
                    Text(Copy.text("hiyve.sample.members", ["count": "\(card.members.count)"])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                    Spacer()
                    Button { model.push(.shareBill(card.hiyveID)) } label: {
                        Text(Copy.text("hiyve.bill.action")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
                            .padding(.horizontal, 14).frame(height: 30).background(Theme.Surface.fill3, in: Capsule())
                    }.buttonStyle(.plain)
                }
                .padding(.horizontal, 16).padding(.vertical, 8)
            } else {
                VStack(spacing: 12) {
                    HoneycombView(cells: card.members.map { $0.cell(for: nil) })
                    Text(Copy.text("hiyve.sample.members", ["count": "\(card.members.count)"])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
                    SecondaryButton(title: Copy.text("hiyve.bill.action")) { model.push(.shareBill(card.hiyveID)) }
                }
                .frame(maxWidth: .infinity).padding(20)
            }
        }
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: hasBills ? 18 : Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: hasBills ? 18 : Theme.Radius.hiyCard).stroke(Theme.Surface.divider, lineWidth: 1))
    }
}

/// A bill in a hiyve's thread: what it is, the honeycomb of who has paid, and "Pay my share" when this wallet owes one.
struct BillCardView: View {
    let card: BillCard
    let model: AppModel

    private var bill: Bill { card.bill }
    private var waiting: Int { bill.shares.count - bill.paidCount }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(bill.title).font(Theme.font(Theme.Size.screenTitle - 2, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary).lineLimit(2)
                Spacer(minLength: 8)
                Text(bill.total.dollarsDisplay).font(Theme.font(Theme.Size.body + 2)).foregroundStyle(Theme.Text.secondary)
            }
            HoneycombView(cells: card.members.filter { bill.share(of: $0.address) != nil || $0.address == bill.creator }.map { $0.cell(for: bill) }, celebrates: model.justSettledBillID == bill.id)
                .frame(maxWidth: .infinity)
            ProgressBar(fraction: bill.total.baseUnits > 0 ? Double(bill.collected.baseUnits) / Double(bill.total.baseUnits) : 0)
            footer
        }
        .padding(20)
        .background(Theme.Surface.fill2, in: RoundedRectangle(cornerRadius: Theme.Radius.hiyCard))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.hiyCard).stroke(bill.isSettled ? Theme.Accent.honey : Theme.Surface.divider, lineWidth: bill.isSettled ? 1.5 : 1))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var footer: some View {
        if bill.isSettled {
            VStack(alignment: .leading, spacing: 2) {
                Text(Copy.text("hiyve.settled.title")).font(Theme.font(Theme.Size.body + 3, Theme.Weight.headline)).foregroundStyle(Theme.Text.primary)
                Text(Copy.text("hiyve.settled.body", ["title": bill.title])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            }
        } else {
            Text(Copy.text("hiyve.card.progress", ["settled": bill.collected.dollarsDisplay, "total": bill.total.dollarsDisplay])).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary)
            if let mine = card.myOwedShare {
                PrimaryButton(title: Copy.text("hiyve.card.pay", ["amount": mine.amount.dollarsDisplay])) { model.payShare(billID: bill.id) }
            } else if card.iPaidTheBill {
                Text(Copy.text("hiyve.live.waiting", ["count": "\(waiting)"])).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.secondary)
            } else if card.bill.share(of: card.me)?.isPaid == true {
                Text(Copy.text("hiyve.card.paid")).font(Theme.font(Theme.Size.body, Theme.Weight.button)).foregroundStyle(Theme.Text.primary)
            }
        }
    }
}

/// Who in the hiyve to hiy or ask: the hiyve's own members, never the whole search.
struct HiyveMemberPicker: View {
    let model: AppModel
    let hiyveID: String
    let asking: Bool

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text(asking ? "home.actions.ask" : "home.actions.hiy"), leading: Copy.text("common.cancel"), showsChevron: false) { model.pop() }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    SectionLabel(Copy.text("hiyve.member.title", ["name": model.hiyve(withID: hiyveID)?.name ?? ""]))
                    GroupedList {
                        ForEach(Array(model.otherMembers(of: hiyveID).enumerated()), id: \.element.id) { index, person in
                            if index > 0 { RowDivider() }
                            Button { model.chooseMember(person, asking: asking) } label: {
                                HStack(spacing: 12) {
                                    AvatarView(initial: person.initial, tintKey: person.tintKey, size: 34, image: model.picture(for: person.address))
                                    Text(person.name).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                                    Spacer()
                                }.padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }.padding(.horizontal, 16).padding(.bottom, 16)
            }
        }
    }
}

/// "Start a hiyve": a name and the people on Hiy who are in it.
struct NewHiyveScreen: View {
    let model: AppModel
    @State private var name = ""
    @State private var chosen: [Person] = []
    @State private var tag = ""
    @State private var tagNote: String?

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("hiyve.create.title"), leading: Copy.text("common.cancel"), showsChevron: false) { model.clearHiyveAction(); model.pop() }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    SectionLabel(Copy.text("hiyve.create.purpose"))
                    Field(placeholder: Copy.text("hiyve.start.name"), text: $name)
                    SectionLabel(Copy.text("hiyve.start.people"))
                    Field(placeholder: Copy.text("hiyve.start.tag"), text: $tag) { Task { await addByTag() } }
                    if let tagNote { Text(tagNote).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).padding(.leading, 6) }
                    if people.isEmpty {
                        Text(Copy.text("hiyve.start.empty")).font(Theme.font(Theme.Size.body)).foregroundStyle(Theme.Text.secondary).padding(.leading, 6)
                    } else {
                        GroupedList {
                            ForEach(Array(people.enumerated()), id: \.element.id) { index, person in
                                if index > 0 { RowDivider() }
                                row(person)
                            }
                        }
                    }
                    if case .failed(let message) = model.hiyveAction {
                        Text(message).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText)
                    }
                }.padding(.horizontal, 16).padding(.bottom, 12)
            }
            VStack(spacing: 6) {
                Text(Copy.text("hiyve.start.count", ["count": "\(chosen.count + 1)", "max": "\(Hiyve.maxMembers)"])).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Text.secondary)
                PrimaryButton(title: Copy.text("hiyve.create.cta"), isEnabled: model.problem(forHiyveWith: chosen) == nil && model.hiyveAction != .working) {
                    model.startHiyve(name: name, with: chosen)
                }
            }.padding(.horizontal, 16).padding(.bottom, 16)
        }
    }

    /// The people to pick from: those this Mac has hiy'd who are on Hiy, then anyone added by tag.
    private var people: [Person] {
        let known = model.hiyveCandidates
        return known + chosen.filter { picked in !known.contains { $0.address == picked.address } }
    }

    private func row(_ person: Person) -> some View {
        let isChosen = chosen.contains { $0.address == person.address }
        return Button { toggle(person) } label: {
            HStack(spacing: 12) {
                AvatarView(initial: person.initial, tintKey: person.tintKey, size: 34, image: model.picture(for: person.address))
                Text(person.name).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Image(systemName: isChosen ? "checkmark.circle.fill" : "circle").foregroundStyle(isChosen ? Theme.Accent.honey : Theme.Text.disabled).font(.system(size: 20))
            }.padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    private func toggle(_ person: Person) {
        if let index = chosen.firstIndex(where: { $0.address == person.address }) { chosen.remove(at: index) } else if chosen.count + 1 < Hiyve.maxMembers { chosen.append(person) }
    }

    private func addByTag() async {
        tagNote = nil
        let results = await model.recipients(matching: tag)
        if let found = results.tagged, found.address?.kind == .contract {
            if !chosen.contains(where: { $0.address == found.address }) && chosen.count + 1 < Hiyve.maxMembers { chosen.append(found) }
            tag = ""
        } else if results.tagNotFound != nil {
            tagNote = Copy.text("hiy.send.search.notFound", ["tag": results.tagNotFound ?? ""])
        } else if results.lookupFailed {
            tagNote = Copy.text("hiy.send.search.offline")
        }
    }
}

/// "Share a bill": what it was, what it came to, and who shares it. The relay divides it evenly.
struct ShareBillScreen: View {
    let model: AppModel
    let hiyveID: String
    @State private var title = ""
    @State private var totalText = ""
    @State private var includeMe = true
    @State private var left: Set<String> = []

    private var hiyve: Hiyve? { model.hiyve(withID: hiyveID) }
    private var others: [HiyveMember] {
        guard let hiyve, let me = model.address else { return [] }
        return model.members(of: hiyve, me: me).filter { !$0.isMe && !left.contains($0.id) }
    }
    private var total: USDCAmount? {
        let cleaned = totalText.filter { $0 != "$" && $0 != "," && $0 != " " }
        guard let value = try? USDCAmount(parsing: cleaned.hasSuffix(".") ? String(cleaned.dropLast()) : cleaned), value.baseUnits > 0 else { return nil }
        return value
    }
    private var sharing: [StellarAddress] { others.map(\.address) + (includeMe && model.address != nil ? [model.address!] : []) }
    private var problem: HiyveProblem? { model.problem(forBill: total, title: title, people: sharing.count) ?? (others.isEmpty ? .needsSomeone : nil) }

    var body: some View {
        VStack(spacing: 0) {
            NavBar(title: Copy.text("hiyve.bill.title"), leading: Copy.text("common.cancel"), showsChevron: false) { model.clearHiyveAction(); model.pop() }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Field(placeholder: Copy.text("hiyve.bill.what"), text: $title)
                    Field(placeholder: Copy.text("hiyve.bill.total"), text: $totalText)
                    SectionLabel(Copy.text("hiyve.bill.who"))
                    GroupedList {
                        if let me = model.address { personRow(name: model.displayName, tintKey: "Me / Kemi", isOn: includeMe, id: me.string) { includeMe.toggle() } }
                        ForEach(model.hiyve(withID: hiyveID).map { h in model.address.map { model.members(of: h, me: $0).filter { !$0.isMe } } ?? [] } ?? []) { member in
                            RowDivider()
                            personRow(name: member.name, tintKey: member.tintKey, isOn: !left.contains(member.id), id: member.id) {
                                if left.contains(member.id) { left.remove(member.id) } else { left.insert(member.id) }
                            }
                        }
                    }
                    if let total, !sharing.isEmpty, let each = Bill.divide(total, among: sharing).first?.amount {
                        Text(Copy.text("hiyve.live.each", ["amount": each.dollarsDisplay])).font(Theme.font(Theme.Size.body + 1, Theme.Weight.button)).foregroundStyle(Theme.Text.primary).padding(.leading, 6)
                    }
                    if problem == .amountTooSmall { Text(Copy.text("hiyve.bill.tooSmall")).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText).padding(.leading, 6) }
                    if case .failed(let message) = model.hiyveAction {
                        Text(message).font(Theme.font(Theme.Size.small)).foregroundStyle(Theme.Action.destructiveText)
                    }
                }.padding(.horizontal, 16).padding(.bottom, 12)
            }
            PrimaryButton(title: Copy.text("hiyve.bill.cta"), isEnabled: problem == nil && model.hiyveAction != .working) {
                if let total { model.shareBill(in: hiyveID, title: title, total: total, owing: others.map(\.address), includeMe: includeMe) }
            }.padding(.horizontal, 16).padding(.bottom, 16)
        }
    }

    private func personRow(name: String, tintKey: String, isOn: Bool, id: String, toggle: @escaping () -> Void) -> some View {
        Button(action: toggle) {
            HStack(spacing: 12) {
                AvatarView(initial: String(name.prefix(1)).uppercased(), tintKey: tintKey, size: 34)
                Text(name).font(Theme.font(Theme.Size.body + 3)).foregroundStyle(Theme.Text.primary)
                Spacer()
                Image(systemName: isOn ? "checkmark.circle.fill" : "circle").foregroundStyle(isOn ? Theme.Accent.honey : Theme.Text.disabled).font(.system(size: 20))
            }.padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
