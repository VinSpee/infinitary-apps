import Foundation
import Testing
@testable import InfinitaryKit

/// A standing direction a card names, pressed on its link (docs/knowledge.md, "Directions a card names"): the phone shows
/// the words its card's page hands over and opens Knowledge on that id, and refuses a message that names none, as
/// Android's PhoneCardDirectionTest reads it.
@Suite struct PhoneCardDirectionTests {
    private func message(_ changes: (inout [String: Any]) -> Void = { _ in }) throws -> PhoneJSON {
        var fields: [String: Any] = [
            "type": "direction",
            "direction": ["id": "d:d-harbor1", "facts": "Everywhere\u{2003}Instruction\u{2003}Revision 1", "text": "Ask me first.\nA fix may go."],
            "box": ["top": 40, "bottom": 58.5, "left": 12, "right": 92],
        ]
        changes(&fields)
        return try JSONDecoder().decode(PhoneJSON.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    @Test func aPressedLinkCarriesItsWordsItsPlaceAndWhereItOpens() throws {
        let direction = try #require(PhoneCardDirection(message()))
        #expect(direction.id == "d:d-harbor1")
        #expect(direction.facts == "Everywhere\u{2003}Instruction\u{2003}Revision 1")
        #expect(direction.text == "Ask me first.\nA fix may go.")
        #expect(direction.box == CGRect(x: 12, y: 40, width: 80, height: 18.5))
        #expect(direction.opening == .object(["tab": .string("directions"), "direction": .string("d-harbor1"), "focus": .string("inspector")]))
    }

    @Test func aMessageWithNoDirectionWordsOrPlaceIsRefused() throws {
        let broken: [(inout [String: Any]) -> Void] = [
            { $0["direction"] = nil },
            { $0["direction"] = ["id": "f-abc123", "facts": "", "text": "A finding."] },
            { $0["direction"] = ["id": "d:", "facts": "", "text": "No id."] },
            { $0["direction"] = ["id": "d:d-harbor1", "facts": "Everywhere", "text": ""] },
            { $0["box"] = nil },
            { $0["box"] = ["top": 40, "bottom": 58, "left": 12] },
        ]
        for (at, change) in broken.enumerated() { #expect(PhoneCardDirection(try message(change)) == nil, "case \(at)") }
    }

    /// The page reads which directions a body names with no declaration of the card's, on this one read, and asks again
    /// when knowledge changes.
    @Test func thePagesOwnReadIsOneTheCardsScriptCannotAsk() {
        #expect(PhoneCardDirection.ask.rawValue == "inf:knowledge:refs")
        #expect(!PhonePanelRequest.cardReads.contains(PhoneCardDirection.ask))
        #expect(PhoneCardDirection.pushes == ["inf:event"])
    }
}
