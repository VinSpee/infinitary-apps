import XCTest

/// The cards-build part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// A ready plan's approval files its builds with the settings picked on its menu, and with none picked as it always has.
    func testCardBuildMenu() async throws {
        try await launchJoined()
        try await verifyPlainPlanApproval()
        try await verifyBuildSettingsMenu()
    }

    /// The ask names what stays as it was: a plain press on a ready plan's approval files its builds with nothing set on them.
    private func verifyPlainPlanApproval() async throws {
        let plan = try await showBuildPlan()
        let approve = app.buttons["card-action-approve"].firstMatch
        let chevron = app.buttons["build-menu-approve"].firstMatch
        XCTAssertTrue(chevron.waitForPresence(timeout: 10), "A ready plan's approval must carry a settings menu: \(app.debugDescription)")
        XCTAssertEqual(chevron.value as? String, "Usual settings")
        XCTAssertFalse(buildPicks.exists, "Nothing picked draws no line: \(app.debugDescription)")
        reveal(approve)
        app.scrollViews["card-scroll"].swipeUp()
        picture("swipe-build-plan")
        tapOnPhone(approve)
        try await undoRunsOut()
        let filed = try await waitForFiledBuilds()
        XCTAssertNil(filed["settings"] as? [String: Any], "A plain press must carry no settings: \(filed)")
        for build in filed["builds"] as? [[String: Any]] ?? [] {
            XCTAssertEqual(build["priority"] as? Int, 2, "\(build)")
            for setting in ["model", "merging", "startAt"] {
                XCTAssertTrue(build[setting] is NSNull, "\(setting) must stay as usual: \(build)")
            }
        }
        XCTAssertTrue(cardHeading(plan.title).waitForAbsence(timeout: 10), app.debugDescription)
    }

    /// The ask, "i would consider a dropdown menu on the approve and build button, like how we did on critique", for "other
    /// things a user may want to override": the approval's menu opens from its chevron or by holding its words. A pick
    /// starts nothing, stands in the line above the buttons and is kept in the card's draft on the computer; Usual settings
    /// clears it; and the press files every build with exactly the picks.
    private func verifyBuildSettingsMenu() async throws {
        let plan = try await showBuildPlan()
        let approve = app.buttons["card-action-approve"].firstMatch
        let words = approve.label
        let usual = app.buttons["build-menu-usual"].firstMatch

        openBuildMenu(.chevron)
        picture("swipe-build-menu")
        tapOnPhone(app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)), steady: usual)
        XCTAssertTrue(usual.waitForAbsence(timeout: 10), "A tap outside must close the menu: \(app.debugDescription)")
        XCTAssertFalse(buildPicks.exists, "Closing the menu must pick nothing")

        pickBuildSetting("priority", "priority:high", picturing: "swipe-build-priority")
        waitForBuildPicks("High priority")
        // A card that pins its foot is named card-frame; one that scrolls whole is card-scroll.
        let whole = { [app] in
            let frame = app.descendants(matching: .any)["card-frame"].firstMatch
            return approve.frame.maxY <= (frame.exists ? frame : app.scrollViews["card-scroll"].firstMatch).frame.maxY
        }
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in whole() }, object: nil, timeout: 10), .completed,
                       "The line of picks must leave the approval whole on the card: \(app.debugDescription)")
        try await waitForBuildDraft(["priority": "high"])
        openStartTime()
        setStartTime()
        picture("swipe-build-time")
        tapOnPhone(app.buttons["build-start-cancel"].firstMatch)
        XCTAssertTrue(app.buttons["build-start-set"].waitForAbsence(timeout: 10), app.debugDescription)
        waitForBuildPicks("High priority")

        if UIDevice.current.userInterfaceIdiom == .pad {
            // docs/keyboard.md: Option-Command-1 opens the menu, the arrows move, Return picks and Escape closes. Usual
            // settings is the first row, so Down and Return clear the pick. The open menu takes these keys only from an
            // attached keyboard (`pressKeyThroughHome`).
            openBuildMenu(.keys)
            try await pressKeyThroughHome("escape")
            XCTAssertTrue(usual.waitForAbsence(timeout: 10), "Escape must close the menu: \(app.debugDescription)")
            waitForBuildPicks("High priority")
            openBuildMenu(.keys)
            try await pressKeyThroughHome("down")
            try await pressKeyThroughHome("return")
        } else {
            openBuildMenu(.chevron)
            tapOnPhone(usual)
        }
        XCTAssertTrue(buildPicks.waitForAbsence(timeout: 10), "Usual settings must clear the line: \(app.debugDescription)")
        try await waitForBuildDraft(nil)

        pickBuildSetting("model", "model:\(plan.modelKey)", opening: .hold)
        openStartTime()
        setStartTime()
        tapOnPhone(app.buttons["build-start-set"].firstMatch)
        waitForBuildPicks("Starts at 9:30 PM and \(plan.model)")
        pickBuildSetting("priority", "priority:high")
        pickBuildSetting("merging", "merging:own")
        waitForBuildPicks("Starts at 9:30 PM, \(plan.model), High priority and Merges on its own")
        XCTAssertEqual(approve.label, words, "A pick must leave the button's words as they are")
        let kept = try await waitForBuildDraft(["model": plan.modelKey, "priority": "high", "merging": "own",
                                                "start": ["time": "21:30", "zone": TimeZone.current.identifier]])
        XCTAssertEqual((kept["builds"] as? [Any])?.count, 0, "A pick must start nothing: \(kept)")
        XCTAssertTrue(kept["chosen"] is NSNull, "A pick must answer nothing: \(kept)")
        reveal(approve)
        app.scrollViews["card-scroll"].swipeUp()
        picture("swipe-build-picked")

        tapOnPhone(approve)
        try await undoRunsOut()
        let filed = try await waitForFiledBuilds()
        for build in filed["builds"] as? [[String: Any]] ?? [] {
            XCTAssertEqual(build["model"] as? String, plan.modelKey, "\(build)")
            XCTAssertEqual(build["priority"] as? Int, 1, "\(build)")
            XCTAssertEqual(build["merging"] as? Bool, true, "\(build)")
            let start = Date(timeIntervalSince1970: try XCTUnwrap(build["startAt"] as? Double, "\(build)") / 1000)
            XCTAssertGreaterThan(start, Date(), "A build must wait for the next 9:30 PM")
            XCTAssertEqual(Calendar.current.dateComponents([.hour, .minute], from: start), DateComponents(hour: 21, minute: 30))
        }
        XCTAssertTrue(cardHeading(plan.title).waitForAbsence(timeout: 10), app.debugDescription)
    }

    private struct BuildPlan { let title, model, modelKey: String }

    private var buildPicks: XCUIElement { app.descendants(matching: .any)["card-build-picks"].firstMatch }

    /// Puts a new plan of two builds up on the computer, and shows its card.
    private func showBuildPlan() async throws -> BuildPlan {
        let raised = try await home("swipe-build-plan")
        let plan = BuildPlan(title: try XCTUnwrap(raised["title"] as? String), model: try XCTUnwrap(raised["model"] as? String),
                             modelKey: try XCTUnwrap(raised["modelKey"] as? String))
        showCard(plan.title)
        waitForShownBodyRevealed()
        return plan
    }

    /// Opens the approval's menu from its chevron, by holding its words or, on an iPad, with Option-Command-1, and waits for
    /// the rows read from the computer.
    private func openBuildMenu(_ opening: MenuOpening) {
        let words = app.buttons["card-action-approve"].firstMatch
        let chevron = app.buttons["build-menu-approve"].firstMatch
        XCTAssertTrue(chevron.waitForPresence(timeout: 10), "The approval must carry a settings menu: \(app.debugDescription)")
        reveal(opening == .hold ? words : chevron)
        switch opening {
        case .chevron: tapOnPhone(chevron)
        case .hold: words.press(forDuration: 1.2)
        case .keys: app.typeKey("1", modifierFlags: [.command, .option])
        }
        let start = app.buttons["build-menu-row-start"].firstMatch
        XCTAssertTrue(waitForPhonePress(start, timeout: 10), "The menu must list the settings: \(app.debugDescription)")
        waitForSteadyTarget(start)
        // The approved plan: "Usual settings first", also when the menu opens above its button.
        XCTAssertLessThan(app.buttons["build-menu-usual"].firstMatch.frame.minY, start.frame.minY, "Usual settings must stand first: \(app.debugDescription)")
    }

    private func pickBuildSetting(_ row: String, _ choice: String, opening: MenuOpening = .chevron, picturing name: String? = nil) {
        openBuildMenu(opening)
        tapOnPhone(app.buttons["build-menu-row-\(row)"].firstMatch)
        let pick = app.buttons["build-menu-\(choice)"].firstMatch
        XCTAssertTrue(waitForPhonePress(pick, timeout: 10), "The \(row) row must list its choices: \(app.debugDescription)")
        if let name {
            waitForSteadyTarget(pick)
            picture(name)
        }
        tapOnPhone(pick)
    }

    private func openStartTime() {
        pickBuildSetting("start", "start:time")
        XCTAssertTrue(app.buttons["build-start-set"].waitForPresence(timeout: 10), "Start must open the time picker: \(app.debugDescription)")
    }

    /// Turns the open time picker to 9:30 PM.
    private func setStartTime() {
        let wheels = app.pickerWheels
        XCTAssertTrue(wheels.element(boundBy: 2).waitForPresence(timeout: 10), "The picker must be the system's own wheels: \(app.debugDescription)")
        for (index, value) in ["9", "30", "PM"].enumerated() { wheels.element(boundBy: index).adjust(toPickerWheelValue: value) }
        // A wheel still turning keeps the old reading, and Set would take it.
        let half = wheels.element(boundBy: 2)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in half.value as? String == "PM" }, object: nil, timeout: 10), .completed,
                       "The wheel must stop at PM: \(half.value ?? "nothing")")
        waitForSteadyTarget(half)
    }

    /// Waits until the line above the buttons reads exactly this.
    private func waitForBuildPicks(_ line: String) {
        // The system writes a no-break space before PM.
        let read = { [buildPicks] in buildPicks.exists ? buildPicks.label.replacingOccurrences(of: "\u{202F}", with: " ") : "no line" }
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in read() == line }, object: nil, timeout: 10), .completed,
                       "The line above the buttons must read \"\(line)\": \(read())")
    }

    /// Waits until the computer keeps exactly these picks on the card's draft, none for nil, and answers what it holds.
    @discardableResult private func waitForBuildDraft(_ settings: [String: Any]?) async throws -> [String: Any] {
        func held(_ state: [String: Any]) -> [String: Any]? { (state["draft"] as? [String: Any])?["settings"] as? [String: Any] }
        func same(_ state: [String: Any]) -> Bool { held(state).map { NSDictionary(dictionary: $0) } == settings.map { NSDictionary(dictionary: $0) } }
        let state = try await readPhoneUntil(10, read: { try await home("swipe-build-state", method: "GET") }, until: same)
        XCTAssertTrue(same(state), "The computer's draft must hold \(settings ?? [:]): \(state)")
        return state
    }

    /// Waits until the approval filed the plan's two builds, and answers what they hold.
    private func waitForFiledBuilds() async throws -> [String: Any] {
        let state = try await readPhoneUntil(20, read: { try await home("swipe-build-state", method: "GET") }) { ($0["builds"] as? [Any])?.count == 2 }
        XCTAssertEqual(state["chosen"] as? String, "approve", "\(state)")
        XCTAssertEqual((state["builds"] as? [Any])?.count, 2, "The approval must file both builds: \(state)")
        return state
    }
}
