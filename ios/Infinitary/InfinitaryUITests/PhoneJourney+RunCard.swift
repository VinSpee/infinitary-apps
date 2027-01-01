import XCTest

/// The cards-run part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// The approved plan's "one card per automation run" (docs/automation.md, "A run's card"): a rule's runs show one
    /// card whose rows are the questions its tasks ask, and the phone draws it and sends its picks as the Mac does.
    /// Data: the phone home's `run-card`, one rule's run card on the test home's real core with three rows, each asked by
    /// a scripted crewmate whether to close an issue as a duplicate, keep it open or ask its reporter, the crew's pick
    /// Close it; then
    /// `run-card-leave` closes the first row's task and `run-card-revise` revises the last row's own card. The phone
    /// picks a different answer on each of the last two rows, so a pick moved to another row shows. Completion: the
    /// phone draws every row's question; after each step every row shows, and the computer's draft holds, exactly that
    /// row's own pick; the second row's pick stays on it once the first row has left; the last row's pick clears once
    /// that row's own card changed; and Send my picks answers each remaining row's own card with its pick, which its
    /// task keeps as the captain's words and its crewmate is told. It fails when the phone loses a row, shows or sends a
    /// pick on another row, keeps a pick made on words that changed, or its send is refused or never reaches a crewmate.
    func testRunCard() async throws {
        try await launchJoined()
        let fixture = try await home("run-card")
        let title = try XCTUnwrap(fixture["title"] as? String)
        let questions = try XCTUnwrap(fixture["questions"] as? [String])
        let keep = try XCTUnwrap(fixture["keep"] as? String)
        let ask = try XCTUnwrap(fixture["ask"] as? String)
        let revised = try XCTUnwrap(fixture["revised"] as? String)
        XCTAssertEqual(questions.count, 3)
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        for question in questions {
            XCTAssertTrue(app.webViews.staticTexts[question].firstMatch.waitForPresence(timeout: 10),
                          "The run card on the phone does not draw the row asking \"\(question)\"\n\(app.debugDescription)")
        }
        try await picks([nil, nil, nil], drafted: "501.crew_502.crew_503.crew")
        picture("run-card-rows")

        // Keep the second issue open and ask the third's reporter; the first row keeps the crew's pick.
        for (label, row) in [(keep, 1), (ask, 2)] {
            let choice = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", label)).element(boundBy: row)
            reveal(choice); tapOnPhone(choice)
        }
        try await picks([nil, keep, ask], drafted: "501.crew_502.keep_503.ask")
        picture("run-card-picked")

        _ = try await home("run-card-leave")
        XCTAssertTrue(app.webViews.staticTexts[questions[0]].firstMatch.waitForAbsence(timeout: 15),
                      "The first row is still drawn after its task closed\n\(app.debugDescription)")
        try await picks([keep, ask], drafted: "502.keep_503.ask")
        picture("run-card-after-a-row-left")

        _ = try await home("run-card-revise")
        XCTAssertTrue(app.webViews.staticTexts[revised].firstMatch.waitForPresence(timeout: 15),
                      "The last row never drew its card's new words\n\(app.debugDescription)")
        try await picks([keep, nil], drafted: "502.keep_503.crew")
        picture("run-card-after-a-row-changed")

        let send = app.buttons["card-action-send"]
        waitUntilEnabled(send)
        reveal(send); tapOnPhone(send)
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 15), "Send my picks left the run card up\n\(app.debugDescription)")
        try await undoRunsOut()
        let sent = try await home("run-card-sent")
        let rows = Dictionary(uniqueKeysWithValues: (sent["rows"] as? [[String: Any]] ?? []).compactMap { row in
            (row["issue"] as? Int).map { ($0, row) }
        })
        print("Run card rows answered from the phone: \(rows)")
        let chosen = { (issue: Int) in rows[issue]?["chosen"] as? String }
        let heard = { (issue: Int) in rows[issue]?["heard"] as? [String] ?? [] }
        let input = { (issue: Int) in rows[issue]?["input"] as? [String] ?? [] }
        XCTAssertNil(chosen(501), "The row whose task closed was answered")
        XCTAssertEqual(heard(501), [], "The task that closed heard a choice")
        XCTAssertEqual(input(501), [], "The crewmate whose task closed was told a choice")
        XCTAssertEqual(chosen(502), "keep", "The second row's pick did not stay on its row after the first row left")
        XCTAssertTrue(heard(502).count == 1 && heard(502)[0].contains("\"\(keep)\""),
                      "The second row's task did not hear Keep it open: \(heard(502))")
        XCTAssertEqual(input(502), ["keep"], "The second row's crewmate was not told Keep it open alone")
        XCTAssertEqual(chosen(503), "close", "The last row sent a pick made before its own card changed, not the crew's pick")
        XCTAssertTrue(heard(503).count == 1 && heard(503)[0].contains("\"Close it\""),
                      "The last row's task did not hear the crew's pick: \(heard(503))")
        XCTAssertEqual(input(503), ["close"], "The last row's crewmate was not told the crew's pick alone")
    }

    /// The run card's choices as the phone shows them: WebKit offers each choice as an element named by its label whose
    /// value reads 1 once picked, and the crew's pick as the one tagged Default, which stays unpicked until the captain
    /// picks it. Every drawn row shows its card's three choices in its card's order and nothing else, and its picked
    /// choices are exactly the one named for it, none for the crew's. Then the computer's draft of the card holds
    /// `drafted` (`run-card-picks-<drafted>` in tests/helpers/phoneRunCard.ts), which the phone saved from that form.
    private func picks(_ shown: [String?], drafted: String) async throws {
        let order = ["Keep it open", "Ask the reporter", "Close it Default"]
        let choices = app.otherElements.matching(NSPredicate(format: "label IN %@ AND (value == '0' OR value == '1')", order))
        let expected = shown.map { pick in RunCardRow(labels: order, picked: pick.map { [$0] } ?? []) }
        let reading = { () -> [RunCardRow] in
            let found = choices.allElementsBoundByIndex.map { ($0.frame, $0.label, ($0.value as? String) == "1") }
                .sorted { ($0.0.minY, $0.0.minX) < ($1.0.minY, $1.0.minX) }
            return stride(from: 0, to: found.count, by: order.count).map { start in
                let row = found[start..<min(start + order.count, found.count)]
                return RunCardRow(labels: row.map(\.1), picked: row.filter(\.2).map(\.1))
            }
        }
        let matches = NSPredicate { _, _ in reading() == expected }
        XCTAssertEqual(waitForPhonePredicate(matches, object: nil, timeout: 10), .completed,
                       "The run card shows \(reading()), not \(expected)\n\(choices.debugDescription)")
        _ = try await home("run-card-picks-\(drafted)")
    }
}

/// One row of the run card as the phone shows it: its choices' labels in reading order, and which of them are picked.
private struct RunCardRow: Equatable {
    let labels: [String]
    let picked: [String]
}
