import Foundation
import Testing
@testable import InfinitaryKit

/// Outside issue #2904 and its approved plan: a press that closes a card waits 4 seconds with Undo before it is sent. The
/// cases are the desktop's own, `Fixtures/PressWait.json` (primitives/predicted-changes.md, "The wait before a send").
struct PhonePressWaitTests {
    /// The cases a phone has no such event for: nothing rests on Undo with a finger, and a phone's window that shows
    /// nothing of the first mate any more either leaves the front or loses its computer, which are cases of their own.
    static let notOnAPhone: Set<String> = [
        "the time stands still while the pointer or the focus is on Undo",
        "resting on Undo twice stops the time once",
        "a card that changes while Undo is rested on drops the press",
        "closing the window sends a press Undo is rested on",
        "a window that shows nothing any more forgets the press",
    ]

    private static func fixture() throws -> PhoneJSON {
        let url = try #require(Bundle.module.url(forResource: "PressWait", withExtension: "json", subdirectory: "Fixtures"))
        return try PhoneJSON.read(JSONSerialization.jsonObject(with: Data(contentsOf: url)))
    }

    private static func version(_ card: PhoneJSON) -> PhoneSwipeCardVersion {
        PhoneSwipeCardVersion(cardID: card["id"].text ?? "", offerID: card["offer"].text, lifecycleID: card["lifecycle"].text, ended: card["ended"].flag)
    }

    @Test func everySharedCaseSendsWhatTheDesktopSends() throws {
        let fixture = try Self.fixture()
        #expect(fixture["waitMs"].numeric == PhoneSwipeDecideMotion.undoHoldSeconds * 1000)
        var skipped: Set<String> = [], played = 0
        for shared in fixture["cases"].list {
            let name = shared["name"].text ?? ""
            if Self.notOnAPhone.contains(name) { skipped.insert(name); continue }
            played += 1
            var hold = PhoneSwipeHold<String>()
            var rings: (token: UInt64, at: Double)?
            for step in shared["steps"].list {
                let at = step["at"].numeric ?? 0
                var out: [String] = []
                func take(_ effect: PhoneSwipeHold<String>.Effect) {
                    switch effect {
                    case .none: break
                    case .send(let entry): out.append("send \(entry.payload)")
                    case .undone(let entry): out.append("back \(entry.payload)")
                    case .dropped(let entry, let why): out.append("drop \(entry.payload) \(why.rawValue)")
                    }
                }
                switch step["do"].text {
                case "press":
                    let press = step["press"].text ?? "", version = Self.version(step["card"])
                    if hold.holds(version.cardID) {
                        take(hold.hold(version: version, label: press, payload: press).effect)
                    } else if step["waits"].flag {
                        let held = hold.hold(version: version, label: press, payload: press)
                        rings = (held.token, at + PhoneSwipeDecideMotion.undoHoldSeconds * 1000)
                        take(held.effect)
                    } else {
                        take(hold.flush())
                        out.append("send \(press)")
                    }
                case "time": if let rings, at >= rings.at { take(hold.timerFired(token: rings.token)) }
                case "undo": take(hold.undo())
                case "cards": take(hold.stackChanged(step["cards"].list.map(Self.version)))
                case "unreachable": take(hold.reachChanged(canChange: false))
                case "leave": take(hold.flush())
                // Only the case with nothing waiting reaches a rest here.
                case "rest": #expect(hold.current == nil, "\(name): a phone has no rest on Undo")
                default: Issue.record("\(name): unknown step \(step["do"].text ?? "")")
                }
                let expected = step["out"].list.map { [$0["do"].text, $0["press"].text, $0["why"].text].compactMap { $0 }.joined(separator: " ") }
                #expect(out == expected, "\(name), at \(at)")
            }
        }
        #expect(skipped == Self.notOnAPhone)
        #expect(played == fixture["cases"].list.count - Self.notOnAPhone.count && played > 0)
    }

    @Test func theSameChoicesWaitAsOnTheDesktop() throws {
        let choices = try Self.fixture()["choices"].list
        #expect(!choices.isEmpty)
        for choice in choices {
            // A button in the card's body never reaches the footer's rule: the page sends it itself.
            guard choice["source"].text == "chrome" else {
                #expect(!choice["waits"].flag)
                continue
            }
            guard case .object(var fields) = choice["card"] else { throw CocoaError(.coderInvalidValue) }
            fields["id"] = .string("card-1"); fields["title"] = .string("Harbour notice")
            fields["author"] = .string("crewmate"); fields["body"] = .string("<p>The notice is ready.</p>")
            let card = try PhoneCard(.object(fields))
            let action = try #require(card.actions.first { $0["id"].text == choice["action"].text })
            #expect(PhoneSwipeDecision.waits(action, on: card) == choice["waits"].flag, "\(choice["name"].text ?? "")")
        }
    }
}
