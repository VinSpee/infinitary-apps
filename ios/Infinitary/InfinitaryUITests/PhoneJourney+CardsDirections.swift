import XCTest

/// The cards-directions part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// The captain: "unify them to just render the direction as a link", "click will open the knowledge panel and see the
    /// direction", and their answer for the phones, that a tap "Shows the words beside the link, with Open in Knowledge".
    /// Data: the test home's real core (tests/helpers/phoneCardDirections.ts) keeps two directions, one with a line break
    /// and one of 42 lines, and puts up a card naming both and an id nothing answers to. Completion: each kept id is a
    /// link and the other stays text; a tap shows the direction's id, facts and whole words beside its link, and no Open
    /// in Knowledge while the computer serves no Knowledge panel; the long one scrolls to its last line; Tab reaches the
    /// link, Return shows its words and Escape closes them; once Knowledge is served, Open in Knowledge puts its browser
    /// at the front of Home on that direction; in Arabic the words still open by their link;
    /// and the card brought back as a past card links the id too.
    func testCardDirections() async throws {
        try await launchJoined()
        let fixture = try await home("direction-card")
        let words = { (name: String) throws -> String in try XCTUnwrap(fixture[name] as? String) }
        let title = try words("title"), short = try words("short"), long = try words("long")
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        picture("0-card-names-directions")

        // Section: the kept ids are links, and the one nothing answers to is words.
        XCTAssertTrue(directionLink(short).waitForPresence(timeout: 20), "\(short) is no link\n\(app.debugDescription)")
        XCTAssertTrue(directionLink(long).exists, app.debugDescription)
        XCTAssertFalse(directionLink(try words("unknown")).exists, "An id the computer does not know stays text")

        // Section: a tap shows the words beside the link, with no way to a Knowledge panel the computer does not serve.
        try await pressDirectionLink(short, words: try words("shortWords"))
        XCTAssertTrue(app.staticTexts["card-direction-facts"].label.hasPrefix("Everywhere\u{2003}Instruction"), app.debugDescription)
        XCTAssertFalse(app.buttons["card-direction-open"].exists, "No Knowledge panel is served yet\n\(app.debugDescription)")
        expectWordsBeside(directionLink(short))
        picture("1-words-beside-the-link")
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(app.staticTexts["card-direction-id"].waitForAbsence(timeout: 10), "Escape closes the words\n\(app.debugDescription)")

        // Section: from the keyboard, Tab reaches the link, Return shows the words and Escape closes them.
        let body = app.webViews.matching(identifier: "card-body").firstMatch
        let focused = body.staticTexts["focused: Direction \(long.dropFirst(2))"].firstMatch
        for _ in 0..<12 where !focused.exists {
            try await pressKeyThroughHome("tab")
            // Another Tab before a late reading of the page's line would leave the link.
            _ = focused.waitForPresence(timeout: 10)
        }
        XCTAssertTrue(focused.exists, "Tab never reached \(long)\n\(app.debugDescription)")
        picture("2-link-focused")
        try await pressKeyThroughHome("return")
        XCTAssertTrue(app.staticTexts["card-direction-id"].waitForPresence(timeout: 10), "Return shows the words\n\(app.debugDescription)")
        XCTAssertEqual(app.staticTexts["card-direction-id"].label, long)

        // Section: the long direction's words are whole, and scroll inside the popover to their last line.
        let longWords = app.staticTexts["card-direction-words"]
        XCTAssertEqual(longWords.label, try words("longWords"))
        waitForSteadyTarget(longWords)
        let screen = app.windows.firstMatch.frame
        XCTAssertGreaterThan(longWords.frame.maxY, screen.maxY, "The long words fit the screen, so nothing scrolls")
        picture("3-long-words")
        let view = app.scrollViews.containing(.staticText, identifier: "card-direction-words").firstMatch
        for _ in 0..<12 where longWords.frame.maxY > view.frame.maxY + 1 {
            // XCTest reads no visible frame for a popover's scroll view, so the finger goes by the window's points.
            let frame = view.frame
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.maxY - 40))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.minY + 20)))
            waitForSteadyTarget(longWords)
        }
        XCTAssertLessThanOrEqual(longWords.frame.maxY, view.frame.maxY + 1, "The words scroll to their last line")
        picture("4-long-words-end")
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(app.staticTexts["card-direction-id"].waitForAbsence(timeout: 10), "Escape closes the words\n\(app.debugDescription)")

        // Section: once the computer serves Knowledge, the words offer it, and it opens at the front of Home on the direction.
        _ = try await home("direction-card-panel", budget: 120)
        let open = app.buttons["card-direction-open"]
        try await pressDirectionLink(short, words: try words("shortWords"))
        XCTAssertTrue(open.waitForPresence(timeout: 30), "Open in Knowledge never came\n\(app.debugDescription)")
        try await appearances("5-open-in-knowledge", showing: open)
        tapOnPhone(open)
        let browser = app.otherElements["panel-card-knowledge-browser"]
        XCTAssertTrue(browser.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(app.staticTexts["card-direction-id"].exists, "The words close as Knowledge opens")
        let first = try XCTUnwrap(try words("shortWords").split(separator: "\n").first.map(String.init))
        let shown = browser.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", first)).firstMatch
        XCTAssertTrue(shown.waitForPresence(timeout: 60), "Knowledge never showed \(short)\n\(app.debugDescription)")
        waitForSteadyTarget(shown)
        picture("6-knowledge-on-the-direction")
        tapOnPhone(app.buttons["panel-card-hide"])
        XCTAssertTrue(browser.waitForAbsence(timeout: 10), app.debugDescription)

        // Section: right to left, the words open by their link, not at its mirrored place.
        try await relaunch(["-AppleLanguages", "(ar)", "-AppleLocale", "ar"])
        waitForShownBodyRevealed()
        XCTAssertTrue(directionLink(short).waitForPresence(timeout: 20), app.debugDescription)
        try await pressDirectionLink(short, words: try words("shortWords"))
        expectWordsBeside(directionLink(short))
        picture("7-arabic")
        try await relaunch(englishPhone)

        // Section: a past card links its directions too.
        _ = try await home("direction-card-past")
        XCTAssertTrue(app.staticTexts["Past"].waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        XCTAssertTrue(directionLink(short).waitForPresence(timeout: 20), app.debugDescription)
        try await pressDirectionLink(short, words: try words("shortWords"))
        picture("8-past-card")

        // Section: words longer than the popover's room leave Open in Knowledge in reach under them.
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(app.staticTexts["card-direction-id"].waitForAbsence(timeout: 10), app.debugDescription)
        try await pressDirectionLink(long, words: try words("longWords"))
        XCTAssertGreaterThan(longWords.frame.maxY, app.windows.firstMatch.frame.maxY, "The long words fit the screen, so nothing scrolls")
        XCTAssertTrue(open.isHittable, "Long words push Open in Knowledge out of reach\n\(app.debugDescription)")
        picture("9-long-words-open")
    }

    /// The shown body's link for a direction, by the name a screen reader reads: English's whole, another language's id.
    private func directionLink(_ id: String) -> XCUIElement {
        app.webViews.matching(identifier: "card-body").firstMatch.links
            .matching(app.launchArguments.contains("(ar)") ? NSPredicate(format: "label CONTAINS %@", id) : NSPredicate(format: "label == %@", "Direction \(id)")).firstMatch
    }

    private func pressDirectionLink(_ id: String, words: String) async throws {
        reveal(directionLink(id))
        tapOnPhone(directionLink(id))
        let head = app.staticTexts["card-direction-id"]
        XCTAssertTrue(head.waitForPresence(timeout: 10), "A tap on \(id) showed no words\n\(app.debugDescription)")
        XCTAssertEqual(head.label, id)
        XCTAssertEqual(app.staticTexts["card-direction-words"].label, words)
    }

    /// The words sit by their link, on whichever side the system chose: level with the link's middle on that side, never across it.
    private func expectWordsBeside(_ link: XCUIElement) {
        let head = app.staticTexts["card-direction-id"], words = app.staticTexts["card-direction-words"]
        waitForSteadyTarget(head)
        let near: ClosedRange<CGFloat> = 0...80, at = link.frame, shown = head.frame.union(words.frame)
        let underOrOver = near.contains(shown.minY - at.maxY) || near.contains(at.minY - shown.maxY)
        let leftOrRight = near.contains(shown.minX - at.maxX) || near.contains(at.minX - shown.maxX)
        XCTAssertTrue((underOrOver && (shown.minX...shown.maxX).contains(at.midX)) || (leftOrRight && (shown.minY...shown.maxY).contains(at.midY)),
                      "The words are not beside their link: \(link.frame), \(head.frame), \(words.frame)")
    }
}
