import XCTest

/// The cards-undo part (scripts/phone-test-plan.ts), for the reports in #2904 and #2781 of a card's button pressed by mistake.
/// Result: with Swipe to decide off, a tapped choice and a tapped Got it wait 4 seconds with Undo in the count's place before
/// the computer hears them; Undo brings the card back with its pick and its words, and nothing goes; the next press sends the
/// waiting one first; leaving the app sends it; a card changed on the computer meanwhile comes back saying why; a reply on
/// another card leaves it waiting; the minus goes at once; after the last card Undo stands there alone; Discard, which
/// asked first, and a Secrets card's choice go at once; and a card answered on the computer meanwhile leaves the words typed
/// on it in the message box, unsent (#2901). The cards-swipe part taps a choice with the switch on, and the
/// cards-carried part brings back a card with a note and a photo.
/// Data: the disposable test home's cards (tests/helpers/phoneSwipeFixture.ts), its real Secrets controller's card, and the
/// actions it received.
extension PhoneJourney {
    func testCardPressWaits() async throws {
        try await launchJoined()
        let fixture = try await home("tap-wait-fixture")
        let berth = try XCTUnwrap(fixture["berth"] as? String)
        let flag = try XCTUnwrap(fixture["flag"] as? String)
        let horn = try XCTUnwrap(fixture["horn"] as? String)
        let slip = try XCTUnwrap(fixture["slip"] as? String)
        let aside = try XCTUnwrap(fixture["aside"] as? String)
        let note = try XCTUnwrap(fixture["note"] as? String)
        let undo = app.buttons["swipe-undo"].firstMatch

        // 1. Undo: a tapped choice takes its card away at once and waits; Undo brings it back with its pick and its words.
        showCard(berth)
        waitForShownBodyRevealed()
        let pick = app.webViews.matching(identifier: "card-body").firstMatch.staticTexts["Berth C"].firstMatch
        XCTAssertTrue(pick.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(pick)
        waitForAnsweredPhoneForm(in: app)
        let words = "Near the fuel dock"
        let reply = app.textFields["card-reply"]
        reveal(reply); focusForPhoneTyping(reply, in: app); reply.typeText(words)
        try await dismissKeyboardForProbe()
        picture("tap-undo-before")
        try await pressChoice("book-berth")
        XCTAssertTrue(undo.waitForPresence(timeout: 10), "A tapped choice must wait with Undo: \(app.debugDescription)")
        XCTAssertTrue(undo.label.hasSuffix("Book it"), "Undo must name the choice: \(undo.label)")
        XCTAssertTrue(cardHeading(flag).exists, "The next card must come up at once")
        picture("tap-undo-waiting")
        tapOnPhone(undo, orbiting: true)
        XCTAssertTrue(cardHeading(berth).waitForPresence(timeout: 10), "Undo must bring the card back: \(app.debugDescription)")
        XCTAssertTrue(undo.waitForAbsence(timeout: 10), "Undo must leave once pressed")
        try await staysTrue(4.5, "The choice Undo took back reached the computer") {
            let state = try await tapState()
            return state.open.contains("tap-berth") && state.sent["tap-berth"] == nil
        }
        waitForShownBodyRevealed()
        waitForAnsweredPhoneForm(in: app)
        XCTAssertEqual(reply.value as? String, words, "Undo must keep the words typed on the card")
        picture("tap-undo-back")

        // 2. The next press sends the waiting one first, and waits itself. Every card is read before, so the flag comes up
        // with its buttons drawn: a card's first drawing can outlast the wait, which then sends the choice with no press.
        for title in [flag, horn, slip, aside, note, berth] { showCard(title); waitForShownBodyRevealed() }
        let booked = try await pressChoice("book-berth")
        let raise = app.buttons["card-action-raise"].firstMatch
        waitUntilEnabled(raise)
        tapOnPhone(raise)
        let first = try await readPhoneUntil(10, interval: 0.1, read: { try await tapState() }) { $0.sent["tap-berth"] != nil }
        XCTAssertEqual(first.sent["tap-berth"], "book-berth", "The next press must send the waiting choice: \(first)")
        XCTAssertLessThan(try XCTUnwrap(first.sentAt["tap-berth"]) - booked, 4_000, "The wait's end sent the first choice, not the next press")
        XCTAssertTrue(undo.label.hasSuffix("Raise it"), "Undo must name the newer choice: \(undo.label)")

        // 3. Leaving the app sends the waiting choice. Nothing stands between this press and leaving, so the 4 seconds are
        // never spent on another check.
        showCard(horn)
        waitForShownBodyRevealed()
        let sounded = try await pressChoice("sound")
        XCUIDevice.shared.press(.home)
        let left = try await waitForSent("tap-horn", "sound")
        XCTAssertLessThan(left - sounded, 4_000, "The wait's end sent the choice, not leaving the app")
        app.activate()
        reach("Live", timeout: 20)
        XCTAssertFalse(undo.exists, "A choice that went offers no Undo")

        // 4. A card changed on the computer while its choice waits comes back, says why and sends nothing.
        showCard(slip)
        waitForShownBodyRevealed()
        try await pressChoice("open-slip")
        XCTAssertTrue(undo.waitForPresence(timeout: 10), app.debugDescription)
        _ = try await home("tap-wait-change")
        let notSent = app.staticTexts["swipe-not-sent"].firstMatch
        XCTAssertTrue(notSent.waitForPresence(timeout: 10), "A changed card must say it was not sent: \(app.debugDescription)")
        XCTAssertEqual(notSent.label, "Not sent: the card changed")
        XCTAssertTrue(cardHeading(slip).waitForPresence(timeout: 10), "The changed card must come back")
        XCTAssertFalse(undo.exists, "A dropped choice takes its Undo away")
        picture("tap-undo-changed")
        try await staysTrue(4.5, "The choice of the changed card reached the computer") {
            let state = try await tapState()
            return state.open.contains("tap-slip") && state.sent["tap-slip"] == nil
        }

        // 5. A reply sent on another card leaves the choice waiting: the computer has the reply before it has the choice.
        showCard(note)
        showCard(aside)
        waitForShownBodyRevealed()
        reveal(reply); focusForPhoneTyping(reply, in: app); reply.typeText("Two of each")
        try await dismissKeyboardForProbe()
        showCard(slip)
        waitForShownBodyRevealed()
        try await pressChoice("not-now")
        XCTAssertTrue(cardHeading(aside).waitForPresence(timeout: 10), app.debugDescription)
        let send = app.buttons["send-reply"].firstMatch
        reveal(send); tapOnPhone(send, orbiting: true)
        try await waitForSent("tap-slip", "not-now")
        let replied = try await readPhoneUntil(10, read: { try await tapState() }) { $0.repliedAt["tap-aside"] != nil }
        let reached = try XCTUnwrap(replied.repliedAt["tap-aside"], "The reply never reached the computer: \(replied)")
        XCTAssertLessThan(reached, try XCTUnwrap(replied.sentAt["tap-slip"]), "A reply on another card sent the waiting choice")
        XCTAssertTrue(undo.waitForAbsence(timeout: 10), app.debugDescription)
        tapOnPhone(app.buttons["thread-return"])

        // 6. The minus goes at once, with no Undo.
        showCard(aside)
        waitForShownBodyRevealed()
        tapOnPhone(app.buttons["put-aside-card"])
        XCTAssertTrue(cardHeading(aside).waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertFalse(undo.exists, "Put aside answers nothing, so it has no Undo")
        let put = try await readPhoneUntil(10, read: { try await tapState() }) { $0.aside.contains("tap-aside") }
        XCTAssertTrue(put.aside.contains("tap-aside"), "The minus must reach the computer: \(put)")

        // 7. After the last card, a waiting Got it leaves Undo alone in the count's place, and Undo brings the note back.
        XCTAssertTrue(cardHeading(note).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        let gotIt = app.buttons["note-done"].firstMatch
        waitUntilEnabled(gotIt)
        tapOnPhone(gotIt)
        XCTAssertTrue(cardHeading(note).waitForAbsence(timeout: 10), "Got it must take the note away at once")
        XCTAssertTrue(undo.waitForPresence(timeout: 10), "Undo must stand alone after the last card: \(app.debugDescription)")
        XCTAssertFalse(app.buttons["next-card"].exists, "With no card left the arrows go")
        picture("tap-undo-alone")
        tapOnPhone(undo, orbiting: true)
        XCTAssertTrue(cardHeading(note).waitForPresence(timeout: 10), "Undo must bring the last card back: \(app.debugDescription)")
        try await staysTrue(4.5, "The Got it Undo took back reached the computer") { try await tapState().open.contains("tap-note") }
        waitForShownBodyRevealed()
        waitUntilEnabled(gotIt)
        tapOnPhone(gotIt)
        let read = try await readPhoneUntil(10, read: { try await tapState() }) { !$0.open.contains("tap-note") }
        XCTAssertFalse(read.open.contains("tap-note") || read.aside.contains("tap-note"), "Got it must close the note once it goes: \(read)")
        XCTAssertTrue(undo.waitForAbsence(timeout: 10), app.debugDescription)

        // 8. A choice that asks first goes at once when its question is answered.
        let discard = try await home("swipe-discard-fixture")
        showCard(try XCTUnwrap(discard["title"] as? String))
        waitForShownBodyRevealed()
        try await pressChoice("discard")
        let confirm = app.buttons["card-discard-confirm"].firstMatch
        XCTAssertTrue(confirm.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(confirm)
        XCTAssertFalse(undo.waitForPresence(timeout: 2), "Discard asked first, so it has no Undo: \(app.debugDescription)")
        try await waitForSent("buoy-merge", "discard")

        // 9. So does a choice on a Secrets card.
        _ = try await home("secrets-ready")
        let asked = try await home("secrets-ask-keep")
        let ask = try XCTUnwrap(asked["title"] as? String)
        showCard(ask)
        waitForShownBodyRevealed()
        try await pressChoice(try XCTUnwrap(asked["dontSave"] as? String))
        XCTAssertFalse(undo.waitForPresence(timeout: 2), "A Secrets card's choice has no Undo: \(app.debugDescription)")
        XCTAssertTrue(cardHeading(ask).waitForAbsence(timeout: 20), app.debugDescription)
        let kept = try await home("secrets-kept", method: "GET")
        XCTAssertEqual(kept["asks"] as? Int, 0, "The computer must hear the Secrets choice")

        // 10. A card answered on the computer while its choice waits leaves the words typed on it in the message box.
        let lamp = try await home("tap-wait-closed-fixture")
        showCard(try XCTUnwrap(lamp["title"] as? String))
        waitForShownBodyRevealed()
        reveal(reply); focusForPhoneTyping(reply, in: app); reply.typeText(words)
        try await dismissKeyboardForProbe()
        try await pressChoice("not-now")
        XCTAssertTrue(undo.waitForPresence(timeout: 10), app.debugDescription)
        _ = try await home("tap-wait-close")
        XCTAssertTrue(notSent.waitForPresence(timeout: 10), "A closed card must say its choice was not sent: \(app.debugDescription)")
        XCTAssertEqual(notSent.label, "Not sent: the card closed")
        XCTAssertFalse(undo.exists, "A dropped choice takes its Undo away")
        XCTAssertEqual(app.textFields["message-box"].value as? String, words, "The words typed on the closed card must wait in the message box")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "What came back took the keyboard")
        picture("tap-undo-closed")
        try await staysTrue(4.5, "The phone's choice replaced the computer's answer") { try await tapState().sent["tap-lamp"] == "light" }
        XCTAssertEqual(app.textFields["message-box"].value as? String, words, "The words left the message box once the wait was over")
    }

    /// Taps a choice of the shown card, and answers the computer's time just before the tap.
    @discardableResult private func pressChoice(_ action: String) async throws -> Double {
        let button = app.buttons["card-action-\(action)"].firstMatch
        XCTAssertTrue(button.waitForPresence(timeout: 10), app.debugDescription)
        waitUntilEnabled(button)
        reveal(button)
        let now = try await tapState().now
        tapOnPhone(button)
        return now
    }

    private func tapState() async throws -> TapState {
        let raw = try await home("swipe-decide-state", method: "GET")
        let past = raw["pastActions"] as? [String: [String: Any]] ?? [:]
        return TapState(open: raw["openIds"] as? [String] ?? [], aside: raw["minimizedIds"] as? [String] ?? [],
                        sent: past.compactMapValues { $0["actionId"] as? String },
                        sentAt: past.compactMapValues { $0["at"] as? Double }, repliedAt: raw["repliedAt"] as? [String: Double] ?? [:],
                        now: try XCTUnwrap(raw["now"] as? Double))
    }

    /// Answers the computer's time as it got the choice.
    @discardableResult private func waitForSent(_ card: String, _ action: String) async throws -> Double {
        let state = try await readPhoneUntil(10, read: { try await tapState() }) { $0.sent[card] != nil }
        XCTAssertEqual(state.sent[card], action, "\(state)")
        return try XCTUnwrap(state.sentAt[card])
    }
}

private struct TapState { let open: [String], aside: [String], sent: [String: String], sentAt: [String: Double], repliedAt: [String: Double], now: Double }
