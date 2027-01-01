import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// The captain, on the small message box beside a card's pager: "there's too little space to click the first mate input
/// and it's very easy to fat finger it", so "we should remove interrupt from this state"; and once the box is tapped open,
/// "it should be the left-most button in the right hand side". Android's `InterruptScreensTest` holds the same.
@MainActor final class PhoneInterruptPlaceTests: XCTestCase {
    func testTheSmallBoxShowsNoInterruptUntilItOpens() async throws {
        let reader = try XCTUnwrap(AccessibilityReader(), "The simulator has no accessibility switch")
        reader.turn(on: true)
        defer { reader.turn(on: false) }
        for (look, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
            let computer = WorkingComputer()
            let session = ReadOnlySession(mac: computer.home.mac, phone: nil, sampleHome: nil, dialer: { computer })
            session.start()
            defer { session.stop() }
            try await until("the computer in reach") { session.contact == "in-reach" && session.board != nil }
            computer.startTurn()

            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            // An upright iPhone's room, on every device the test runs on.
            window.traitOverrides.horizontalSizeClass = .compact
            window.traitOverrides.verticalSizeClass = .regular
            window.overrideUserInterfaceStyle = style
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            var context: PhoneMessageContext?
            window.rootViewController = UIHostingController(rootView: NavigationStack {
                PhoneWorkspace(session: session, tasks: nil as EmptyView?, composer: ToldBox(session: session) { context = $0 })
            })
            window.makeKeyAndVisible()
            defer { window.isHidden = true; window.rootViewController = nil }

            func place(_ label: String) -> CGRect? { window.heard().first { $0.label == label }?.frame }
            let interrupt = PhoneMessages.commandFirstmateInterrupt(), call = PhoneMessages.phoneCallStart()
            try await until("the small box beside the pager, its turn running") {
                context?.besideRow == true && session.firstmateTurn?.offered == true && place(call) != nil
            }
            try await keep(window, "interrupt-small-box-\(look)")
            XCTAssertNil(place(interrupt), "The small box leaves its room to the words")

            // A tap on the words focuses the box and brings the keyboard.
            let box = try XCTUnwrap(context)
            box.focusComposer = true
            try await until("the open box") { box.composerFocused }
            box.keyboardUp = true
            try await until("the open box's buttons") { place(interrupt) != nil && place(PhoneMessages.phoneHideKeyboard()) != nil }
            try await keep(window, "interrupt-open-box-\(look)")
            let buttons = try [interrupt, PhoneMessages.phoneHideKeyboard(), call].map { try XCTUnwrap(place($0), $0) }
            XCTAssertEqual(buttons.map(\.midX), buttons.map(\.midX).sorted(), "Interrupt comes first of the buttons after the words")
            XCTAssertLessThanOrEqual(try XCTUnwrap(words(in: window)).maxX, buttons[0].minX + 0.5, "The words end where Interrupt starts")
        }
    }

    /// The focused field's frame on the screen.
    private func words(in window: UIWindow) -> CGRect? {
        var waiting: [UIView] = [window]
        while let view = waiting.popLast() {
            if let field = view as? UITextView, field.isFirstResponder { return field.convert(field.bounds, to: nil) }
            waiting += view.subviews
        }
        return nil
    }

    /// Keeps the window's picture once two in a row match, so none catches the box on its way open.
    private func keep(_ window: UIWindow, _ name: String) async throws {
        var last: Data?, shown = window.picture().image
        try await until("the window still") {
            shown = window.picture().image
            let drawn = shown.pngData()
            defer { last = drawn }
            return drawn == last
        }
        let kept = XCTAttachment(image: shown)
        kept.name = name; kept.lifetime = .keepAlways; add(kept)
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        var deadline = PhoneWaitDeadline(30)
        while !done() {
            if deadline.expired() { throw PhoneError.refused("Never saw: \(what)") }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }
}

/// The shipped message box, which tells the test the context Home gives it.
private struct ToldBox: View {
    let session: ReadOnlySession
    let tell: (PhoneMessageContext) -> Void
    @Environment(PhoneMessageContext.self) private var context

    var body: some View { MessageComposer(session: session).onAppear { tell(context) } }
}

/// The sample computer with calls on, whose first mate starts a turn when told to.
private final class WorkingComputer: PhoneSocket, @unchecked Sendable {
    let home = PhoneSampleHome()
    private let socket: PhoneSampleSocket

    init() { socket = home.connect() }

    func startTurn() {
        say(["t": "push", "seq": 1, "channel": PhoneContract.firstmateTurn, "payload": ["turn": ["id": "turn-7", "offered": true]]])
    }

    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        guard case .string(let text) = message,
              let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
        if frame["t"] as? String == "hello" {
            say(["t": "welcome", "epoch": "sample", "seq": 0, "catchUp": "reload", "access": "full", "name": home.mac.name,
                 "protocolVersion": PhoneContract.version, "changes": [PhoneContract.callsOffered]])
        } else if frame["channel"] as? String == PhoneRequest.callShown.rawValue {
            say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["shown": true]])
        } else {
            try await socket.send(message)
        }
    }

    private func say(_ frame: [String: Any]) {
        socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
    }

    func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
    var closeCode: URLSessionWebSocketTask.CloseCode { socket.closeCode }
}
