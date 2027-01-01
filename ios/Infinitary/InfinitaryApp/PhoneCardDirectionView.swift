import InfinitaryKit
import SwiftUI

/// A standing direction's words beside the link that named it in a card's body (docs/knowledge.md, "Directions a card
/// names"), the desktop summary's head over its whole words, which scroll once they are taller than the room.
private struct PhoneCardDirectionView: View {
    let direction: PhoneCardDirection
    /// Opens it in Knowledge; nil where the computer serves no Knowledge panel.
    let open: (() -> Void)?
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: direction.id).font(PhoneFont.mono).foregroundStyle(PhoneTheme.muted)
                    .accessibilityIdentifier("card-direction-id")
                Text(direction.facts).font(PhoneFont.caption).foregroundStyle(PhoneTheme.muted)
                    .accessibilityIdentifier("card-direction-facts")
            }.fixedSize(horizontal: false, vertical: true)
            ScrollView {
                Text(verbatim: direction.text).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("card-direction-words")
            }.scrollBounceBehavior(.basedOnSize)
            if let open {
                Button(PhoneMessages.phoneCardDirectionOpen(), action: open).buttonStyle(PhoneChoiceStyle(.secondary))
                    .keyboardShortcut(.defaultAction).accessibilityIdentifier("card-direction-open")
            }
        }
        .padding(PhoneTheme.space4).frame(width: 320, alignment: .leading)
        .background(Button(PhoneMessages.phoneCommonClose(), action: close).keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true))
        .presentationCompactAdaptation(.popover)
        .presentationBackground(PhoneTheme.panel)
    }
}

private struct PhoneCardDirectionPopover: ViewModifier {
    @Bindable var host: CardWebHost
    let shown: Bool
    let opens: Bool
    @Environment(PhonePanelsModel.self) private var panels: PhonePanelsModel?

    func body(content: Content) -> some View {
        // No arrow edge: the system picks the side of the link with room, on iPad also its left or right.
        content.popover(isPresented: Binding(get: { shown && host.direction != nil }, set: { if !$0 { host.direction = nil } }),
                        attachmentAnchor: .rect(.rect(host.direction?.box ?? .zero))) {
            if let direction = host.direction {
                PhoneCardDirectionView(direction: direction, open: opens && panels?.opensDirections == true ? {
                    host.direction = nil
                    panels?.open(direction)
                } : nil, close: { host.direction = nil })
            }
        }
        // A card that leaves the front never brings the words back by itself.
        .onChange(of: shown) { _, shown in if !shown { host.direction = nil } }
    }
}

extension View {
    /// Shows the direction whose link the captain pressed in `host`'s body, beside that link; `opens` offers it in Knowledge.
    func phoneCardDirection(_ host: CardWebHost, shown: Bool, opens: Bool) -> some View {
        modifier(PhoneCardDirectionPopover(host: host, shown: shown, opens: opens))
    }
}
