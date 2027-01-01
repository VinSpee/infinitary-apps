import InfinitaryKit
import SwiftUI
import UIKit

/// A review button with its model menu, the Mac's `ReviewModelSplit`: a tap on the words presses the button, and a pick on
/// the menu goes into its words.
struct PhoneReviewSplit: View {
    let id: String
    let label: String
    /// What follows the press, a screen reader's hint on the button's own half.
    let follows: String?
    let kind: PhoneChoiceStyle.Kind
    let armed: Bool
    let sending: Bool
    /// Whether the keyboard's chord opens this button's menu.
    let keys: Bool
    let pick: PhoneReviewPick?
    /// Reads what the menu lists, each time it opens.
    let read: @MainActor () async throws -> PhoneJSON
    let choose: @MainActor (PhoneReviewPick?) -> Void
    let press: @MainActor () -> Void

    private var words: Text {
        guard let pick else { return Text(label) }
        let parts = pick.words(button: label)
        let name = Text(parts.name).foregroundStyle(kind == .secondary || kind == .danger ? PhoneTheme.accent : PhoneChoiceFace.words(kind))
        return Text("\(Text(parts.before))\(name)\(Text(parts.after))")
    }
    private var spoken: String {
        guard let pick else { return label }
        let parts = pick.words(button: label)
        return parts.before + parts.name + parts.after
    }

    var body: some View {
        PhoneMenuSplit(
            words: words, spoken: spoken, follows: follows, identifier: "card-action-\(id)", kind: kind, armed: armed, sending: sending,
            chevron: .init(label: PhoneMessages.cardReviewModelChevron(button: label), value: pick?.shown ?? PhoneMessages.recordModelMenuAuto(),
                           identifier: "review-model-\(id)"),
            chord: keys ? .init(words: PhoneMessages.commandCardsReviewModel(), key: "2") : nil,
            menu: PhoneReviewMenu(label: label, actionID: id, pick: pick, read: read, choose: choose), press: press)
    }
}

/// The menu's rows as UIKit draws them: Auto, then each level opening its Auto and its models. The levels are read from
/// the computer each time the menu opens.
struct PhoneReviewMenu: PhoneSplitMenu {
    let label: String
    let actionID: String
    let pick: PhoneReviewPick?
    let read: @MainActor () async throws -> PhoneJSON
    let choose: @MainActor (PhoneReviewPick?) -> Void

    var drawn: AnyHashable { [label, pick?.level, pick?.model, pick?.name] }
    var order: UIContextMenuConfiguration.ElementOrder { .automatic }

    func built(_ latest: @escaping @MainActor () -> (any PhoneSplitMenu)?) -> UIMenu {
        let live = Self(label: label, actionID: actionID, pick: pick, read: { try await (latest() as? Self)?.read() ?? .null },
                        choose: { (latest() as? Self)?.choose($0) })
        let levels = UIDeferredMenuElement.uncached { done in
            Task { @MainActor in done(await live.listed()) }
        }
        return UIMenu(title: PhoneMessages.cardReviewModelHead(button: label), children: [
            live.row(PhoneReviewModels.auto(pick)), UIMenu(options: .displayInline, children: [levels]),
        ])
    }

    private func listed() async -> [UIMenuElement] {
        let listing: PhoneReviewModels.Listing
        do { listing = PhoneReviewModels.listing(try await read(), actionID: actionID, pick: pick) }
        catch { listing = .unread(error.localizedDescription) }
        switch listing {
        case .unread(let why):
            let unread = UIAction(title: PhoneMessages.recordModelMenuUnread(), subtitle: why, attributes: .disabled) { _ in }
            unread.accessibilityIdentifier = "review-model-unread"
            return [unread]
        case .levels(let levels):
            return levels.map { level in
                let models = UIMenu(options: .displayInline, children: level.models.map(row))
                let menu = UIMenu(title: level.title, subtitle: level.chosenTitle, image: Self.bars(level.id),
                                  children: [row(level.auto)] + (level.models.isEmpty ? [] : [models]))
                menu.accessibilityIdentifier = "review-model-level-\(level.id)"
                return menu
            }
        }
    }

    private func row(_ row: PhoneReviewModels.Row) -> UIAction {
        // A tagged model that cannot take the run says both, its tag first.
        let under = row.detail.map { row.tagged ? "\(row.side ?? "")\n\($0)" : $0 } ?? row.side
        let action = UIAction(title: row.title, subtitle: under, attributes: row.enabled ? [] : .disabled,
                              state: row.chosen ? .on : .off) { _ in choose(row.pick) }
        action.accessibilityIdentifier = "review-model-\(row.id)"
        return action
    }

    /// A level's bars, in its color.
    private static func bars(_ level: String) -> UIImage? {
        let drawing = ImageRenderer(content: PhoneSlotBars(slot: level)
            .environment(\.colorScheme, UITraitCollection.current.userInterfaceStyle == .dark ? .dark : .light))
        drawing.scale = UITraitCollection.current.displayScale
        return drawing.uiImage?.withRenderingMode(.alwaysOriginal)
    }
}
