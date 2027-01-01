import InfinitaryKit
import SwiftUI

/// Under a shared item of Mine: what changed in either copy since both were last level, opened in place in the words of
/// the tasks and commits that did it (docs/listing-share.md, "Linked copies"). It never draws what is in a file.
struct PhoneCommunityCopy: View {
    let row: PhoneCommunityPage.Row
    let copy: PhoneCommunityPage.Copy
    let open: Bool
    let enabled: Bool
    let ring: PhoneStopRing
    let act: (Act) -> Void

    /// What a person does here, by touch or by key.
    enum Act {
        case toggle(PhoneCommunityPage.Row)
        case press(PhoneCommunityPage.Row, PhoneCommunityPage.Press)
        case page(String)
        case task(PhoneCommunityPage.Copy.Change.Task)
    }

    private typealias Change = PhoneCommunityPage.Copy.Change
    private typealias Side = PhoneCommunityPage.Copy.Side

    private static func stop(_ row: PhoneCommunityPage.Row, _ part: String) -> String { "community-\(part)-\(row.id)" }
    private static func part(_ kind: String, _ side: Side, _ index: Int) -> String { "\(kind)-\(side.id)-\(index)" }

    /// The keys walk the controls in the order they are drawn.
    static func stops(_ row: PhoneCommunityPage.Row, open: Bool, act: @escaping (Act) -> Void) -> [PhoneStop] {
        guard let copy = row.copy else { return [] }
        var stops: [PhoneStop] = []
        if copy.changed != nil { stops.append(PhoneStop(id: stop(row, "changed"), press: { act(.toggle(row)) })) }
        if let keep = copy.keep { stops.append(PhoneStop(id: PhoneCommunityView.stop(row, keep), press: { act(.press(row, keep)) })) }
        for side in open ? copy.changed?.sides ?? [] : [] {
            for (index, change) in side.changes.enumerated() {
                if let link = change.link { stops.append(PhoneStop(id: stop(row, part("commit", side, index)), press: { act(.page(link.url)) })) }
                if let task = change.task { stops.append(PhoneStop(id: stop(row, part("task", side, index)), press: { act(.task(task)) })) }
            }
        }
        if let proposed = copy.proposed { stops.append(PhoneStop(id: stop(row, "proposed"), press: { act(.page(proposed.url)) })) }
        return stops
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let notes = copy.notes {
                PhoneFlowRow(spacing: PhoneTheme.space2, wrapOversize: true) {
                    ForEach(notes, id: \.self) { quiet($0) }
                }
                .accessibilityElement(children: .combine).accessibilityIdentifier(Self.stop(row, "notes"))
            }
            if copy.changed != nil || copy.keep != nil {
                PhoneFlowRow(spacing: PhoneTheme.space3, wrapOversize: true) {
                    if let changed = copy.changed { toggle(changed) }
                    if let keep = copy.keep { self.keep(keep) }
                }
            }
            if open, let changed = copy.changed {
                VStack(alignment: .leading, spacing: PhoneTheme.space4) { ForEach(changed.sides) { side($0) } }
                    .padding(.vertical, PhoneTheme.space2)
                    .accessibilityElement(children: .contain).accessibilityIdentifier(Self.stop(row, "told"))
            }
            if let proposed = copy.proposed {
                link(proposed.label, spoken: proposed.label, id: Self.stop(row, "proposed")) { act(.page(proposed.url)) }
            }
        }
    }

    private func toggle(_ changed: PhoneCommunityPage.Copy.Changed) -> some View {
        let id = Self.stop(row, "changed")
        return Button { act(.toggle(row)) } label: {
            HStack(spacing: PhoneTheme.space2) {
                Text(changed.label).font(PhoneFont.callout)
                Image(systemName: open ? "chevron.up" : "chevron.down").font(PhoneFont.micro).accessibilityHidden(true)
            }
            .foregroundStyle(PhoneTheme.text).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(changed.name)
        .accessibilityValue(open ? PhoneMessages.phoneTasksGroupExpanded() : PhoneMessages.phoneTasksGroupCollapsed())
        .accessibilityIdentifier(id).phoneStop(id, ring, outset: 4)
    }

    private func keep(_ press: PhoneCommunityPage.Press) -> some View {
        let id = PhoneCommunityView.stop(row, press)
        return Button(press.label) { act(.press(row, press)) }.buttonStyle(PhoneChoiceStyle(.secondary)).disabled(!enabled)
            .accessibilityLabel(press.name).accessibilityIdentifier(id).phoneStop(id, ring, outset: 4)
    }

    private func side(_ side: Side) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if let title = side.title {
                Text(title).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).accessibilityAddTraits(.isHeader)
            }
            if let none = side.none { quiet(none) }
            ForEach(Array(side.changes.enumerated()), id: \.offset) { index, change in self.change(change, side, index) }
            if let more = side.more { quiet(more) }
            quiet(side.files)
        }
    }

    private func change(_ change: Change, _ side: Side, _ index: Int) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(change.words).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text).fixedSize(horizontal: false, vertical: true)
            PhoneFlowRow(spacing: PhoneTheme.space3, wrapOversize: true) {
                quiet(change.day)
                if let by = change.by { quiet(by) }
                if let commit = change.link {
                    link(commit.label, spoken: commit.name, id: Self.stop(row, Self.part("commit", side, index))) { act(.page(commit.url)) }
                }
                if let task = change.task {
                    link(task.key, spoken: task.name, id: Self.stop(row, Self.part("task", side, index))) { act(.task(task)) }
                }
            }
        }
    }

    private func quiet(_ words: String) -> some View {
        Text(words).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func link(_ words: String, spoken: String, id: String, press: @escaping () -> Void) -> some View {
        Button(action: press) {
            Text(words).font(PhoneFont.caption).foregroundStyle(PhoneTheme.accent).multilineTextAlignment(.leading)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(.isLink).accessibilityRemoveTraits(.isButton)
        .accessibilityLabel(spoken).accessibilityIdentifier(id).phoneStop(id, ring, outset: 4)
    }
}

/// Which of the person's items a listing is, chosen from every item it may be and none of them.
struct PhoneCommunityPicker: View {
    let row: PhoneCommunityPage.Row
    let pick: PhoneCommunityPage.Pick
    let enabled: Bool
    let ring: PhoneStopRing
    @Binding var asking: Bool
    let press: (PhoneCommunityPage.Press) -> Void

    static func stop(_ row: PhoneCommunityPage.Row) -> String { "community-pick-\(row.id)" }

    var body: some View {
        Button { asking = true } label: {
            HStack(spacing: PhoneTheme.space2) {
                Text(pick.shown)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small).accessibilityHidden(true)
            }
        }
        .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(!enabled)
        .accessibilityLabel(pick.name).accessibilityValue(pick.shown)
        .accessibilityIdentifier(Self.stop(row)).phoneStop(Self.stop(row), ring, outset: 4)
        .confirmationDialog(pick.name, isPresented: $asking, titleVisibility: .visible) {
            // The one that stands is already said on the button.
            ForEach(pick.choices.filter { !$0.chosen }) { choice in Button(choice.label) { press(choice.press) } }
        }
    }
}
