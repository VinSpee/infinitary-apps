import InfinitaryKit
import SwiftUI
import UIKit

/// A ready plan card's approval with its settings menu, the Mac's `BuildSplit` (docs/ios.md, "The approval's settings
/// menu"). A pick starts nothing and the button's words stay as they are: the line above the buttons names the picks, and
/// the press carries them.
struct PhoneBuildSplit: View {
    let id: String
    let label: String
    /// What follows the press, a screen reader's hint on the button's own half.
    let follows: String?
    let kind: PhoneChoiceStyle.Kind
    let armed: Bool
    let sending: Bool
    /// Whether the keyboard's chord opens this button's menu.
    let keys: Bool
    let picks: PhoneBuildPicks?
    /// Reads what the menu lists, each time it opens.
    let read: @MainActor () async throws -> PhoneJSON
    let choose: @MainActor (PhoneBuildPicks.Change) -> Void
    let press: @MainActor () -> Void
    /// The clock reading the time picker opened at, while it is open.
    @State private var timing: String?

    var body: some View {
        PhoneMenuSplit(
            words: Text(label), spoken: label, follows: follows, identifier: "card-action-\(id)", kind: kind, armed: armed, sending: sending,
            chevron: .init(label: PhoneMessages.buildMenuChevron(button: label),
                           value: picks.map { PhoneFormats.list($0.words) } ?? PhoneMessages.buildMenuUsual(),
                           identifier: "build-menu-\(id)"),
            chord: keys ? .init(words: PhoneMessages.commandCardsBuildSettings(), key: "1") : nil,
            menu: PhoneBuildMenuRows(label: label, picks: picks, read: read, choose: choose) { timing = $0 }, press: press)
            .popover(isPresented: Binding { timing != nil } set: { if !$0 { timing = nil } }) {
                PhoneStartTime(time: timing ?? PhoneBuildMenu.firstTime) { time in
                    timing = nil
                    if let time { choose(.start(.init(time: time, zone: TimeZone.current.identifier))) }
                }
            }
    }
}

/// The picks above the buttons, in the rows' order, each whole on its own.
struct PhoneBuildPicksLine: View {
    let picks: PhoneBuildPicks

    var body: some View {
        PhoneChoiceRow {
            ForEach(picks.words, id: \.self) { words in
                Text(words).font(PhoneFont.caption).foregroundStyle(PhoneTheme.accent)
                    .padding(.leading, 4)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(PhoneFormats.list(picks.words))
        .accessibilityIdentifier("card-build-picks")
    }
}

/// The menu's rows as UIKit draws them: Usual settings, then each setting under its value now, opening its choices. The
/// rows are read from the computer each time the menu opens.
struct PhoneBuildMenuRows: PhoneSplitMenu {
    let label: String
    let picks: PhoneBuildPicks?
    let read: @MainActor () async throws -> PhoneJSON
    let choose: @MainActor (PhoneBuildPicks.Change) -> Void
    /// Opens the time picker at a clock reading.
    let askTime: @MainActor (String) -> Void

    var drawn: AnyHashable { [AnyHashable(label), AnyHashable(picks)] }
    var order: UIContextMenuConfiguration.ElementOrder { .fixed }

    func built(_ latest: @escaping @MainActor () -> (any PhoneSplitMenu)?) -> UIMenu {
        let live = Self(label: label, picks: picks, read: { try await (latest() as? Self)?.read() ?? .null },
                        choose: { (latest() as? Self)?.choose($0) }, askTime: { (latest() as? Self)?.askTime($0) })
        let rows = UIDeferredMenuElement.uncached { done in
            Task { @MainActor in done(await live.listed()) }
        }
        let usual = UIAction(title: PhoneMessages.buildMenuUsual(), state: picks == nil ? .on : .off) { _ in live.choose(.usual) }
        usual.accessibilityIdentifier = "build-menu-usual"
        return UIMenu(title: PhoneMessages.buildMenuHead(button: label), children: [usual, UIMenu(options: .displayInline, children: [rows])])
    }

    private func listed() async -> [UIMenuElement] {
        let listing: PhoneBuildMenu.Listing
        do { listing = PhoneBuildMenu.listing(try await read(), picks: picks) }
        catch { listing = .unread(error.localizedDescription) }
        switch listing {
        case .unread(let why):
            let unread = UIAction(title: PhoneMessages.buildMenuUnread(), subtitle: why, attributes: .disabled) { _ in }
            unread.accessibilityIdentifier = "build-menu-unread"
            return [unread]
        case .rows(let rows):
            return rows.map { row in
                let menu = UIMenu(title: row.title, subtitle: row.value, children: row.choices.map(choice))
                menu.accessibilityIdentifier = "build-menu-row-\(row.id)"
                return menu
            }
        }
    }

    private func choice(_ choice: PhoneBuildMenu.Choice) -> UIAction {
        let under = [choice.side, choice.detail].compactMap { $0 }.joined(separator: "\n")
        let action = UIAction(title: choice.title, subtitle: under.isEmpty ? nil : under, attributes: choice.enabled ? [] : .disabled,
                              state: choice.chosen ? .on : .off) { _ in
            switch choice.does {
            case .picks(let change): choose(change)
            case .asksTime(let time): askTime(time)
            }
        }
        action.accessibilityIdentifier = "build-menu-\(choice.id)"
        return action
    }
}

/// The Start row's time on the system's own picker; turning it changes nothing until Set.
struct PhoneStartTime: View {
    /// The clock reading picked, or nil to leave the time as it was.
    let done: (String?) -> Void
    @State private var picked: Date
    @State private var height: CGFloat = 320

    init(time: String, done: @escaping (String?) -> Void) {
        self.done = done
        _picked = State(initialValue: PhoneFormats.clockDate(time) ?? .init(timeIntervalSince1970: 0))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            Text(PhoneMessages.buildMenuStartTime()).font(PhoneFont.headline).foregroundStyle(PhoneTheme.text)
                .accessibilityAddTraits(.isHeader)
            DatePicker(PhoneMessages.buildMenuStartTime(), selection: $picked, displayedComponents: .hourAndMinute)
                .datePickerStyle(.wheel).labelsHidden().frame(maxWidth: .infinity)
                // A clock reading is no moment: read in one fixed zone, no reading falls in an hour the clocks skip.
                .environment(\.timeZone, .gmt)
                .accessibilityIdentifier("build-start-time")
            PhoneChoiceRow {
                Button(PhoneMessages.phoneCommonCancel()) { done(nil) }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("build-start-cancel")
                Button(PhoneMessages.buildMenuSet()) { done(PhoneFormats.clockReading(of: picked)) }
                    .buttonStyle(PhoneChoiceStyle(.primary)).keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("build-start-set")
            }
        }
        .padding(PhoneTheme.space4).frame(minWidth: 300)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .presentationDetents([.height(height)]).presentationDragIndicator(.visible).phoneSheetSurface()
    }
}
