import Foundation
import Testing
@testable import InfinitaryKit

/// INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
/// add", which the approved plan for its tabs carries to every press of Find, Added and Mine. Android's
/// `PhoneCommunityTest` holds the same. INF-19771 gives the phones an item's own page and a panel's picture: "The phones ask
/// the first mate's computer for pages and pictures", and "A computer too old to answer says so in place of the page".
@MainActor @Suite struct PhoneCommunityTests {
    private typealias Press = PhoneCommunityPage.Press

    /// A computer's end of one connection: it greets the phone with `access` and what it can answer, answers Community's
    /// reads and presses as the first mate's computer does, and keeps the presses that reach it. A silent one never greets.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let access: String, answers: [String], silent: Bool
        private let lock = NSLock()
        private var asked: [String] = []
        private var looks: [(frame: Int, id: String)] = []
        private let holdsLooks: Bool
        private let look: [String: String]
        private var mine: [[String: String]] = []
        private var mineAsks: [String] = []
        private var heldCopies: [(frame: Int, mine: [[String: String]])] = []
        private let holdsCopies: Bool

        init(access: String = "full", answers: [String], silent: Bool = false, holdsLooks: Bool = false, holdsCopies: Bool = false,
             look: [String: String] = ["state": "refused", "why": "withdrawn"]) {
            self.holdsLooks = holdsLooks
            self.holdsCopies = holdsCopies
            self.look = look
            self.access = access; self.answers = answers; self.silent = silent
            socket = home.connect()
        }

        /// The presses that reached it since they were last taken, each as its channel and what it named.
        func taken() -> [String] { lock.withLock { defer { asked = [] }; return asked } }

        /// What it answers for the items the person made, from now on.
        func holds(mine rows: [[String: String]]) { lock.withLock { mine = rows } }

        /// How Mine was asked for since that was last taken: `mine`, or `copies` and whether GitHub was to be read, with
        /// `list` for each time the public list was to be read again.
        func takenMine() -> [String] { lock.withLock { defer { mineAsks = [] }; return mineAsks } }

        /// The asks for the copies it holds, each with the items as they stood when it was asked.
        var copiesHeld: Int { lock.withLock { heldCopies.count } }

        func releaseCopies(at index: Int) throws {
            let held = lock.withLock { heldCopies.remove(at: index) }
            try say(["t": "result", "id": held.frame, "ok": true, "value": ["items": held.mine, "unmatched": [Any]()]])
        }

        /// The looks it holds unanswered, the oldest first.
        var held: Int { lock.withLock { looks.count } }

        /// Answers one it holds with a file that says whose it is.
        func release(newest: Bool) throws {
            let look = lock.withLock { newest ? looks.removeLast() : looks.removeFirst() }
            try say(["t": "result", "id": look.frame, "ok": true, "value": ["state": "runbook", "files": [["name": "guide.md", "text": look.id]]]])
        }

        private var asksOfItems: [String: Any] {
            [
                PhoneRequest.listingLook.rawValue: look,
                PhoneRequest.listingPicture.rawValue: ["png": Data("picture".utf8).base64EncodedString()],
            ]
        }
        private static var reads: [String: Any] {
            [
                PhoneRequest.listingFind.rawValue: [
                    "state": "ready", "readAt": 1_798_000_000_000, "shared": ["panel": 0, "runbook": 0],
                    "found": ["panel": 0, "runbook": 0], "rows": [Any](),
                ],
                PhoneRequest.star.rawValue: ["starred": false],
                PhoneRequest.runbooks.rawValue: [Any](),
                PhoneRequest.addedPanels.rawValue: [Any](),
            ]
        }
        private static var presses: [String: Any] {
            [
                PhoneRequest.listingAdd.rawValue: ["state": "asking", "cardId": "card-add"],
                PhoneRequest.addedUpdate.rawValue: ["went": "asking", "card": "card-update"],
                PhoneRequest.addedTurnOn.rawValue: [Any](),
                PhoneRequest.runbookRemove.rawValue: [Any](),
                PhoneRequest.addedPanelRemove.rawValue: [Any](),
                PhoneRequest.listingsLink.rawValue: ["done": true],
                PhoneRequest.share.rawValue: ["started": true, "taskId": "task-1", "title": "Share", "already": false],
            ]
        }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard !silent, case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            func answer(_ value: Any) throws { try say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": value]) }
            let channel = frame["channel"] as? String ?? ""
            if frame["t"] as? String == "hello" {
                try say(["t": "welcome", "epoch": UUID().uuidString, "seq": 0, "catchUp": "reload", "access": access,
                         "protocolVersion": PhoneContract.version, "changes": [PhoneContract.catchUpShown] + answers])
            } else if holdsLooks, channel == PhoneRequest.listingLook.rawValue {
                let id = (frame["args"] as? [Any])?.first as? String ?? ""
                lock.withLock { looks.append((frame["id"] as? Int ?? 0, id)) }
            } else if let said = Self.presses[channel] ?? asksOfItems[channel] {
                let args = frame["args"] as? [Any] ?? []
                let named = (args.first as? String) ?? (args.first as? [String: Any]).map { item in
                    ["act", "listing", "kind", "id", "ask"].compactMap { item[$0] as? String }.joined(separator: " ")
                } ?? ""
                lock.withLock { asked.append("\(channel) \(named)") }
                try answer(said)
            } else if channel == PhoneRequest.listingsMine.rawValue {
                try answer(lock.withLock { mineAsks.append("mine"); return mine })
            } else if channel == PhoneRequest.listingsCopies.rawValue {
                let fresh = (frame["args"] as? [Any])?.first as? Bool ?? false
                let items = lock.withLock {
                    mineAsks.append("copies \(fresh)")
                    if holdsCopies { heldCopies.append((frame["id"] as? Int ?? 0, mine)) }
                    return mine
                }
                if !holdsCopies { try answer(["items": items, "unmatched": [Any]()]) }
            } else if let said = Self.reads[channel] {
                if ((frame["args"] as? [Any])?.first as? [String: Any])?["read"] as? String == "newest" { lock.withLock { mineAsks.append("list") } }
                try answer(said)
            } else {
                try await socket.send(message)
            }
        }
        private func say(_ frame: [String: Any]) throws {
            socket.deliver(String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            try #require(ContinuousClock.now < deadline, "Waited too long for \(what)")
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    private struct Case: CustomStringConvertible {
        let access: String, inReach: Bool, finds: Bool, keeps: Bool, opened: Bool
        var description: String {
            "access \(access), \(inReach ? "in reach" : "out of reach"), Find \(finds ? "answered" : "too new"), Added and Mine \(keeps ? "answered" : "too new"), \(opened ? "read before" : "unread")"
        }
        static let all = ["full", "read"].flatMap { access in
            [true, false].flatMap { inReach in
                [true, false].flatMap { finds in
                    [true, false].flatMap { keeps in
                        [true, false].map { Case(access: access, inReach: inReach, finds: finds, keeps: keeps, opened: $0) }
                    }
                }
            }
        }
    }

    /// Every press a side offers, what it sends the computer, and the card its answer names.
    private static let presses: [(side: PhoneCommunity.Side, press: Press, sends: String, card: String?)] = [
        (.find, press(.add, "runbook"), "\(PhoneRequest.listingAdd.rawValue) item", "card-add"),
        (.find, press(.update, "panel"), "\(PhoneRequest.addedUpdate.rawValue) item", "card-update"),
        (.added, press(.update, "runbook"), "\(PhoneRequest.addedUpdate.rawValue) item", "card-update"),
        (.added, press(.turnOn, "panel"), "\(PhoneRequest.addedTurnOn.rawValue) item", nil),
        (.added, press(.remove, "runbook"), "\(PhoneRequest.runbookRemove.rawValue) item", nil),
        (.added, press(.remove, "panel"), "\(PhoneRequest.addedPanelRemove.rawValue) item", nil),
        (.mine, press(.share, "panel"), "\(PhoneRequest.share.rawValue) panel item", nil),
        (.mine, press(.takeBack, "runbook"), "\(PhoneRequest.share.rawValue) runbook item take-back", nil),
    ]
    private static func press(_ kind: Press.Kind, _ item: String) -> Press {
        Press(kind: kind, id: "item", item: item, label: "", name: "", ask: nil, change: nil)
    }

    private struct CopyCase: CustomStringConvertible {
        let access: String, inReach: Bool, keeps: Bool, links: Bool, brings: Bool, opened: Bool
        var description: String {
            "access \(access), \(inReach ? "in reach" : "out of reach"), Mine \(keeps ? "answered" : "too new"), copies \(links ? "answered" : "too new"), bringing \(brings ? "answered" : "too new"), \(opened ? "read before" : "unread")"
        }
        static let all = (0..<64).map { index in
            func bit(_ place: Int) -> Bool { index >> place & 1 == 0 }
            return CopyCase(access: bit(0) ? "full" : "read", inReach: bit(1), keeps: bit(2), links: bit(3), brings: bit(4), opened: bit(5))
        }
    }

    /// The presses only a computer that knows shared copies takes, and what each sends.
    private static let copyPresses: [(press: Press, sends: String)] = [
        (press(.bring, "runbook"), "\(PhoneRequest.share.rawValue) runbook item bring"),
        (linked(.keep, ["act": .string("keep"), "item": .object(["kind": .string("panel"), "id": .string("item")]), "seen": .string("seen")]),
         "\(PhoneRequest.listingsLink.rawValue) keep"),
        (linked(.match, ["act": .string("match"), "listing": .string("listed"), "item": .string("item")]),
         "\(PhoneRequest.listingsLink.rawValue) match listed"),
        (linked(.unlink, ["act": .string("match"), "listing": .string("listed"), "item": .null]),
         "\(PhoneRequest.listingsLink.rawValue) match listed"),
    ]
    private static func linked(_ kind: Press.Kind, _ change: [String: PhoneJSON]) -> Press {
        Press(kind: kind, id: "item", item: "panel", label: "", name: "", ask: nil, change: .object(change))
    }

    /// INF-21958's approved plan: "The first mate's computer answers everything; the phone reads nothing from GitHub
    /// itself", and "With an older first mate's computer, Mine reads as it does now".
    /// Formal verification, bounded check: each access the computer gives × in reach or out of reach × one that has Mine or
    /// is too old for it × one that says how copies stand or is too old to × one that brings GitHub's changes or is too old
    /// to × Mine read before or not × each of the 4 presses, 256 cases, on the real session. The rule: a phone asks how
    /// copies stand, keeps a change, links a listing or brings a change only of a computer that lists it, in reach, and
    /// presses only with full access; of any other that has Mine it asks for the items alone.
    @Test func whatNeedsASharedCopyGoesOnlyToAComputerThatKnowsOne() async throws {
        #expect(CopyCase.all.count * Self.copyPresses.count == 256)
        for one in CopyCase.all {
            var computers: [Computer] = []
            let answers = [PhoneContract.communityFind] + (one.keeps ? [PhoneContract.communityTabs] : [])
                + (one.links ? [PhoneContract.linkedCopies] : []) + (one.brings ? [PhoneContract.bringShared] : [])
            let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                          phone: nil, sampleHome: nil, dialer: {
                let computer = Computer(access: one.access, answers: answers, silent: !computers.isEmpty)
                computers.append(computer)
                return computer
            })
            let community = PhoneCommunity(session: session, script: nil)
            session.start()
            defer { session.stop() }
            try await until("the first board, \(one)") { session.readsCurrent }
            if one.opened {
                await community.choose(.mine)
                await community.choose(.find)
                _ = computers[0].takenMine()
            }
            if !one.inReach {
                computers[0].cancel(with: .goingAway, reason: nil)
                try await until("out of reach, \(one)") { session.contact != "in-reach" }
            }
            await community.choose(.mine)
            let asks = !one.inReach || !one.keeps ? [] : one.links ? ["copies false", "copies true"] : ["mine"]
            #expect(computers.flatMap { $0.takenMine() } == asks, "Opening Mine, \(one)")
            for (press, sends) in Self.copyPresses {
                _ = await community.press(press, on: "row")
                let goes = one.access == "full" && one.inReach && one.keeps && (press.kind == .bring ? one.brings : one.links)
                #expect(computers.flatMap { $0.taken() } == (goes ? [sends] : []), "\(press.kind), \(one)")
            }
        }
    }

    /// Opening Mine draws what the computer last knew, then what it read on GitHub since; Android's `PhoneCommunityTest`
    /// tries every order of these answers.
    @Test func anAnswerFromBeforeNeverCoversANewerOneInMine() async throws {
        func made(_ version: String) -> [[String: String]] { [["kind": "panel", "id": "tides", "name": "Tides", "stands": "shared", "version": version]] }
        let computer = Computer(answers: [PhoneContract.communityFind, PhoneContract.communityTabs, PhoneContract.linkedCopies], holdsCopies: true)
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        let script = Self.summing("(input.mine || []).map(function (one) { return one.version }).join()")
        let community = PhoneCommunity(session: session, script: try #require(script))
        session.start()
        defer { session.stop() }
        try await until("the first board") { session.readsCurrent }
        computer.holds(mine: made("1"))
        let opening = Task { await community.choose(.mine) }
        try await until("what the computer knew") { computer.copiesHeld == 1 }
        try computer.releaseCopies(at: 0)
        try await until("the ask of GitHub") { computer.copiesHeld == 1 && community.page?.summary == "1" }
        // Something changes, and is read, while GitHub still answers of before.
        computer.holds(mine: made("2"))
        let reading = Task { await community.read(fresh: false) }
        try await until("the later ask") { computer.copiesHeld == 2 }
        try computer.releaseCopies(at: 1)
        await reading.value
        #expect(community.page?.summary == "2")
        try computer.releaseCopies(at: 0)
        try await until("an ask of what the computer kept from GitHub") { computer.copiesHeld == 1 }
        #expect(community.page?.summary == "2", "The answer from before covered the newer one")
        computer.holds(mine: made("3"))
        try computer.releaseCopies(at: 0)
        await opening.value
        #expect(community.page?.summary == "2")
        #expect(computer.takenMine() == ["copies false", "copies true", "copies false", "copies false"])
    }

    /// INF-21958's approved plan has the phones say what the computer says: once a share task closed, its window reads the
    /// public list again and Mine after it, whichever answer said so. Here the read of GitHub is the first to say it.
    @Test func aShareThatClosedAsGitHubAnsweredHasTheListReadAgain() async throws {
        func made(_ version: String, open: String? = nil) -> [[String: String]] {
            [["kind": "panel", "id": "tides", "name": "Tides", "stands": "shared", "version": version].merging(open.map { ["open": $0] } ?? [:]) { $1 }]
        }
        let computer = Computer(answers: [PhoneContract.communityFind, PhoneContract.communityTabs, PhoneContract.linkedCopies], holdsCopies: true)
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        let community = PhoneCommunity(session: session, script: try #require(Self.summing("(input.mine || []).map(function (one) { return one.version }).join()")))
        session.start()
        defer { session.stop() }
        try await until("the first board") { session.readsCurrent }
        computer.holds(mine: made("1", open: "share"))
        let opening = Task { await community.choose(.mine) }
        try await until("what the computer knew") { computer.copiesHeld == 1 }
        computer.holds(mine: made("1"))
        try computer.releaseCopies(at: 0)
        try await until("the ask of GitHub") { computer.copiesHeld == 1 && community.page?.summary == "1" }
        computer.holds(mine: made("2"))
        try computer.releaseCopies(at: 0)
        try await until("Mine after the list") { computer.copiesHeld == 1 }
        try computer.releaseCopies(at: 0)
        await opening.value
        #expect(computer.takenMine() == ["copies false", "copies true", "list", "copies false"])
        #expect(community.page?.summary == "2")
    }

    /// INF-21958's approved plan: a new version made by a computer from before versions kept GitHub's changes could undo
    /// them, so the page is told which of the two later changes its computer lists.
    @Test func thePageHearsWhatItsComputerCanDoWithASharedCopy() async throws {
        for (brings, keeps) in [(false, false), (true, false), (false, true), (true, true)] {
            let computer = Computer(answers: [PhoneContract.communityTabs, PhoneContract.linkedCopies]
                + (brings ? [PhoneContract.bringShared] : []) + (keeps ? [PhoneContract.versionKeepsGitHub] : []))
            let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                          phone: nil, sampleHome: nil, dialer: { computer })
            let community = PhoneCommunity(session: session, script: try #require(Self.summing("'brings ' + input.copies.brings + ', keeps ' + input.copies.keepsGitHub")))
            session.start()
            defer { session.stop() }
            try await until("the first board") { session.readsCurrent }
            await community.choose(.mine)
            #expect(community.page?.summary == "brings \(brings), keeps \(keeps)")
        }
    }

    /// A page whose summary stands in for its rows: what `reading` makes of the `input` it was handed.
    private static func summing(_ reading: String) -> PhoneSettingsWords? {
        PhoneSettingsWords(script: """
        var PhoneSettingsWords = { page: function (name, text) { var input = JSON.parse(text); return JSON.stringify({ summary: \(reading), sections: [] }) } }
        """)
    }

    /// Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
    /// computer that has Find or is too old for it × one that has Added and Mine or is too old for them × each side read
    /// before or not × each of the 8 presses the sides offer, 256 cases, on the real session. The rule: a phone sends a
    /// press only in reach of a computer that answers its side and lets the phone change things.
    @Test func aPhoneThatMayOnlyReadOrIsOutOfReachSendsNoPress() async throws {
        #expect(Case.all.count * Self.presses.count == 256)
        for one in Case.all {
            var computers: [Computer] = []
            let answers = (one.finds ? [PhoneContract.communityFind] : []) + (one.keeps ? [PhoneContract.communityTabs] : [])
            let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                          phone: nil, sampleHome: nil, dialer: {
                let computer = Computer(access: one.access, answers: answers, silent: !computers.isEmpty)
                computers.append(computer)
                return computer
            })
            let community = PhoneCommunity(session: session, script: nil)
            session.start()
            defer { session.stop() }
            try await until("the first board, \(one)") { session.readsCurrent }
            if one.opened {
                for side in PhoneCommunity.Side.allCases { await community.choose(side) }
                await community.choose(.find)
                await community.read(fresh: true)
            }
            if !one.inReach {
                computers[0].cancel(with: .goingAway, reason: nil)
                try await until("out of reach, \(one)") { session.contact != "in-reach" }
            }
            for (side, press, sends, card) in Self.presses {
                await community.choose(side)
                let raised = await community.press(press, on: "row")
                let goes = one.access == "full" && one.inReach && (side == .find ? one.finds : one.keeps)
                #expect(computers.flatMap { $0.taken() } == (goes ? [sends] : []), "\(press.kind) on \(side), \(one)")
                #expect(raised == (goes ? card : nil), "\(press.kind) on \(side), \(one)")
            }
        }
    }

    private struct ItemCase: CustomStringConvertible {
        let access: String, inReach: Bool, items: Bool, pictures: Bool, read: Bool
        var description: String {
            "access \(access), \(inReach ? "in reach" : "out of reach"), pages \(items ? "answered" : "too new"), pictures \(pictures ? "answered" : "too new"), \(read ? "read before" : "unread")"
        }
        static let all = ["full", "read"].flatMap { access in
            [true, false].flatMap { inReach in
                [true, false].flatMap { items in
                    [true, false].flatMap { pictures in
                        [true, false].map { ItemCase(access: access, inReach: inReach, items: items, pictures: pictures, read: $0) }
                    }
                }
            }
        }
    }

    /// Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
    /// computer that answers an item's page or is too old to × one that hands over a panel's picture or is too old to × both
    /// read before or not, 32 cases, on the real session. The rule: a phone asks for an item's page or a picture only in reach
    /// of a computer that answers it, and never again for a picture it holds.
    @Test func aPageAndAPictureAreAskedOnlyOfAComputerThatAnswersThem() async throws {
        #expect(ItemCase.all.count == 32)
        let item = PhoneCommunityPage.Open(id: "item", kind: "panel", name: "Item", author: nil)
        let page = "\(PhoneRequest.listingLook.rawValue) item", picture = "\(PhoneRequest.listingPicture.rawValue) item"
        for one in ItemCase.all {
            var computers: [Computer] = []
            let answers = [PhoneContract.communityFind] + (one.items ? [PhoneContract.communityItemPages] : []) + (one.pictures ? [PhoneContract.listedPictures] : [])
            let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                          phone: nil, sampleHome: nil, dialer: {
                let computer = Computer(access: one.access, answers: answers, silent: !computers.isEmpty)
                computers.append(computer)
                return computer
            })
            let community = PhoneCommunity(session: session, script: nil)
            session.start()
            defer { session.stop() }
            try await until("the first board, \(one)") { session.readsCurrent }
            if one.read {
                await community.open(item)
                _ = await community.picture("print", of: "item")
                community.back()
                _ = computers[0].taken()
            }
            if !one.inReach {
                computers[0].cancel(with: .goingAway, reason: nil)
                try await until("out of reach, \(one)") { session.contact != "in-reach" }
            }
            await community.open(item)
            #expect(computers.flatMap { $0.taken() } == (one.inReach && one.items ? [page] : []), "The page, \(one)")
            let drawn = await community.picture("print", of: "item")
            let kept = one.read && one.pictures
            #expect(computers.flatMap { $0.taken() } == (one.inReach && one.pictures && !kept ? [picture] : []), "The picture, \(one)")
            #expect((drawn != nil) == (kept || one.inReach && one.pictures), "The picture, \(one)")
        }
    }

    /// INF-21991: a panel shared under another name ("computers, listed as infinitary-panel-computers") opens its listing's
    /// page from Mine, and that page follows its row as an item shared under its own name does.
    @Test func aRenamedItemsPageFollowsItsRowInMine() async throws {
        let computer = Computer(answers: [PhoneContract.communityFind, PhoneContract.communityTabs, PhoneContract.communityItemPages],
                                look: ["state": "panel"])
        let row = ["kind": "panel", "id": "computers", "name": "Computers", "listing": "infinitary-panel-computers", "stands": "shared", "version": "1.0.0"]
        computer.holds(mine: [row])
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        let community = PhoneCommunity(session: session, script: nil)
        session.start()
        defer { session.stop() }
        try await until("the first board") { session.readsCurrent }
        let page = "\(PhoneRequest.listingLook.rawValue) infinitary-panel-computers"
        await community.choose(.mine)
        await community.open(PhoneCommunityPage.Open(id: "infinitary-panel-computers", kind: "panel", name: "Computers", author: nil))
        #expect(computer.taken() == [page])
        await community.read(fresh: false)
        #expect(computer.taken() == [], "Nothing changed, so the page is not asked for again")
        computer.holds(mine: [row.merging(["version": "1.1.0"]) { $1 }])
        await community.read(fresh: false)
        #expect(computer.taken() == [page], "A new version went live")
        computer.holds(mine: [row.merging(["version": "1.1.0", "stands": "taken-back"]) { $1 }])
        await community.read(fresh: false)
        #expect(computer.taken() == [page], "The listing was taken back")
    }

    private enum Step: CaseIterable { case openFirst, openSecond, back, answerOldest, answerNewest }

    /// Formal verification, bounded check: every order of four steps among opening one item, opening another, going back, and
    /// the computer answering the oldest or the newest look it holds, 625 orders, on the real session. The rule: an item's page
    /// shows only what was answered for the opening it stands for, whatever order the answers come in.
    @Test func aLateLookNeverCoversTheItemOpenedSince() async throws {
        let computer = Computer(answers: [PhoneContract.communityFind, PhoneContract.communityItemPages], holdsLooks: true)
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        let community = PhoneCommunity(session: session, script: nil)
        session.start()
        defer { session.stop() }
        try await until("the first board") { session.readsCurrent }
        let steps = Step.allCases
        let orders = (0..<625).map { order in [order / 125, order / 25 % 5, order / 5 % 5, order % 5].map { steps[$0] } }
        for order in orders {
            community.restart()
            // Each look asked and not yet answered, and the one the page now shown stands for.
            var waiting: [(turn: Int, id: String, done: Task<Void, Never>)] = [], turn = 0
            var shown: (turn: Int, answer: String?)?
            for step in order {
                switch step {
                case .openFirst, .openSecond:
                    let id = step == .openFirst ? "first" : "second"
                    turn += 1
                    shown = (turn, nil)
                    let opening = Task { await community.open(PhoneCommunityPage.Open(id: id, kind: "runbook", name: id, author: nil)) }
                    waiting.append((turn, id, opening))
                    try await until("the look, \(order)") { computer.held == waiting.count }
                case .back:
                    community.back()
                    shown = nil
                case .answerOldest, .answerNewest:
                    guard !waiting.isEmpty else { continue }
                    let answered = step == .answerNewest ? waiting.removeLast() : waiting.removeFirst()
                    try computer.release(newest: step == .answerNewest)
                    await answered.done.value
                    if shown?.turn == answered.turn { shown?.answer = answered.id }
                }
                // A file opens only from the look the page holds.
                community.read(file: "guide.md")
                #expect(community.file?.text == shown?.answer, "\(step) in \(order)")
                if community.file != nil { community.back() }
            }
            for left in waiting {
                try computer.release(newest: false)
                await left.done.value
            }
        }
    }
}
