import WebKit
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// A press in a card or a panel that meets one of the app's own calls to its page still counts (docs/ios.md, "Cards on the
/// phone"): a Return on a card's link that met the two-second ping once opened nothing. Each test makes a person's press,
/// lets a call to the page end, and only then has the page send what waits for a press.
@MainActor final class PagePressesTests: XCTestCase {
    private let heard = Heard()
    private var window: UIWindow!
    private var view: WKWebView!

    override func tearDown() async throws { window?.isHidden = true; window = nil; view = nil }

    /// A past card's body may not use the camera, so nothing but the card's own page asks for its presses.
    func testAPressInAPastCardOutlastsACallToItsPage() async throws {
        let card = PhoneCard(trusted: .object([
            "id": .string("harbour"), "title": .string("Harbour notice"), "author": .string("crewmate"), "actions": .array([]),
            "ending": .string("done"),
            "body": .string("<p id=\"tune\" contenteditable>Low </p><button id=\"say\" data-inf-draft=\"Read the tide table\">Ask</button>"),
        ]))
        let host = CardWebHost(card: card, session: try session(), fill: .array([]))
        XCTAssertNil(host.capture, "A past card's body has no capture")
        var drafts: [String] = []
        host.onDraft = { drafts.append($0) }
        show(host.makeView(theme: "light", colorTheme: nil))
        defer { host.close() }
        // A body takes presses only once its view is as tall as it drew, as the card's column makes it.
        try await wait("The body never showed") { view.frame.size.height = host.height; return host.cardReady }

        try await press()
        try await later("document.getElementById('say').click()")
        try await wait("The press sent nothing") { !drafts.isEmpty }
        XCTAssertEqual(drafts, ["Read the tide table"])
    }

    func testAPressInAPanelOutlastsACallToItsPage() async throws {
        let file = { (code: String) in PhonePanelFile(data: Data(code.utf8), integrity: PhonePanelFile.pin(Data(code.utf8))) }
        let files = PhonePanelFiles(builtFor: "test", files: ["panel.mjs": file("export default () => null;")])
        let library = PhonePanelLibrary(version: "test", files: ["boot.mjs": file("""
        const field = document.createElement("input");
        field.id = "tune";
        document.body.append(field);
        """)])
        let panel = try JSONDecoder().decode(PhonePanel.self, from: JSONSerialization.data(withJSONObject: [
            "id": "tides", "source": "app", "title": "Tides", "placement": ["x": "left", "y": "top"], "order": 0,
            "size": "content", "present": true, "ownPresence": false, "moves": false, "reads": [String](), "sql": [String](),
            "cardViews": ["tide"], "frame": ["version": "0123456789abcdef"],
        ] as [String: Any]))
        let host = PanelWebHost(panel: panel, session: try session(), collapsed: false,
                                appFiles: { _, _ throws(PhonePanelFailure) in files }, library: { _ throws(PhonePanelFailure) in library })
        var drafts: [String?] = [], cards: [String?] = []
        host.onPoint = { drafts.append($0["text"].text); return true }
        host.onCards = { asked throws(PhoneRequestError) in cards.append(asked["op"].text); return .bool(true) }
        show(host.makeView(theme: "light", colorTheme: nil))
        defer { host.close() }
        host.setState(collapsed: false, shown: true, active: true)
        try await wait("The panel never drew") { host.stand == .drawn }
        try await focus()

        // A card put up with no press waits for the app's answer about one, and its close still comes after it.
        try await later("inf.action('cards.emit', { id: 'low', title: 'Low tide', view: 'tide' }); inf.action('cards.close', { id: 'low' })")
        try await wait("The panel's card asks never came") { cards.count == 2 }
        XCTAssertEqual(cards, ["emit", "close"])

        let draft = "inf.action('point.draft', { text: 'Read the tide table' }).then((went) => webkit.messageHandlers.frame.postMessage(String(went)))"
        try await later(draft)
        try await wait("The panel heard no answer") { !heard.answers.isEmpty }
        XCTAssertEqual(heard.answers, ["false"], "Nobody pressed yet")
        XCTAssertEqual(drafts, [], "Nobody pressed yet")

        try await press()
        try await later(draft)
        try await wait("The press sent nothing") { !drafts.isEmpty }
        XCTAssertEqual(drafts, ["Read the tide table"])
    }

    private func session() throws -> ReadOnlySession {
        ReadOnlySession(mac: JoinedMac(addresses: [], pin: "page-presses", deviceID: "page-presses", name: "Mac"),
                        phone: try PhoneIdentity.loadOrCreate())
    }

    /// Puts the page in a window, which loads it, and learns its frame, where the person's words go.
    private func show(_ made: WKWebView) {
        view = made
        let content = made.configuration.userContentController
        content.addUserScript(WKUserScript(source: "if (window !== top) webkit.messageHandlers.frame.postMessage(null)",
                                           injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .page))
        content.add(heard, name: "frame")
        made.frame = CGRect(x: 0, y: 0, width: 320, height: 320)
        window = UIWindow(windowScene: UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!)
        window.rootViewController = UIViewController()
        window.rootViewController?.view.addSubview(made)
        window.makeKeyAndVisible()
    }

    private func focus() async throws {
        try await wait("The page never drew its field") { try await read("return document.getElementById('tune') ? 'yes' : null") != nil }
        view.becomeFirstResponder()
        _ = try await read("document.getElementById('tune').focus()")
        try await wait("The page never took the focus") { try await read("return document.hasFocus() ? 'yes' : null") != nil }
    }

    /// A person's words, put in through the view's text input as dictation puts them in.
    private func press() async throws {
        try await focus()
        let before = try await words()
        try XCTUnwrap(view.scrollView.subviews.compactMap { $0 as? any UIKeyInput }.first, "WebKit's own text input").insertText("tide")
        try await wait("The words never reached the field") { try await words() != before }
    }

    private func words() async throws -> String? {
        try await read("const field = document.getElementById('tune'); return field.value ?? field.textContent")
    }

    /// Runs `code` in the frame once a call to the page above it, as the app's ping is, has come and gone. Nothing may be
    /// read from the frame until then: a call into the frame leaves the page above it holding an activation.
    private func later(_ code: String) async throws {
        _ = try await read("setTimeout(() => { \(code) }, 300)")
        _ = try await view.evaluateJavaScript("1")
    }

    private func read(_ code: String) async throws -> String? {
        try await view.callAsyncJavaScript(code, arguments: [:], in: heard.frame, contentWorld: .page) as? String
    }

    private func wait(_ failure: String, until met: () async throws -> Bool) async throws {
        var deadline = PhoneWaitDeadline(20)
        while try await !met() {
            if deadline.expired() { XCTFail(failure); throw CancellationError() }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    private final class Heard: NSObject, WKScriptMessageHandler {
        var frame: WKFrameInfo?
        var answers: [String] = []
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if let answer = message.body as? String { answers.append(answer) } else { frame = message.frameInfo }
        }
    }
}
