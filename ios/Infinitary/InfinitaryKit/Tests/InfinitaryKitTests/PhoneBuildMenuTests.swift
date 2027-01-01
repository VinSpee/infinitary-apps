import Foundation
import Testing
@testable import InfinitaryKit

/// The settings menu on a ready plan card's approval (docs/task-graph.md, "Settings picked at approval"). The ask: "i
/// would consider a dropdown menu on the approve and build button, like how we did on critique, review carefully etc.",
/// with "granular control" over what "a user may want to override".
struct PhoneBuildMenuTests {
    /// A plan card's buttons as the core sends them (`cardActionSchema`): the approval it marked, one it did not, which a
    /// plan with no parts carries, and Critique.
    static let marked: PhoneJSON = .object(["id": .string("approve"), "label": .string("Approve and build"), "default": .bool(true), "builds": .bool(true)])
    static let buttons: [PhoneJSON] = [
        marked,
        .object(["id": .string("approve"), "label": .string("Approve and build"), "default": .bool(true)]),
        .object(["id": .string("critique"), "label": .string("Critique"), "critique": .bool(true)]),
    ]

    /// Formal verification, bounded check (the ask above; `build-menu.md` in the contract's changes): a press carries
    /// exactly the settings the line above the buttons names, only on the approval the computer marked, only when they were
    /// picked for that button, and never to a computer without the menu; and picks kept in the card's draft read back as
    /// they were made. Every combination of a value or none for each of the five settings, kept for the approval or for
    /// another button, on each of a plan card's buttons, on a computer with the menu and one without.
    @Test func aPressCarriesExactlyThePicksItsLineNames() {
        typealias Value = (change: PhoneBuildPicks.Change, sent: PhoneJSON, words: String)
        let rows: [(key: String, values: [Value])] = [
            ("computer", [(.computer(id: "mini", name: "Mac mini"), .string("mini"), "Mac mini")]),
            ("start", [(.start(.init(time: "13:05", zone: "Europe/Madrid")), .object(["time": .string("13:05"), "zone": .string("Europe/Madrid")]), "Starts at 1:05 PM")]),
            ("model", [(.model(key: "anthropic-claude/claude-opus-5-6", name: "Opus 5.6"), .string("anthropic-claude/claude-opus-5-6"), "Opus 5.6")]),
            ("priority", [(.priority(.urgent), .string("urgent"), "Urgent"), (.priority(.high), .string("high"), "High priority"),
                          (.priority(.low), .string("low"), "Low priority")]),
            ("merging", [(.merging(.own), .string("own"), "Merges on its own"), (.merging(.asks), .string("asks"), "Asks first")]),
        ]
        var combinations: [[(key: String, value: Value)]] = [[]]
        for row in rows { combinations = combinations.flatMap { picked in [picked] + row.values.map { picked + [(row.key, $0)] } } }
        let answers: [String: PhoneJSON] = ["answers": .array([])]
        var cases = 0
        for picked in combinations {
            for keptFor in ["approve", "critique"] {
                // Made in the rows' order and in the other, since nothing about a press says which was picked first.
                let made = [picked, picked.reversed()].map { $0.reduce(PhoneBuildPicks?.none) { PhoneBuildPicks.changed($0, actionID: keptFor, $1.value.change) } }
                #expect(made[0] == made[1])
                let kept = made[0]?.stored
                #expect(kept.flatMap(PhoneBuildPicks.init) == made[0])
                for (at, button) in Self.buttons.enumerated() {
                    for takes in [true, false] {
                        cases += 1
                        let carries = takes && at == 0 && keptFor == "approve" && !picked.isEmpty
                        let read = PhoneBuildMenu.picks(kept, for: button, homeTakes: takes)
                        let sent = PhoneJSON.object(Dictionary(uniqueKeysWithValues: picked.map { ($0.key, $0.value.sent) }))
                        #expect(PhoneBuildMenu.carry(.object(answers), read) == .object(carries ? answers.merging(["buildSettings": sent]) { $1 } : answers))
                        let words = (read?.words ?? []).map { $0.replacing("\u{202F}", with: " ") }
                        #expect(words == (carries ? picked.map(\.value.words) : []))
                    }
                }
            }
        }
        #expect(cases == 2 * 2 * 2 * 4 * 3 * 2 * 3 * 2)
    }

    /// Going back to the first choice takes that setting off alone, and Usual settings takes them all off.
    @Test func theFirstChoiceTakesOneSettingBackAndUsualSettingsTakesThemAll() {
        let high = PhoneBuildPicks.changed(nil, actionID: "approve", .priority(.high))
        let both = PhoneBuildPicks.changed(high, actionID: "approve", .model(key: "openai-codex/gpt-6.2-sol", name: "GPT-6.2 Sol"))
        #expect(both?.words == ["GPT-6.2 Sol", "High priority"])
        #expect(PhoneBuildPicks.changed(both, actionID: "approve", .model(key: nil)) == high)
        #expect(PhoneBuildPicks.changed(high, actionID: "approve", .priority(nil)) == nil)
        #expect(PhoneBuildPicks.changed(both, actionID: "approve", .usual) == nil)
    }

    /// The answer `inf:cards:build-menu` gives (`buildMenuSchema`): a second computer, a model that can take the builds and
    /// one whose allowance is spent, and builds that ship a change.
    static let answer: PhoneJSON = .object([
        "ok": .bool(true),
        "computers": .array([.object(["id": .string("this-mac"), "name": .string("MacBook Pro")]), .object(["id": .string("mini"), "name": .string("Mac mini")])]),
        "models": .array([
            .object(["key": .string("anthropic-claude/claude-opus-5-6"), "name": .string("Opus 5.6"), "level": .string("premium")]),
            .object(["key": .string("openai-codex/gpt-6.2-sol"), "name": .string("GPT-6.2 Sol"), "level": .string("high"), "miss": .string("spent")]),
        ]),
        "merging": .bool(true),
    ])

    private func rows(_ answer: PhoneJSON, _ picks: PhoneBuildPicks?) throws -> [PhoneBuildMenu.Row] {
        guard case .rows(let rows) = PhoneBuildMenu.listing(answer, picks: picks) else { throw CocoaError(.coderInvalidValue) }
        return rows
    }

    /// The approved menu: five rows, each with its value now and, first, what an approval with nothing picked does.
    @Test func eachRowShowsItsValueNowAndLeadsWithTheUsualOne() throws {
        let usual = try rows(Self.answer, nil)
        #expect(usual.map(\.title) == ["Computer", "Start", "Model", "Priority", "Merging"])
        #expect(usual.map(\.value) == ["Automatic", "As soon as it can", "Automatic", "Normal", "As this project does"])
        #expect(usual.allSatisfy { !$0.picked && $0.choices.first?.title == $0.value && $0.choices.filter(\.chosen).map(\.title) == [$0.value] })
        #expect(usual[0].choices.map(\.title) == ["Automatic", "MacBook Pro", "Mac mini"])
        #expect(usual[1].choices.last?.does == .asksTime("03:00"))
        #expect(usual[2].choices.map(\.side) == [nil, "On demand", "Hard"])
        #expect(usual[2].choices.map(\.enabled) == [true, true, false])
        #expect(usual[2].choices.last?.detail == "Its allowance is used up")
        #expect(usual[3].choices.map(\.title) == ["Normal", "Urgent", "High", "Low"])

        let start = PhoneBuildPicks.changed(nil, actionID: "approve", .start(.init(time: "22:30", zone: "Asia/Kolkata")))
        let picked = try rows(Self.answer, PhoneBuildPicks.changed(start, actionID: "approve", .computer(id: "mini", name: "Mac mini")))
        #expect(picked.map(\.picked) == [true, true, false, false, false])
        #expect(picked[0].value == "Mac mini")
        #expect(picked[1].choices.last?.does == .asksTime("22:30"))
        #expect(picked[1].choices.map(\.chosen) == [false, true])
    }

    /// Computer on the only one, and Merging where no build ships a change, offer nothing to choose, so neither is drawn;
    /// one picked before still is, so it can be taken back.
    @Test func aRowWithNothingToChooseIsLeftOutUnlessItHoldsAPick() throws {
        let alone: PhoneJSON = .object(["ok": .bool(true), "computers": .array([]), "models": .array([]), "merging": .bool(false)])
        #expect(try rows(alone, nil).map(\.id) == ["start", "model", "priority"])
        let picks = PhoneBuildPicks.changed(PhoneBuildPicks.changed(nil, actionID: "approve", .merging(.asks)), actionID: "approve", .computer(id: "mini", name: "Mac mini"))
        #expect(try rows(alone, picks).map(\.id) == ["computer", "start", "model", "priority", "merging"])
        #expect(PhoneBuildMenu.listing(.object(["ok": .bool(false), "reason": .string("no-menu")]), picks: nil)
            == .unread("This button offers no settings now"))
    }

    /// The goal: the phones' menu has "the same rows, values, words and picks" as the computer's, which words Cloud sandbox in
    /// the language of the window it is read in. Here a computer in Japanese sends it, and the draft keeps that name.
    @Test func cloudSandboxReadsInThePhonesLanguage() throws {
        let sent = "クラウドサンドボックス"
        let answer: PhoneJSON = .object(["ok": .bool(true), "models": .array([]), "merging": .bool(false), "computers": .array([
            .object(["id": .string("mini"), "name": .string("Mac mini")]), .object(["id": .string("cloud"), "name": .string(sent)])])])
        let picks = PhoneBuildPicks.changed(nil, actionID: "approve", .computer(id: "cloud", name: sent))
        #expect(picks?.words == ["Cloud sandbox"])
        let computer = try #require(rows(answer, picks).first)
        #expect(computer.value == "Cloud sandbox")
        #expect(computer.choices.map(\.title) == ["Automatic", "Mac mini", "Cloud sandbox"])
    }

    /// Formal verification, bounded check (the approved Start row, whose time each system's own picker sets): the time the
    /// picker opens at and hands back is the clock reading it was given, for every minute of the day.
    @Test func everyClockReadingComesBackFromThePickersDate() throws {
        let digits = (0..<60).map { $0 < 10 ? "0\($0)" : "\($0)" }
        for hour in digits.prefix(24) {
            for minute in digits {
                #expect(PhoneFormats.clockReading(of: try #require(PhoneFormats.clockDate("\(hour):\(minute)"))) == "\(hour):\(minute)")
            }
        }
        for wrong in ["24:00", "12:60", "3:00", "03:00 ", "", "ab:cd"] { #expect(PhoneFormats.clockDate(wrong) == nil) }
    }
}
