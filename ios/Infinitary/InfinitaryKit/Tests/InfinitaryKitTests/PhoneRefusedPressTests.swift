import Foundation
import Testing
@testable import InfinitaryKit

/// Outside issue #2901: a choice pressed on a question that is gone is refused, and what the press carried comes back with
/// the words saying why. The computer sends its newest cards before the refusal, so the list that retires the press
/// reaches the phone first. Android's `PhoneRefusedPressTest` holds the same.
@MainActor @Suite struct PhoneRefusedPressTests {
    private nonisolated static let refusal = "This card closed before your answer arrived, so the answer was not used."

    /// A first mate's computer that answers a choice with its newest cards and then a refusal; the sample home answers
    /// every read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        /// The cards it holds as the choice arrives.
        var newest: [PhoneJSON] = []
        private var pushes = 0
        init() { socket = home.connect() }

        func push(_ cards: [PhoneJSON]) throws {
            pushes += 1
            say(["t": "push", "seq": pushes, "channel": "inf:cards", "payload": try PhoneJSON.array(cards).foundation])
        }

        private func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if frame["channel"] as? String == PhoneCardRequest.act.rawValue {
                try push(newest)
                say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["refusal": PhoneRefusedPressTests.refusal]])
            } else { try await socket.send(message) }
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    /// What becomes of the first card between the phone drawing it and the press arriving.
    enum Since: CaseIterable { case gone, askedAnew, revised }

    @Test(arguments: Since.allCases, [false, true])
    func aRefusalGivesBackWhatThePressCarriedAndSaysWhy(since: Since, moving: Bool) async throws {
        let computer = Computer()
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        defer { session.stop() }
        let deadline = ContinuousClock.now + .seconds(20)
        func wait(until ready: () -> Bool) async throws {
            while !ready() {
                try #require(ContinuousClock.now < deadline, "The phone never read the cards")
                try await Task.sleep(for: .milliseconds(1))
            }
        }
        try await wait { session.readsCurrent && !session.cards.isEmpty }
        guard case .object(var fields)? = session.cards.first?.value else { Issue.record("The sample card is no object"); return }
        let rest = session.cards.dropFirst().map(\.value)
        // The sample's cards name no opening, which a first mate's computer always does.
        fields["lifecycleId"] = .string("life-early")
        fields["offerId"] = .string("offer-early")
        try computer.push([.object(fields)] + rest)
        try await wait { session.cards.first?.lifecycleID == "life-early" }
        let card = try #require(session.cards.first)
        fields["offerId"] = .string("offer-late")
        if since == .askedAnew { fields["lifecycleId"] = .string("life-late") }
        computer.newest = since == .gone ? Array(rest) : [.object(fields)] + rest

        let press = PhoneIntent.Kind.choose(card: card.id, lifecycle: card.lifecycleID, offer: card.offerID)
        var stood: [Bool] = []
        session.cardsMove(moving)
        await #expect(throws: (any Error).self) {
            try await session.change(press, .act, [.string(card.id), .string("late")]) { stood.append(session.stands(press)) }
        }
        #expect(stood == [since == .revised], "What the press carried came back once, to its own question only while that stands")
        #expect(session.changeNotice?.words == Self.refusal)
        #expect(session.changeNotice?.place == (since == .revised ? card.id : PhoneIntent.messagePlace))
    }

    private struct Example: Decodable {
        struct Press: Decodable { let answers: [PhoneJSON], questions: [PhoneJSON], notes: [PhoneJSON], words: String }
        let name: String, press: Press, reads: String
    }

    @Test func whatItCarriedReadsAsTheMacWritesIt() throws {
        let url = Bundle.module.url(forResource: "RefusedPress", withExtension: "json", subdirectory: "Fixtures")!
        for example in try JSONDecoder().decode([Example].self, from: Data(contentsOf: url)) {
            let press = example.press
            #expect(PhoneRefusedPress.message(answers: press.answers, questions: press.questions, notes: press.notes, words: press.words) == example.reads,
                    "\(example.name)")
        }
    }
}
