import InfinitaryKit
import SwiftUI
import UIKit

/// What a split button opens, as UIKit draws it.
@MainActor protocol PhoneSplitMenu {
    /// Everything the menu shows before it opens; a new value builds it again.
    var drawn: AnyHashable { get }
    /// How the rows stand when the menu opens above its button: UIKit's automatic order can turn them upside down there.
    var order: UIContextMenuConfiguration.ElementOrder { get }
    /// Builds the menu. Its rows reach the card through `latest`, the menu as the card last drew it.
    func built(_ latest: @escaping @MainActor () -> (any PhoneSplitMenu)?) -> UIMenu
}

/// A card's button with a menu, the Mac's `MenuSplit`: one pill whose border wraps the words and a chevron, parted by a
/// hairline. A tap on the words presses the button; the chevron, and a long press on the words, open the menu.
/// `PhoneReviewSplit` picks a model, `PhoneBuildSplit` settings for the builds an approval files.
struct PhoneMenuSplit: View {
    struct Chevron {
        let label: String
        let value: String
        let identifier: String
    }
    /// The keyboard's ⌥⌘ key that opens the menu, and the words the iPad's key list names it by.
    struct Chord {
        let words: String
        let key: KeyEquivalent
    }

    let words: Text
    let spoken: String
    /// What follows the press, a screen reader's hint on the words' half.
    let follows: String?
    let identifier: String
    let kind: PhoneChoiceStyle.Kind
    let armed: Bool
    let sending: Bool
    let chevron: Chevron
    let chord: Chord?
    let menu: any PhoneSplitMenu
    let press: @MainActor () -> Void
    @State private var pressed = false
    @State private var opener = PhoneMenuPress.Handle()
    @Environment(\.isEnabled) private var enabled

    /// The chevron's drawn half, inside a touch area of 44 points.
    private static let chevronWidth: CGFloat = 34
    private static let hairlineInset: CGFloat = 8

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 6) {
                words
                if sending { ProgressView().controlSize(.mini) }
            }
            .padding(.leading, PhoneTheme.space4).padding(.trailing, PhoneTheme.space3).padding(.vertical, PhoneTheme.space2)
            Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold))
                .foregroundStyle(kind == .secondary ? PhoneTheme.secondary : PhoneChoiceFace.words(kind))
                .frame(width: Self.chevronWidth).frame(maxHeight: .infinity)
                .overlay(alignment: .leading) {
                    Rectangle().fill(kind == .primary ? PhoneTheme.onAccent.opacity(0.35) : PhoneTheme.line)
                        .frame(width: 1).padding(.vertical, Self.hairlineInset)
                }
        }
        .fixedSize(horizontal: false, vertical: true)
        .modifier(PhoneChoiceFace(kind: kind, armed: armed, pressed: pressed))
        .accessibilityHidden(true)
        .overlay {
            HStack(spacing: 0) {
                PhoneMenuPress(label: spoken, value: armed ? PhoneMessages.uiCallArmed() : sending ? PhoneMessages.phoneCommonSending() : nil,
                               hint: follows, identifier: identifier, menu: menu, press: press) { pressed = $0 }
                PhoneMenuPress(label: chevron.label, value: chevron.value, identifier: chevron.identifier, menu: menu, handle: opener) { _ in }
                    .frame(width: 44)
            }
        }
        .background {
            if let chord, enabled {
                Button(chord.words) { opener.open() }
                    .keyboardShortcut(chord.key, modifiers: [.command, .option]).hidden()
            }
        }
    }
}

/// One half of a split button's touch area, over its drawing: a UIKit button, whose menu opens at once or, with a `press`,
/// on a long press, which then never presses. UIKit's own menu, since SwiftUI rebuilds an open one with the views around
/// it (`PhoneCardPagerButton`).
struct PhoneMenuPress: UIViewRepresentable {
    /// Opens the menu from the keyboard.
    @MainActor final class Handle {
        fileprivate weak var button: Button?
        func open() { button?.performPrimaryAction() }
    }

    let label: String
    let value: String?
    var hint: String?
    let identifier: String
    let menu: any PhoneSplitMenu
    var press: (@MainActor () -> Void)?
    var handle: Handle?
    let highlighted: @MainActor (Bool) -> Void

    func makeUIView(context: Context) -> Button { Button() }

    func updateUIView(_ button: Button, context: Context) {
        handle?.button = button
        button.isEnabled = context.environment.isEnabled
        button.accessibilityIdentifier = identifier
        button.accessibilityLabel = label
        button.accessibilityValue = value
        button.accessibilityHint = hint
        button.press = press
        button.onHighlight = highlighted
        button.showsMenuAsPrimaryAction = press == nil
        button.show(menu)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView button: Button, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 44, height: 44))
    }

    final class Button: UIButton {
        var press: (@MainActor () -> Void)?
        var onHighlight: @MainActor (Bool) -> Void = { _ in }
        private var latest: (any PhoneSplitMenu)?
        private var drawn: AnyHashable?

        init() {
            super.init(frame: .zero)
            isPointerInteractionEnabled = true
            addAction(UIAction { [weak self] _ in self?.press?() }, for: .primaryActionTriggered)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { nil }

        override var isHighlighted: Bool {
            didSet { if isHighlighted != oldValue { onHighlight(isHighlighted) } }
        }

        /// Sets a new menu only when what it draws changes, so a redraw around an open menu leaves it open.
        func show(_ next: any PhoneSplitMenu) {
            latest = next
            guard drawn != next.drawn else { return }
            drawn = next.drawn
            preferredMenuElementOrder = next.order
            menu = next.built { [weak self] in self?.latest }
        }
    }
}
