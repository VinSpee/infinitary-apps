import XCTest

/// The google-rows part (scripts/phone-test-plan.ts): its test. It starts where the google part's sign-in ends, since the
/// two in one test ran near the part's time limit.
extension PhoneJourney {
    /// Data: the test home signs in to its stand-in Google itself (`google-sign-in`, tests/helpers/phoneGoogle.ts), as the
    /// person's own client with every box ticked, so the phone opens Settings on a signed-in row. INF-7012 and INF-7536:
    /// the row says what Google refuses and links to Google Cloud, and back from there the phone checks again itself and
    /// the row says Google takes the client. INF-14501: a second account is its own row. Completion: each account's Sign
    /// out removes it on the home.
    func testGoogleRowsOnceSignedIn() async throws {
        try await launchFresh()
        try await join()
        let signedIn = try await home("google-sign-in")
        let who = try XCTUnwrap(signedIn["account"] as? String)
        let integrations = app.buttons["phone-settings-integrations"]
        let account = app.staticTexts["google-account"]
        let line = app.staticTexts["google-client-state"]
        let next = app.buttons["google-client-next"]
        let file = app.secureTextFields["google-setup-file"]
        let keep = app.buttons["google-setup-keep"]
        let accept = app.buttons["google-accept"]
        let paste = app.textFields["google-paste"]
        func openIntegrations() {
            tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
            XCTAssertTrue(integrations.waitForPresence(timeout: 20), app.debugDescription)
            tapOnPhone(integrations, repeatDiscarded: false)
            XCTAssertTrue(account.waitForPresence(timeout: 20), app.debugDescription)
        }
        openIntegrations()
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label BEGINSWITH %@", "Stops "), object: line, timeout: 20),
                       .completed, app.debugDescription)
        XCTAssertTrue(account.label.contains(who), account.label)

        // INF-7012's approved plan, piece 1: "a row line with a link appears when Google refuses an unmarked client",
        // on the phone as on the computer, and the row keeps its sign-in. The phone reads its computer's rows as
        // Settings opens, so it opens Settings again after each answer from Google.
        func openIntegrationsAgain() {
            let close = app.buttons["close-phone-settings"]
            tapOnPhone(close, repeatDiscarded: false)
            XCTAssertTrue(close.waitForAbsence(timeout: 10), app.debugDescription)
            openIntegrations()
        }
        // The row draws what it last read until Settings' own read answers, so each wait is for the new words.
        let refused = try await home("google-agent-refused")
        XCTAssertEqual(refused["refused"] as? String, "agent")
        openIntegrationsAgain()
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label == %@", "Mark your client for agents"), object: line, timeout: 20),
                       .completed, app.debugDescription)
        XCTAssertTrue(app.staticTexts["google-client-detail"].label.hasPrefix("Google's Gmail, Calendar and Drive servers only take a client marked"),
                      app.staticTexts["google-client-detail"].label)
        XCTAssertEqual(next.label, "Open Google Cloud")
        XCTAssertTrue(next.isEnabled, "Google Cloud's page reads nothing on the computer")
        XCTAssertTrue(account.label.contains(who), "The row keeps its sign-in")
        waitForSteadyTarget(next)
        picture("google-agent-refused")
        // INF-7536's plan, A4 and A6: the row's button opens Google Cloud outside the app; once the person marks the
        // client there and comes back, the phone asks its computer to check again, and the row says Google takes the
        // client, with no Check now on the computer.
        tapOnPhone(next, repeatDiscarded: false)
        // Bringing the app back before the browser takes the front leaves it behind the browser once that opens.
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), "Open Google Cloud opens the browser")
        let marked = try await home("google-agent-marked")
        XCTAssertTrue(marked["refused"] is NSNull, "Google's next answer clears the line")
        app.activate()
        let cleared = app.staticTexts["google-client-cleared"]
        XCTAssertTrue(cleared.waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertEqual(cleared.label, "Google now takes your client.")
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label == %@", "Set up again"), object: next, timeout: 20),
                       .completed, "The client's own line comes back: \(app.debugDescription)")

        // The careful review of INF-7536's plan, A5 and A6: Google often applies Enable a while after the person comes
        // back, so the return check still finds Calendar off and the row waits; the computer's own follow-up check then
        // sees it on, and the phone's row says so with no Check now.
        let off = try await home("google-calendar-off")
        XCTAssertEqual(off["off"] as? [String], ["calendar"])
        openIntegrationsAgain()
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label == %@", "Turn on Calendar"), object: line, timeout: 20),
                       .completed, app.debugDescription)
        XCTAssertEqual(next.label, "Turn on in Google Cloud")
        waitForSteadyTarget(next)
        picture("google-service-off")
        tapOnPhone(next, repeatDiscarded: false)
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), "Turn on in Google Cloud opens the browser")
        app.activate()
        let detail = app.staticTexts["google-client-detail"]
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label BEGINSWITH %@", "Google has not switched it on yet"),
                                             object: detail, timeout: 30), .completed, app.debugDescription)
        picture("google-service-waiting")
        let on = try await home("google-calendar-on")
        XCTAssertEqual(on["off"] as? [String], [])
        XCTAssertTrue(cleared.waitForPresence(timeout: 60), app.debugDescription)
        XCTAssertEqual(cleared.label, "Calendar is on.")
        picture("google-service-cleared")

        // INF-14501's approved plan, part 2: another Google account is its own row, set up with the client its own
        // person made; signing it out asks first, saying the other accounts' saved content goes too, and leaves the
        // first row signed in.
        let second = try await home("google-second-account")
        let secondWho = try XCTUnwrap(second["account"] as? String)
        let add = app.buttons["google-add-account"]
        XCTAssertTrue(add.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(file.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(file, in: app)
        file.typeText(try XCTUnwrap(second["file"] as? String))
        tapOnPhone(keep, repeatDiscarded: false)
        XCTAssertTrue(accept.waitForPresence(timeout: 10), app.debugDescription)
        waitForSteadyTarget(accept)
        tapOnPhone(accept, repeatDiscarded: false)
        XCTAssertTrue(paste.waitForPresence(timeout: 20), app.debugDescription)
        let secondApproved = try await home("google-approve")
        pasteGoogleAddress(try XCTUnwrap(secondApproved["address"] as? String))
        tapOnPhone(app.buttons["google-paste-send"], repeatDiscarded: false)
        // The computer keeps the sign-in on its own time after the paste, so the read waits for it.
        let rows = try await readPhoneUntil(30, read: {
            try await home("google-state", method: "GET")["rows"] as? [[String: Any]] ?? []
        }) { $0.count == 2 }
        XCTAssertEqual(rows.map { $0["account"] as? String }, [who, secondWho])
        let secondId = try XCTUnwrap(rows.last?["id"] as? String)
        let secondRow = app.descendants(matching: .any)["google-row-\(secondId)"]
        XCTAssertTrue(secondRow.waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(secondRow.staticTexts["google-account"].label.contains(secondWho), app.debugDescription)
        picture("google-two-accounts")
        let secondOut = secondRow.buttons["google-sign-out"]
        waitForSteadyTarget(secondOut)
        tapOnPhone(secondOut, repeatDiscarded: false)
        let secondConfirm = app.buttons["google-sign-out-confirm"].firstMatch
        XCTAssertTrue(secondConfirm.waitForPresence(timeout: 10), app.debugDescription)
        // XCTest refuses an identifier this long, so the line is matched by its label.
        let othersLine = "Removing \(secondWho) also deletes the Google content your first mate and crew read through your other Google accounts."
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", othersLine)).firstMatch.exists,
                      app.debugDescription)
        picture("google-remove-others")
        tapOnPhone(secondConfirm, repeatDiscarded: false)
        XCTAssertTrue(secondRow.waitForAbsence(timeout: 20), app.debugDescription)
        let first = try await home("google-state", method: "GET")
        XCTAssertEqual((first["rows"] as? [[String: Any]])?.map { $0["account"] as? String }, [who])
        XCTAssertTrue(account.label.contains(who), account.label)

        try await signOutOfGoogle()
    }
}
