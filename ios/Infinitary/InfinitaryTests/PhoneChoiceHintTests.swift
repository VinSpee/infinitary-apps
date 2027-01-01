import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// The captain, on the plan that gave each choice its line: "we can have a tooltip per button that has what the "a line per
/// button" has". Each button of a card gives VoiceOver its own line as its hint, a card without lines gives none, and the
/// chevron of a button with a menu, which opens the menu and presses nothing, gives none either.
@MainActor
final class PhoneChoiceHintTests: XCTestCase {
    func testAReviewButtonHintsWhatFollowsItsPress() throws {
        let line = "Another model looks for problems in this plan."
        try verifyHint(line, press: "card-action-critique", chevron: "review-model-critique", on: PhoneReviewSplit(
            id: "critique", label: "Critique", follows: line, kind: .secondary, armed: false, sending: false, keys: false,
            pick: nil, read: { .null }, choose: { _ in }, press: {}
        ))
    }

    func testAPlansApprovalHintsWhatFollowsItsPress() throws {
        let line = "Files both parts. The second waits for the first to merge."
        try verifyHint(line, press: "card-action-approve", chevron: "build-menu-approve", on: PhoneBuildSplit(
            id: "approve", label: "Approve and build", follows: line, kind: .primary, armed: false, sending: false, keys: false,
            picks: nil, read: { .null }, choose: { _ in }, press: {}
        ))
    }

    private func verifyHint(_ line: String, press: String, chevron: String, on split: some View) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: split)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertEqual(button(press, in: window)?.accessibilityHint, line)
        XCTAssertNil(try XCTUnwrap(button(chevron, in: window)).accessibilityHint)
    }

    /// The shown Home draws a card a computer sent, read as VoiceOver reads it. The same card without lines draws the same
    /// buttons, whose pictures are kept beside each other.
    func testEachButtonOfAShownCardHintsItsOwnLine() async throws {
        let first = "The post goes out with the sunflowers. The bed photo stays saved.", second = "The post goes out with the beds."
        let lines: [String: [String: Any]] = [
            "sunflowers": ["follows": first], "beds": ["follows": second],
            "app-decline": ["follows": "As the computer words it.", "followsSaid": ["m": "cardFollowsDecline"]],
        ]
        let labels = [PhoneMessages.phoneSampleCardPhotoSunflowers(), PhoneMessages.phoneSampleCardPhotoBeds(), "Decline"]
        let lined = try await hints(of: labels, lines: lines, picture: "card-buttons-with-lines")
        XCTAssertEqual(lined, [first, second,
                               "Says no to every choice and closes this card. None of them starts; words you type say why."])
        let older = try await hints(of: labels, lines: [:], picture: "card-buttons-without-lines")
        XCTAssertEqual(older, ["", "", ""])
    }

    private func hints(of labels: [String], lines: [String: [String: Any]], picture: String) async throws -> [String] {
        // SwiftUI makes its accessibility elements only for a reader, which this switch says is there.
        let reader = try XCTUnwrap(AccessibilityReader(), "The simulator has no accessibility switch")
        reader.turn(on: true)
        defer { reader.turn(on: false) }
        let home = PhoneSampleHome()
        let session = ReadOnlySession(mac: home.mac, phone: nil, sampleHome: nil,
                                      dialer: { LinedSocket(home.connect(), lines: lines) })
        session.start()
        defer { session.stop() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack {
            PhoneWorkspace(session: session, tasks: nil as EmptyView?, composer: MessageComposer(session: session))
        })
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        var deadline = PhoneWaitDeadline(30)
        while true {
            let read = window.heard()
            let found = labels.compactMap { label in read.first { $0.label == label }?.hint }
            if found.count == labels.count {
                let kept = XCTAttachment(image: window.picture().image)
                kept.name = picture; kept.lifetime = .keepAlways; add(kept)
                return found
            }
            if deadline.expired() {
                XCTFail("Heard only: \(read.map(\.label))")
                return []
            }
            try await Task.sleep(for: .seconds(PhoneWaitDeadline.tick))
        }
    }

    private func button(_ identifier: String, in window: UIWindow) -> UIButton? {
        var waiting: [UIView] = [window]
        while let view = waiting.popLast() {
            if let button = view as? UIButton, button.accessibilityIdentifier == identifier { return button }
            waiting += view.subviews
        }
        return nil
    }
}

/// The sample computer's connection, whose photo card gains Decline and the lines a computer sends beside its buttons.
private final class LinedSocket: PhoneSocket, @unchecked Sendable {
    private let inner: PhoneSampleSocket
    private let lines: [String: [String: Any]]

    init(_ inner: PhoneSampleSocket, lines: [String: [String: Any]]) { self.inner = inner; self.lines = lines }

    func send(_ message: URLSessionWebSocketTask.Message) async throws { try await inner.send(message) }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        guard case .string(let text) = try await inner.receive() else { throw URLError(.cannotParseResponse) }
        let sent = try JSONSerialization.jsonObject(with: Data(text.utf8))
        return .string(String(decoding: try JSONSerialization.data(withJSONObject: lined(sent)), as: UTF8.self))
    }

    func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { inner.sendPing(pongReceiveHandler: pongReceiveHandler) }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { inner.cancel(with: closeCode, reason: reason) }
    var closeCode: URLSessionWebSocketTask.CloseCode { inner.closeCode }

    private func lined(_ value: Any) -> Any {
        if let list = value as? [Any] { return list.map(lined) }
        guard var record = value as? [String: Any] else { return value }
        if record["id"] as? String == "sample-photo", let actions = record["actions"] as? [[String: Any]] {
            record["actions"] = (actions + [["id": "app-decline", "label": "Decline"]]).map { action in
                action.merging(lines[action["id"] as? String ?? ""] ?? [:]) { $1 }
            }
            return record
        }
        return record.mapValues(lined)
    }
}
