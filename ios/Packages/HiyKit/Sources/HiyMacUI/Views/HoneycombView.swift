import HiyCore
import SwiftUI

/// What one cell of the honeycomb says about its person.
struct HoneycombCell: Identifiable, Equatable {
    enum State: Equatable {
        /// A member of the hiyve with no bill to pay: drawn in their own colour.
        case member
        /// Owes a share of the open bill: an empty cell with a honey rim.
        case owes
        /// Has paid their share (or is the one who paid the bill): filled with honey.
        case paid
    }

    let id: String
    let initial: String
    let tintKey: String
    let name: String
    let state: State
}

/// A pointy-topped hexagon.
struct HexagonShape: Shape {
    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = min(rect.width / CGFloat(HoneycombLayout.widthOverHeight), rect.height) / 2
        var path = Path()
        for i in 0..<6 {
            let angle = (Double(i) * 60 - 90) * .pi / 180
            let p = CGPoint(x: c.x + CGFloat(cos(angle)) * r, y: c.y + CGFloat(sin(angle)) * r)
            if i == 0 { path.move(to: p) } else { path.addLine(to: p) }
        }
        path.closeSubpath()
        return path
    }
}

/// The people of a hiyve as a honeycomb (2 to 12 cells). Paying fills a cell with honey; when every cell is filled the whole comb glows once.
/// With Reduce Motion on, nothing moves: cells simply change colour.
struct HoneycombView: View {
    let cells: [HoneycombCell]
    var cellWidth: CGFloat = 54
    /// True for the moment a bill settles: the comb pulses once.
    var celebrates = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    private var centers: [(x: Double, y: Double)] { HoneycombLayout.centers(count: cells.count, cell: Double(cellWidth)) }

    private var size: CGSize {
        let c = centers
        guard let minX = c.map(\.x).min(), let maxX = c.map(\.x).max(), let minY = c.map(\.y).min(), let maxY = c.map(\.y).max() else { return .zero }
        return CGSize(width: CGFloat(maxX - minX) + cellWidth, height: CGFloat(maxY - minY) + cellWidth / CGFloat(HoneycombLayout.widthOverHeight))
    }

    var body: some View {
        let points = centers
        ZStack {
            ForEach(Array(cells.enumerated()), id: \.element.id) { index, cell in
                cellView(cell)
                    .position(x: size.width / 2 + CGFloat(points[index].x), y: size.height / 2 + CGFloat(points[index].y))
            }
        }
        .frame(width: size.width, height: size.height)
        .scaleEffect(pulse && !reduceMotion ? 1.06 : 1)
        .animation(reduceMotion ? nil : .spring(response: 0.45, dampingFraction: 0.5), value: pulse)
        .onChange(of: celebrates) { _, now in
            guard now, !reduceMotion else { return }
            pulse = true
            Task { try? await Task.sleep(for: .milliseconds(450)); pulse = false }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Copy.text("hiyve.honeycomb.label", ["count": "\(cells.count)", "paid": "\(cells.filter { $0.state == .paid }.count)"]))
    }

    private func cellView(_ cell: HoneycombCell) -> some View {
        let inset: CGFloat = 2.5
        return ZStack {
            switch cell.state {
            case .paid:
                HexagonShape().fill(Theme.Accent.honey)
            case .owes:
                HexagonShape().fill(Theme.Surface.fill2)
                HexagonShape().stroke(Theme.Accent.honey, lineWidth: 1.8)
            case .member:
                HexagonShape().fill(Theme.avatarTint(cell.tintKey))
            }
            Text(cell.initial).font(Theme.font(cellWidth * 0.34, Theme.Weight.headline))
                .foregroundStyle(cell.state == .owes ? Theme.Text.primary : Theme.Text.onTint)
        }
        .frame(width: cellWidth - inset * 2, height: (cellWidth - inset * 2) / CGFloat(HoneycombLayout.widthOverHeight))
        .frame(width: cellWidth, height: cellWidth / CGFloat(HoneycombLayout.widthOverHeight))
        .scaleEffect(cell.state == .paid ? 1 : 0.96)
        .animation(reduceMotion ? nil : .spring(response: 0.4, dampingFraction: 0.55), value: cell.state)
        .accessibilityHidden(true)
    }
}
