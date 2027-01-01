import Foundation

/// A standing direction a card names, as the card's page hands it over on the captain's press (docs/knowledge.md,
/// "Directions a card names"): its id, its facts in the phone's language, its whole words, and where its link sits in the
/// body view, in points. Android's `PhoneCardDirection` reads the same message.
public struct PhoneCardDirection: Sendable, Equatable {
    /// The id as people read it, with its `d:`.
    public let id: String
    public let facts: String
    public let text: String
    public let box: CGRect

    public init?(_ payload: PhoneJSON) {
        let direction = payload["direction"], box = payload["box"]
        guard let id = direction["id"].text, id.hasPrefix("d:"), id.count > 2,
              let facts = direction["facts"].text, let text = direction["text"].text, !text.isEmpty,
              let top = box["top"].numeric, let bottom = box["bottom"].numeric,
              let left = box["left"].numeric, let right = box["right"].numeric else { return nil }
        self.id = id; self.facts = facts; self.text = text
        self.box = CGRect(x: left, y: top, width: max(1, right - left), height: max(1, bottom - top))
    }

    /// What the Knowledge panel's browser card opens on, as the desktop's `openKnowledgeDirection` sends it.
    public var opening: PhoneJSON {
        .object(["tab": .string("directions"), "direction": .string(String(id.dropFirst(2))), "focus": .string("inspector")])
    }

    /// The page's own read of the directions its card's body names, which needs no declaration of the card's.
    public static let ask = PhonePanelRequest.knowledgeRefs
    /// The pushes that read is asked again on.
    public static let pushes = PhonePanelRequest.readPushes["knowledge.refs"] ?? []
}
