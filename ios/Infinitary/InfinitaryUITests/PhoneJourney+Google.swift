import XCTest

/// The google part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-3454's phone part, the captain's choices where=settings ("A Google row in the phone's Settings, showing who
    /// is signed in, with Sign in and Sign out") and how=catch ("Catch it in the app, with pasting the address as the
    /// fallback, like the computers"). Data: the test home signs in to a stand-in Google, whose page the test approves as
    /// the person's browser would. The simulator shares the test home's loopback address, where the sign-in itself
    /// listens, so the phone cannot catch the return there and asks for the address: this is the pasted way, end to
    /// end; the caught way is PhoneSignInReturnTests on the real listener. Completion: the home keeps the sign-in, the
    /// row names its account, and Sign out removes it there. INF-6342, the captain's choice setup-on-phone ("Bring the
    /// client file setup to the phone itself"): the test home names no client of its own, as a released build, so Set up
    /// comes first; a file Google does not give is refused and nothing is kept, and the pasted client file is kept on the
    /// computer, which then asks Google as that client. INF-7009: a sign-in that left Drive unticked keeps Gmail and
    /// Calendar, its row says so quietly with Sign in again, and signing in again with every box ticked adds Drive to the
    /// computer's sign-in, where the row's line goes back to the date the stand-in's client in Testing stops.
    /// What the signed-in row then says and does is the google-rows part's (PhoneJourney+GoogleRows.swift).
    func testGoogleSignInAndOut() async throws {
        try await launchFresh()
        try await join()
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        // The captain's reply on the merge card: Google sits under Integrations, as in the computer's Settings.
        let integrations = app.buttons["phone-settings-integrations"]
        XCTAssertTrue(integrations.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Google: Not signed in"].exists)
        tapOnPhone(integrations, repeatDiscarded: false)
        let setUp = app.buttons["google-set-up"]
        XCTAssertTrue(setUp.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(setUp.label, "Set up")
        waitForSteadyTarget(setUp)
        picture("google-signed-out")

        // The setup comes first: a file that is not Google's is refused, and the computer keeps nothing.
        tapOnPhone(setUp, repeatDiscarded: false)
        let file = app.secureTextFields["google-setup-file"]
        XCTAssertTrue(file.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Set up your own Google connection"].exists)
        XCTAssertTrue(app.buttons["google-setup-page"].exists)
        let keep = app.buttons["google-setup-keep"]
        XCTAssertFalse(keep.isEnabled, "Nothing to keep yet")
        picture("google-setup")
        focusForPhoneTyping(file, in: app)
        file.typeText("client_id=1")
        tapOnPhone(keep, repeatDiscarded: false)
        let problem = app.staticTexts["google-setup-problem"]
        XCTAssertTrue(problem.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(problem.label.hasPrefix("That isn't a Google client file."), problem.label)
        let unkept = try await home("google-state", method: "GET")
        XCTAssertEqual(unkept["kept"] as? Bool, false)
        picture("google-setup-refused")

        // The client file Google gives is kept on the computer, and the sign-in goes on to Google's notice.
        let own = try XCTUnwrap(unkept["own"] as? [String: Any])
        let clientFile = try XCTUnwrap(own["file"] as? String)
        focusForPhoneTyping(file, in: app)
        file.typeText(clientFile)
        tapOnPhone(keep, repeatDiscarded: false)

        // The notice comes next; nothing is asked of the computer until it is accepted.
        let accept = app.buttons["google-accept"]
        XCTAssertTrue(accept.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Before you connect Google"].exists)
        let unasked = try await home("google-state", method: "GET")
        XCTAssertEqual(unasked["pages"] as? Int, 0)
        XCTAssertEqual(unasked["kept"] as? Bool, true)
        picture("google-notice")

        // Issue 2439: before the account connects, the notice takes another client file in place of the kept one.
        let replace = app.buttons["google-replace-client"]
        waitForSteadyTarget(replace)
        // The follow-up to that fix: a person who has not connected cannot tell what a client file is, so the line under
        // the buttons says it.
        let about = app.staticTexts["google-client-about"]
        // A line cut off by the screen's foot can already be pressed, so its foot is read too.
        func wholeLineShows() -> Bool { about.isHittable && about.frame.maxY <= app.frame.maxY - 40 }
        for _ in 0..<6 where !wholeLineShows() { app.swipeUp(velocity: .fast); waitForSteadyTarget(replace) }
        XCTAssertTrue(wholeLineShows(), app.debugDescription)
        picture("google-notice-client")
        tapOnPhone(replace, repeatDiscarded: false)
        XCTAssertTrue(file.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(file, in: app)
        file.typeText(clientFile)
        tapOnPhone(keep, repeatDiscarded: false)
        XCTAssertTrue(accept.waitForPresence(timeout: 10), app.debugDescription)
        // And it removes the file: the computer keeps none, and the setup opens for another.
        let remove = app.buttons["google-remove-client"]
        waitForSteadyTarget(remove)
        tapOnPhone(remove, repeatDiscarded: false)
        XCTAssertTrue(file.waitForPresence(timeout: 20), app.debugDescription)
        let removed = try await home("google-state", method: "GET")
        XCTAssertEqual(removed["kept"] as? Bool, false)
        focusForPhoneTyping(file, in: app)
        file.typeText(clientFile)
        tapOnPhone(keep, repeatDiscarded: false)
        XCTAssertTrue(accept.waitForPresence(timeout: 10), app.debugDescription)
        // INF-7009, the captain's answer 2a ("Keep Gmail and Calendar; Drive waits for a new sign-in"): this first
        // sign-in leaves Drive unticked on Google's page.
        _ = try await home("google-without-drive")
        waitForSteadyTarget(accept)
        tapOnPhone(accept, repeatDiscarded: false)

        // The computer's sign-in opened its page for this phone, which cannot listen on its port here.
        let paste = app.textFields["google-paste"]
        XCTAssertTrue(paste.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(app.staticTexts["google-waiting"].exists)
        let asked = try await home("google-state", method: "GET")
        XCTAssertEqual(asked["pages"] as? Int, 1)
        // Google's page names the person's own client, from the file this phone handed the computer.
        XCTAssertEqual(asked["client"] as? String, try XCTUnwrap(own["id"] as? String))
        picture("google-waiting")
        let approved = try await home("google-approve")
        let address = try XCTUnwrap(approved["address"] as? String)
        let other = try XCTUnwrap(approved["other"] as? String)

        // An address from another sign-in is refused, and the sign-in still waits.
        pasteGoogleAddress(other)
        tapOnPhone(app.buttons["google-paste-send"], repeatDiscarded: false)
        XCTAssertTrue(app.staticTexts["google-paste-refused"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(paste.exists, "The sign-in still waits for its own return")
        picture("google-paste-refused")

        // The browser's own address signs in there; the row names who it is.
        pasteGoogleAddress(address, over: other)
        tapOnPhone(app.buttons["google-paste-send"], repeatDiscarded: false)
        let account = app.staticTexts["google-account"]
        XCTAssertTrue(account.waitForPresence(timeout: 30), app.debugDescription)
        let kept = try await home("google-state", method: "GET")
        let who = try XCTUnwrap(kept["account"] as? String)
        XCTAssertTrue(account.label.contains(who), account.label)
        XCTAssertEqual(kept["withoutDrive"] as? Bool, true)
        // The row keeps the sign-in and says quietly that Drive, Docs and Sheets were left out, with Sign in again.
        let line = app.staticTexts["google-client-state"]
        let next = app.buttons["google-client-next"]
        XCTAssertTrue(line.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(line.label, "Drive, Docs and Sheets not added")
        XCTAssertTrue(app.staticTexts["google-client-detail"].label.hasPrefix("Your Google sign-in on Test Mac mini leaves out Drive, Docs and Sheets."),
                      app.staticTexts["google-client-detail"].label)
        XCTAssertEqual(next.label, "Sign in again")
        waitForSteadyTarget(next)
        picture("google-signed-in-without-drive")

        // Sign in again with every box ticked: the stand-in's client in Testing brings back the date it stops, a line
        // that outranks the Drive line, so the computer's own sign-in says whether Drive was added.
        _ = try await home("google-every-box")
        tapOnPhone(next, repeatDiscarded: false)
        XCTAssertTrue(accept.waitForPresence(timeout: 10), app.debugDescription)
        waitForSteadyTarget(accept)
        tapOnPhone(accept, repeatDiscarded: false)
        XCTAssertTrue(paste.waitForPresence(timeout: 20), app.debugDescription)
        let again = try await home("google-approve")
        pasteGoogleAddress(try XCTUnwrap(again["address"] as? String))
        tapOnPhone(app.buttons["google-paste-send"], repeatDiscarded: false)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label BEGINSWITH %@", "Stops "), object: line, timeout: 30),
                       .completed, app.debugDescription)
        XCTAssertTrue(account.waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(account.label.contains(who), account.label)
        let withDrive = try await home("google-state", method: "GET")
        XCTAssertEqual(withDrive["withoutDrive"] as? Bool, false)
        picture("google-signed-in")

        try await signOutOfGoogle()
    }

    /// Pastes the address Google sent the browser to from its field's own menu, as the person does, in place of `held`, the
    /// refused one the field still holds. Google's address names every permission the sign-in grants, about 650 characters
    /// of them, which XCTest types at 60 a second.
    func pasteGoogleAddress(_ address: String, over held: String? = nil) {
        let field = app.textFields["google-paste"]
        UIPasteboard.general.string = address
        focusForPhoneTyping(field, in: app)
        // A second tap where the first put the caret opens the field's menu.
        tapOnPhone(field)
        if let held {
            XCTAssertEqual(field.value as? String, held, "The field keeps the refused address")
            let all = app.menuItems["Select All"]
            XCTAssertTrue(all.waitForPresence(timeout: 10), app.debugDescription)
            tapOnPhone(all)
            // The menu opens again over the selected words, and only then offers Cut.
            XCTAssertTrue(app.menuItems["Cut"].waitForPresence(timeout: 10), app.debugDescription)
        }
        let paste = app.menuItems["Paste"]
        XCTAssertTrue(paste.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(paste)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in field.value as? String == address }, object: nil, timeout: 10),
                       .completed, "The field holds the pasted address alone\n\(app.debugDescription)")
    }

    /// Signs the one Google account out from its row, as the google and google-rows parts both end.
    func signOutOfGoogle() async throws {
        let signOut = app.buttons["google-sign-out"]
        waitForSteadyTarget(signOut)
        tapOnPhone(signOut, repeatDiscarded: false)
        let confirm = app.buttons["google-sign-out-confirm"].firstMatch
        XCTAssertTrue(confirm.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(confirm, repeatDiscarded: false)
        // Removing Google forgets the person's own client too (docs/integrations.md), so the row offers Set up again.
        let setUp = app.buttons["google-set-up"]
        XCTAssertTrue(setUp.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(setUp.label, "Set up")
        let signedOut = try await home("google-state", method: "GET")
        XCTAssertTrue(signedOut["account"] is NSNull)
        XCTAssertEqual(signedOut["kept"] as? Bool, false)
    }
}
