import CryptoKit
import Foundation
import Security
import Testing
@testable import InfinitaryKit

/// INF-1250's finding in INF-1109's PhoneSecrets: a phone that could not read its kept approval key while it was
/// locked reads that key again when the person turns on Approves secret uses once it is unlocked, so the computer keeps
/// the enrollment it holds instead of asking to enroll a replacement. Only a record the phone refuses is replaced.
/// The Keychain stand-in answers as the phone's Keychain does; the home stand-in answers as the home's
/// SecretsSettings.approvals and enroll do (src/core/secrets/settings.ts).
@MainActor struct PhoneSecretsTests {
    /// One computer with Secrets set up and open. It offers to enroll a key only when it does not already hold
    /// that key for that device, and says which key it holds for the device a phone names.
    @MainActor final class Home: SecretsHome {
        let computerName = "Studio Mac mini"
        var enrolled: (device: String, key: String)?
        /// The uses waiting now, each as SecretsSettings.approvals describes it.
        var waiting: [[String: Any]] = []
        /// The person turned this phone's switch on in Settings → Devices, as SecretsSettings.approvals says.
        var asked: Bool?
        /// The waiting brings that give kept keys to their program, as SecretsSettings.approvals lists them.
        var brings: [[String: Any]]?
        /// While the computer cannot confirm the person, the phones and Macs set up to allow there, as
        /// SecretsSettings.approvals lists them.
        var approvers: [String]?
        /// The decision formats the computer reads beyond format 1, as SecretsSettings.approvals lists them.
        var formats: [String]?
        /// Each decision the phone sent, as SecretsSettings.decideRemotely receives it.
        private(set) var decided: [[String: Any]] = []
        private(set) var offered: [String] = []
        /// Runs when a key is offered, before the answer arrives: the home's card raises a Secrets change then.
        var onEnroll: () -> Void = {}
        /// While set, each approvals read takes the answer as the home holds it when asked, and sends it only when
        /// `answerHeld` lets it go: the home answers each read on its own, in any order.
        var holdsReads = false
        private var held: [CheckedContinuation<Bool, Never>?] = []
        var heldReads: Int { held.count }
        func answerHeld(_ read: Int, fails: Bool = false) { held[read]?.resume(returning: !fails); held[read] = nil }
        /// While set, each approvals read is refused, as a home whose list fails answers it.
        var failsReads = false
        /// How many times the list was asked for.
        private(set) var reads = 0
        var useCards: [String] = []

        func request<T: Decodable & Sendable>(_ channel: PhoneRequest, args: [Any], as: T.Type) async throws -> T {
            let input = try #require(args.first as? [String: Any])
            if channel == .secretDecide {
                decided.append(input)
                return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: ["state": "executing"]))
            }
            let device = try #require(input["device"] as? String)
            switch channel {
            case .secretApprovals: break
            case .secretEnroll:
                let key = try #require(input["key"] as? String)
                if enrolled?.device != device || enrolled?.key != key || asked == true { offered.append(key) }
                onEnroll()
            default: throw PhoneError.invalidReply
            }
            let holds = enrolled.flatMap { $0.device == device ? $0 : nil }
            let answer: [String: Any] = [
                "availability": "available", "home": "c41a5779-70bc-400b-929d-19f4c4ed06ea",
                "device": holds.map { ["label": "iPhone", "generation": 1, "key": $0.key] as [String: Any] } ?? NSNull(),
                "offered": !offered.isEmpty, "waiting": waiting,
            ].merging(asked.map { ["asked": $0] } ?? [:]) { $1 }.merging(brings.map { ["brings": $0] } ?? [:]) { $1 }
                .merging(approvers.map { ["approvers": $0] } ?? [:]) { $1 }.merging(formats.map { ["formats": $0] } ?? [:]) { $1 }
            if channel == .secretApprovals { reads += 1 }
            if holdsReads, channel == .secretApprovals, await !withCheckedContinuation({ held.append($0) }) { throw PhoneError.refused("The list failed.") }
            if failsReads, channel == .secretApprovals { throw PhoneError.refused("The list failed.") }
            // As ReadOnlySession.request: an answer that arrives after its caller was cancelled is not taken.
            try Task.checkCancellation()
            return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: answer))
        }
    }

    /// The phone's approvals over a Keychain stand-in, as a simulator keeps them.
    static func secrets(_ home: Home, _ keychain: ApprovalStorageTests.Keychain, _ pauses: Pauses = Pauses()) -> PhoneSecrets {
        PhoneSecrets(home: home, loadKey: { try ApprovalKey.load(on: .simulator, from: keychain) },
                     createKey: { try ApprovalKey.create(on: .simulator, in: keychain) },
                     replaceKey: { try ApprovalKey.replace($0, on: .simulator, in: keychain) },
                     pause: { try await pauses.wait($0) })
    }

    /// The waits before the list is read again, which end when a test ends them.
    @MainActor final class Pauses {
        private(set) var asked: [Duration] = []
        private var waiting: [Int: CheckedContinuation<Void, Error>] = [:]
        var due: Bool { !waiting.isEmpty }
        func wait(_ duration: Duration) async throws {
            asked.append(duration)
            let id = asked.count
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (one: CheckedContinuation<Void, Error>) in
                    if Task.isCancelled { one.resume(throwing: CancellationError()) } else { waiting[id] = one }
                }
            } onCancel: { Task { @MainActor in self.waiting.removeValue(forKey: id)?.resume(throwing: CancellationError()) } }
        }
        func end() { for (id, one) in waiting { waiting[id] = nil; one.resume() } }
    }

    /// Lets the reads and waits under way go on until `reached` holds, then once more, so a step too many still shows.
    /// A wait passes through the shared executor, so no fixed number of turns is enough on a busy computer; the limit
    /// only ends a test whose state never comes, which its next expectation then names.
    static func settle(until reached: () -> Bool) async {
        var left = 100_000
        while left > 0, !reached() { left -= 1; await Task.yield() }
        for _ in 0..<4 { await Task.yield() }
    }

    /// One waiting use as SecretsSettings.approvals describes it.
    static func waits(_ request: String, on card: String, nonce: String? = "n") -> [String: Any] { [
        "request": request, "card": card, "digest": "digest-\(request)", "expires": 301000, "nonce": nonce ?? NSNull(),
        "reason": "Upload the nightly build", "recipient": "/bin/sh", "task": "Upload the nightly build",
        "secrets": [["ref": "signing", "label": "Release signing key", "version": 1, "environment": ""]], "facts": [],
    ] }

    /// INF-3042: a later successful key read removes the earlier locked-store explanation without replacing the key.
    @Test func readingAfterUnlockClearsTheObsoleteProblem() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let writes = keychain.writes
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let secrets = Self.secrets(home, keychain)
        keychain.reading = errSecInteractionNotAllowed
        await secrets.read()
        #expect(secrets.problem == ApprovalKey.notKept)
        keychain.reading = errSecSuccess
        await secrets.read()
        #expect(secrets.key == kept)
        #expect(secrets.problem == nil)
        #expect(secrets.standing == .enrolled)
        #expect(keychain.writes == writes)
    }

    /// INF-1690 piece 4, the captain's pick: "In Devices, as a switch on the paired iPhone: Approves key uses. The code
    /// comparison stays as the one confirmation, with the same key underneath." When the computer says the switch was
    /// turned on there, the phone offers its key by itself, once, and the computer's code card does the rest. A home
    /// that never says so (an older one) or says no gets nothing offered.
    @Test func theComputersSwitchOffersThisPhonesKey() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let home = Home()
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        #expect(secrets.standing == .none)
        home.asked = false
        await secrets.read()
        #expect(home.offered.isEmpty, "Nothing is offered until the computer asks")

        home.asked = true
        await secrets.read()
        await secrets.asking?.value
        let key = try #require(secrets.key)
        #expect(home.offered == [key.publicKey])
        #expect(secrets.standing == .offered)
        await secrets.read()
        #expect(home.offered == [key.publicKey], "An offer the computer holds is not made again")
    }

    /// INF-1690 piece 4: a key the computer holds from before it recorded which paired phone offered it is offered
    /// again when the computer asks, the same key, so the computer can link it through the same code comparison.
    @Test func anEnrolledKeyIsOfferedAgainWhenTheComputerAsks() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let writes = keychain.writes
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        home.asked = true
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        await secrets.asking?.value
        #expect(home.offered == [kept.publicKey])
        #expect(keychain.writes == writes, "The same key underneath")
    }

    /// INF-3506's finding: the code card the offer raises pushes a Secrets change, which cancels the read that saw
    /// the computer's ask. The offer still completes, and the phone shows no problem.
    @Test func theCardsOwnChangeDoesNotCancelTheOffer() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let home = Home()
        home.asked = true
        let secrets = Self.secrets(home, keychain)
        let reading = Task { await secrets.read() }
        home.onEnroll = { reading.cancel() }
        await reading.value
        await secrets.asking?.value
        let key = try #require(secrets.key)
        #expect(home.offered == [key.publicKey])
        #expect(secrets.problem == nil)
        #expect(secrets.standing == .offered)
    }

    /// INF-4168: the computer stopped approvals from this phone and another device, four Secrets changes in one frame.
    /// The phone read again through a view task restarted on each change, which SwiftUI skipped for the last one, so
    /// Settings kept saying this phone approves. Each change now starts its own read, and the last change's answer
    /// stands even when the earlier reads answer after it.
    @Test func changesThatArriveTogetherEndAtTheLastAnswer() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        #expect(secrets.standing == .enrolled)

        // Stop approvals for each device: the question asked, then the answer saved, each announced as a change.
        // This phone's enrollment ends with the last change.
        home.holdsReads = true
        var reads: [Task<Void, Never>] = []
        for change in 1...4 {
            if change == 4 { home.enrolled = nil }
            secrets.changed()
            reads.append(try #require(secrets.rereading))
            // The read runs on this actor: it reaches the home once this test lets the actor go, at most a few turns.
            for _ in 0..<100 where home.heldReads < change { await Task.yield() }
            try #require(home.heldReads == change, "Each change reaches the home with a read of its own")
        }
        for read in reads.indices.reversed() {
            home.answerHeld(read)
            await reads[read].value
        }
        #expect(secrets.approvals?.device == nil)
        #expect(secrets.standing == .none, "The switch reads off once the computer stopped this phone's approvals")
    }

    /// INF-3042: real Secrets receipt states distinguish acceptance from waiting, refusal and uncertainty.
    @Test func onlyTheRequestedDecisionIsAccepted() {
        for state in ["executing", "completed"] {
            #expect(PhoneSecrets.Outcome(state: state, allowing: true, computer: "Studio Mac mini") == .accepted)
            if case .refused = PhoneSecrets.Outcome(state: state, allowing: false, computer: "Studio Mac mini") {} else { Issue.record("A running use cannot be denied") }
        }
        #expect(PhoneSecrets.Outcome(state: "denied", allowing: false, computer: "Studio Mac mini") == .accepted)
        for allowing in [true, false] {
            #expect(PhoneSecrets.Outcome(state: "waiting", allowing: allowing, computer: "Studio Mac mini") == .stillWaiting)
            for state in ["unavailable", "expired", "cancelled", "invalidated", "unknown"] {
                if case .refused = PhoneSecrets.Outcome(state: state, allowing: allowing, computer: "Studio Mac mini") {} else { Issue.record("A refused or uncertain receipt is not acceptance") }
            }
        }
        if case .refused = PhoneSecrets.Outcome(state: "denied", allowing: true, computer: "Studio Mac mini") {} else { Issue.record("Denied is not Allow") }
    }

    @Test func settingUpOnceUnlockedKeepsTheEnrolledKey() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let record = try #require(keychain.record)
        let writes = keychain.writes
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let secrets = Self.secrets(home, keychain)

        // The phone is locked when it first reads: it holds no key, so Settings shows the Approves secret uses switch off.
        keychain.reading = errSecInteractionNotAllowed
        await secrets.read()
        #expect(secrets.key == nil)
        #expect(secrets.standing == .none)
        #expect(secrets.problem == ApprovalKey.notKept)

        await secrets.setUp(label: "iPhone")
        #expect(secrets.problem == ApprovalKey.notKept)
        #expect(keychain.writes == writes)
        #expect(home.offered.isEmpty)

        keychain.reading = errSecSuccess
        await secrets.setUp(label: "iPhone")
        #expect(secrets.problem == nil)
        #expect(secrets.key == kept)
        #expect(secrets.standing == .enrolled)
        #expect(home.offered.isEmpty, "The computer asks to enroll nothing new")
        #expect(keychain.writes == writes, "The kept key is not replaced")
        #expect(keychain.record == record)
    }

    @Test func settingUpReplacesARecordThePhoneRefuses() async throws {
        // A software record on a physical device is refused for good, not unreadable for now.
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let writes = keychain.writes
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        // This Mac reaches no Secure Enclave, so a simulator key stands in for the device's new one.
        let secrets = PhoneSecrets(home: home, loadKey: { try ApprovalKey.load(on: .device, from: keychain) },
                                   createKey: { try ApprovalKey.create(on: .simulator, in: keychain) },
                                   replaceKey: { try ApprovalKey.replace($0, on: .simulator, in: keychain) })

        await secrets.read()
        #expect(secrets.key == nil)
        #expect(secrets.problem == ApprovalKey.unusable)

        await secrets.setUp(label: "iPhone")
        let replacement = try #require(secrets.key)
        #expect(secrets.problem == nil)
        #expect(replacement.device == kept.device)
        #expect(replacement.publicKey != kept.publicKey)
        #expect(keychain.writes == writes + 1)
        #expect(home.offered == [replacement.publicKey])
        #expect(secrets.standing == .offered)
    }

    /// INF-1109's decision on a damaged record: Settings says so and offers Set up approvals again, and only that
    /// choice replaces the record. The new key takes a new device name, so the computer asks for its code
    /// comparison and confirmation as for a first key, and the earlier enrollment stays on the computer.
    @Test func onlySetUpApprovalsAgainReplacesADamagedRecord() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let damaged = try #require(keychain.record).prefix(20)
        keychain.record = damaged
        let writes = keychain.writes
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let secrets = Self.secrets(home, keychain)

        await secrets.read()
        #expect(secrets.standing == .damaged)
        #expect(secrets.key == nil)
        #expect(secrets.problem == nil, "A damaged record is not a phone to unlock")

        await secrets.setUp(label: "iPhone")
        #expect(secrets.standing == .damaged)
        #expect(secrets.problem == nil)
        #expect(keychain.writes == writes)
        #expect(keychain.record == damaged)
        #expect(home.offered.isEmpty)

        await secrets.setUpAgain(label: "iPhone")
        let fresh = try #require(secrets.key)
        #expect(secrets.problem == nil)
        #expect(fresh.device != kept.device)
        #expect(keychain.writes == writes + 1)
        #expect(try ApprovalKey.load(on: .simulator, from: keychain) == fresh)
        #expect(home.offered == [fresh.publicKey], "The computer asks to enroll the new key")
        #expect(secrets.standing == .offered)
        #expect(home.enrolled?.device == kept.device, "The earlier enrollment stays on the computer")
    }

    @Test func aRefusedSetUpAgainKeepsTheDamagedRecord() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        _ = try ApprovalKey.create(on: .simulator, in: keychain)
        let damaged = try #require(keychain.record).prefix(20)
        keychain.record = damaged
        let writes = keychain.writes
        let home = Home()
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        #expect(secrets.standing == .damaged)

        keychain.writing = errSecInteractionNotAllowed
        await secrets.setUpAgain(label: "iPhone")
        #expect(secrets.problem == ApprovalKey.notKept)
        #expect(secrets.standing == .damaged)
        #expect(secrets.key == nil)
        #expect(keychain.record == damaged)
        #expect(keychain.writes == writes + 1)
        #expect(home.offered.isEmpty)

        // Locked by the time of the tap: nothing is written, and the damaged record stays.
        keychain.writing = errSecSuccess
        keychain.reading = errSecInteractionNotAllowed
        await secrets.setUpAgain(label: "iPhone")
        #expect(secrets.problem == ApprovalKey.notKept)
        #expect(secrets.standing == .damaged)
        #expect(keychain.record == damaged)
        #expect(keychain.writes == writes + 1)
        #expect(home.offered.isEmpty)
    }

    @Test func aPhoneThatCannotReadItsRecordNeverOffersToSetUpAgain() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        _ = try ApprovalKey.create(on: .simulator, in: keychain)
        let damaged = try #require(keychain.record).prefix(20)
        keychain.record = damaged
        keychain.reading = errSecInteractionNotAllowed
        let writes = keychain.writes
        let home = Home()
        let secrets = Self.secrets(home, keychain)

        await secrets.read()
        #expect(secrets.standing == .none)
        #expect(secrets.damage == nil)
        #expect(secrets.problem == ApprovalKey.notKept)
        await secrets.setUpAgain(label: "iPhone")
        await secrets.setUp(label: "iPhone")
        #expect(secrets.problem == ApprovalKey.notKept)
        #expect(secrets.standing == .none)
        #expect(keychain.writes == writes)
        #expect(keychain.record == damaged)
        #expect(home.offered.isEmpty)
    }

    /// INF-1109, the captain: "right now it's not even clear what secrets are being requested". Two secrets the
    /// captain gave the same name stay apart by environment wherever the phone names a use, including the
    /// confirmation the system shows before the key signs, and a reading that leaves out a secret's reference
    /// shows no use at all. INF-1690's accepted plan names a secret without its reference or version, and the
    /// task that asked, unless two secrets of one use share a name and environment.
    @Test func aWaitingUseNamesEachSecretByItsPlace() async throws {
        let home = Home()
        let use: [String: Any] = [
            "request": "use-7f3a", "card": "card-secrets-use-7f3a", "digest": "5b0c1d", "expires": 1792900300000,
            "nonce": NSNull(), "reason": "Publish the staging build", "recipient": "Staging deploy check",
            "task": "Publish the staging build",
            "secrets": [
                ["ref": "github-token-2", "label": "GitHub token", "version": 3, "environment": "Production"],
                ["ref": "github-token", "label": "GitHub token", "version": 1, "environment": "Staging"],
                ["ref": "notes", "label": "Notes key", "version": 2, "environment": ""],
            ],
            "facts": [["name": "Destination", "value": "https://deploy.example.test/status"]],
        ]
        home.waiting = [use]
        let secrets = Self.secrets(home, ApprovalStorageTests.Keychain())
        await secrets.read()
        let read = try #require(secrets.use(card: "card-secrets-use-7f3a"))
        #expect(read.secrets.map(read.named) == ["GitHub token (Production)", "GitHub token (Staging)", "Notes key"])
        #expect(read.giving == "Give GitHub token (Production), GitHub token (Staging), Notes key to Publish the staging build once")

        var twins = use
        twins["task"] = NSNull()
        twins["secrets"] = [
            ["ref": "github-token-2", "label": "GitHub token", "version": 3, "environment": "Production"],
            ["ref": "github-token", "label": "GitHub token", "version": 1, "environment": "Production"],
        ]
        home.waiting = [twins]
        await secrets.read()
        let alike = try #require(secrets.use(card: "card-secrets-use-7f3a"))
        #expect(alike.secrets.map(alike.named) == ["GitHub token (Production, github-token-2)", "GitHub token (Production, github-token)"])
        #expect(alike.giving == "Give GitHub token (Production, github-token-2), GitHub token (Production, github-token) to Staging deploy check once")

        // INF-3507's review: the phone names a secret as the computer's card does, so its foot and its own
        // confirmation agree with the title; a lone saved secret is named without its place.
        var computerNamed = use
        computerNamed["secrets"] = [
            ["ref": "calendar", "label": "Planning calendar", "version": 1, "environment": "Personal", "name": "Planning calendar"],
        ]
        home.waiting = [computerNamed]
        await secrets.read()
        let lone = try #require(secrets.use(card: "card-secrets-use-7f3a"))
        #expect(lone.secrets.map(lone.named) == ["Planning calendar"])
        #expect(lone.giving == "Give Planning calendar to Publish the staging build once")

        var unnamed = use
        unnamed["secrets"] = [["label": "GitHub token", "version": 3, "environment": "Production"]]
        home.waiting = [unnamed]
        // A phone that has read nothing yet: one with a list keeps it through an answer it cannot read (#2917).
        let first = Self.secrets(home, ApprovalStorageTests.Keychain())
        await first.read()
        #expect(first.approvals == nil)
        #expect(first.use(card: "card-secrets-use-7f3a") == nil)
    }

    /// INF-10968's plan, part 1: until approving devices answer several rows at once, a press on a card listing
    /// several crew uses answers its oldest row the press did not read unticked, one per press, and its Not now is
    /// the card's own.
    @Test func aSharedCardAnswersItsOldestRowNotUnticked() async throws {
        let home = Home()
        let row: (String) -> [String: Any] = { request in [
            "request": request, "card": "card-secrets-use-7f3a", "digest": "5b0c1d", "expires": 1792900300000,
            "nonce": NSNull(), "reason": "Publish the staging build", "recipient": "Staging deploy check",
            "task": "Publish the staging build",
            "secrets": [["ref": "notes", "label": "Notes key", "version": 2, "environment": ""]],
            "facts": [],
        ] }
        home.waiting = [row("7f3a"), row("8c21"), row("9d40")]
        let secrets = Self.secrets(home, ApprovalStorageTests.Keychain())
        await secrets.read()
        let box: (String, Bool) -> PhoneJSON = { request, ticked in
            .object(["name": .string("inf-secret-allow-\(request)"), "values": .array(ticked ? [.string("allow")] : [])])
        }
        #expect(secrets.use(card: "card-secrets-use-7f3a")?.request == "7f3a")
        #expect(secrets.use(card: "card-secrets-use-7f3a", answers: [box("7f3a", false), box("8c21", true)])?.request == "8c21")
        #expect(secrets.use(card: "card-secrets-use-7f3a", answers: [box("7f3a", false), box("8c21", false)])?.request == "9d40")
        #expect(secrets.use(card: "card-secrets-use-7f3a", answers: [box("7f3a", false), box("8c21", false), box("9d40", false)]) == nil)
        // Its Not now is the card's own, which refuses every row; a card of one use keeps the phone's own refusal.
        #expect(secrets.shares(card: "card-secrets-use-7f3a"))
        home.waiting = [row("7f3a")]
        await secrets.read()
        #expect(!secrets.shares(card: "card-secrets-use-7f3a"))
    }

    /// INF-10968's plan, part 2, for outside request #901 (a series of secret uses asked for the system password once
    /// per use): an enrolled phone answers a shared card's Only this time with one confirmation and one signed list of
    /// its ticked rows, beside the rows it read unticked; a computer that lists no `rowsFormat` (an older build) gets
    /// one format 1 decision for the oldest ticked row, as before.
    @Test func aSharedCardIsAllowedWithOneSignature() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let card = "card-secrets-use-7f3a"
        let row: (String) -> [String: Any] = { request in [
            "request": request, "card": card, "digest": "digest-\(request)", "expires": 1792900300000,
            "nonce": "nonce-\(request)", "reason": "Upload the nightly build", "recipient": "Nightly upload",
            "task": "Upload the nightly build",
            "secrets": [["ref": "signing", "label": "Release signing key", "version": 1, "environment": ""]],
            "facts": [],
        ] }
        home.waiting = [row("7f3a"), row("8c21"), row("9d40")]
        home.formats = [PhoneDecision.rowsFormat]
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        #expect(secrets.standing == .enrolled)
        let answers: [PhoneJSON] = [
            .object(["name": .string("inf-secret-allow-8c21"), "values": .array([])]),
            .object(["name": .string("inf-secret-allow-9d40"), "values": .array([.string("allow")])]),
        ]
        let use = try #require(secrets.use(card: card, answers: answers))
        let outcome = try await secrets.decide(.allow, use, card: card, pass: "allow-once:5b0e", answers: answers)
        #expect(outcome == .accepted)
        #expect(home.decided.count == 1)
        let sent = try #require(home.decided.first)
        #expect(sent["kind"] as? String == "allow-rows")
        #expect(sent["card"] as? String == card)
        #expect(sent["pass"] as? String == "allow-once:5b0e")
        #expect(sent["generation"] as? Int == 1)
        let uses = try #require(sent["uses"] as? [[String: String]])
        #expect(uses == [["request": "7f3a", "nonce": "nonce-7f3a"], ["request": "9d40", "nonce": "nonce-9d40"]])
        #expect(sent["refused"] as? [String] == ["8c21"])
        let message = PhoneDecision.rowsMessage(home: "c41a5779-70bc-400b-929d-19f4c4ed06ea", device: kept.device, generation: 1,
            uses: ["7f3a", "9d40"].map { (request: $0, digest: "digest-\($0)", nonce: "nonce-\($0)", expires: 1792900300000) })
        let key = try P256.Signing.PublicKey(derRepresentation: try #require(Data(base64Encoded: kept.publicKey)))
        let signed = try #require(sent["signature"] as? String)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: try #require(Data(base64Encoded: signed)))
        #expect(key.isValidSignature(signature, for: Data(message.utf8)))

        home.formats = nil
        await secrets.read()
        _ = try await secrets.decide(.allow, use, card: card, pass: "allow-once:5b0e", answers: answers)
        let older = try #require(home.decided.last)
        #expect(home.decided.count == 2)
        #expect(older["kind"] as? String == "allow")
        #expect(older["request"] as? String == "7f3a")
    }

    /// INF-10968's plan, part 3, for outside request #901 (a series of secret uses asked for the Windows password seven
    /// times in a row): an enrolled phone offers the computer's Allow for this task beside Only this time and answers it
    /// with one signed list whose last line names the task kind, with `allows` "task"; Always allow stays on the computer,
    /// and a computer that lists no `taskFormat` (an older build) keeps Allow for this task there too.
    @Test func allowForThisTaskIsSignedOnThePhone() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let card = "card-secrets-use-7f3a"
        home.waiting = [[
            "request": "7f3a", "card": card, "digest": "digest-7f3a", "expires": 1792900300000,
            "nonce": "nonce-7f3a", "reason": "Upload the nightly build", "recipient": "/bin/sh",
            "task": "Upload the nightly build",
            "secrets": [["ref": "signing", "label": "Release signing key", "version": 1, "environment": ""]],
            "facts": [],
        ]]
        home.formats = [PhoneDecision.rowsFormat, PhoneDecision.taskFormat]
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        let use = try #require(secrets.use(card: card))
        let passes = ["allow-once:5b0e", "deny:9b3e", "allow-always:c2a8", "allow-task:e7f9"]
        #expect(passes.map { secrets.choice($0, for: use) } == [.allow, .deny, .onComputer, .allowTask])
        #expect(PhoneSecrets.Choice.allowTask.notice(computer: "Mac mini") == nil)
        let outcome = try await secrets.decide(.allowTask, use, card: card, pass: "allow-task:e7f9", answers: [])
        #expect(outcome == .accepted)
        let sent = try #require(home.decided.last)
        #expect(sent["kind"] as? String == "allow-rows")
        #expect(sent["allows"] as? String == "task")
        #expect(sent["pass"] as? String == "allow-task:e7f9")
        #expect(sent["uses"] as? [[String: String]] == [["request": "7f3a", "nonce": "nonce-7f3a"]])
        let message = PhoneDecision.rowsMessage(home: "c41a5779-70bc-400b-929d-19f4c4ed06ea", device: kept.device, generation: 1,
            uses: [(request: "7f3a", digest: "digest-7f3a", nonce: "nonce-7f3a", expires: 1792900300000)], task: true)
        #expect(message.split(separator: "\n").last == "decision:allow-task")
        let key = try P256.Signing.PublicKey(derRepresentation: try #require(Data(base64Encoded: kept.publicKey)))
        let signed = try #require(sent["signature"] as? String)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: try #require(Data(base64Encoded: signed)))
        #expect(key.isValidSignature(signature, for: Data(message.utf8)))
        let once = PhoneDecision.rowsMessage(home: "c41a5779-70bc-400b-929d-19f4c4ed06ea", device: kept.device, generation: 1,
            uses: [(request: "7f3a", digest: "digest-7f3a", nonce: "nonce-7f3a", expires: 1792900300000)])
        #expect(!key.isValidSignature(signature, for: Data(once.utf8)))

        home.formats = [PhoneDecision.rowsFormat]
        await secrets.read()
        let older = try #require(secrets.use(card: card))
        #expect(secrets.choice("allow-task:e7f9", for: older) == .onComputer)
    }

    /// INF-17632 ("the user should only need to grant permissions, never doing manual mechanical steps themselves"): a
    /// card that hands a kept secret to a connection for good has one Allow, which an enrolled phone signs as one use
    /// under a confirmation saying it is for every start; a phone not enrolled says where to set up. The row is as the computer sends a give's.
    @Test func aHandOverToAConnectionIsSignedOnThePhone() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home()
        home.enrolled = (kept.device, kept.publicKey)
        let card = "card-secrets-use-7f3a"
        home.waiting = [[
            "request": "7f3a", "card": card, "digest": "digest-7f3a", "expires": 1792900300000,
            "nonce": "nonce-7f3a", "reason": "The notes service needs its key", "recipient": "Notes",
            "task": "Connect the notes",
            "secrets": [["ref": "notes", "label": "Notes key", "version": 1, "environment": ""]],
            "facts": [],
        ]]
        home.formats = [PhoneDecision.rowsFormat, PhoneDecision.taskFormat]
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        let use = try #require(secrets.use(card: card))
        let choice = secrets.choice("allow-give:4d1c", for: use)
        #expect(choice == .allowGive)
        #expect(choice.question(use) == "Allow the connection or service shown in Infinitary to keep this secret and use it with no further question.")
        #expect(choice.notice(computer: "Mac mini") == nil)
        #expect(try await secrets.decide(choice, use, card: card, pass: "allow-give:4d1c", answers: []) == .accepted)
        let sent = try #require(home.decided.last)
        #expect(sent["kind"] as? String == "allow")
        #expect(sent["request"] as? String == "7f3a")
        let message = PhoneDecision.message(home: "c41a5779-70bc-400b-929d-19f4c4ed06ea", device: kept.device, generation: 1,
            request: "7f3a", digest: "digest-7f3a", nonce: "nonce-7f3a", expires: 1792900300000)
        let key = try P256.Signing.PublicKey(derRepresentation: try #require(Data(base64Encoded: kept.publicKey)))
        let signed = try #require(sent["signature"] as? String)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: try #require(Data(base64Encoded: signed)))
        #expect(key.isValidSignature(signature, for: Data(message.utf8)))

        home.enrolled = nil
        await secrets.read()
        let unset = try #require(secrets.use(card: card))
        #expect(secrets.choice("allow-give:4d1c", for: unset) == .setUpFirst)
    }

    /// INF-9917, grown from outside report #347 ("on the phone without naming which device"): a computer that cannot
    /// confirm the person can neither allow nor set this phone up, so the line under a use and a press of Allow once
    /// name the phones and Macs that can, never that computer; with none, the computer's card says so and the phone
    /// adds no line. The use is as SecretsSettings raises a deploy script's use card for it.
    @Test func aComputerThatCannotConfirmNamesTheDevicesThatCan() async throws {
        let card = "card-secrets-use-36a7854d-5203-4c4f-ac9a-9d93b7ddcbab"
        let home = Home()
        home.waiting = [[
            "request": "36a7854d-5203-4c4f-ac9a-9d93b7ddcbab", "card": card,
            "digest": "59187c63ce9b30f0afdc7a037d6a4912fda81514f6a03e883a25127c81ceed46", "expires": 301000,
            "nonce": NSNull(), "reason": "Deploy the website to staging and check it", "recipient": "/bin/sh",
            "task": "Deploy the site",
            "secrets": [["ref": "website-staging", "label": "Website deployment", "version": 1, "environment": "Staging",
                         "name": "Website deployment"]],
            "facts": [["name": "Program", "value": "/bin/sh\u{2003}nothing you run can change it\u{2003}fingerprint f338dc2ba973"]],
        ]]
        home.approvers = ["Kun’s iPad", "Studio Mac"]
        let phone = Self.secrets(home, ApprovalStorageTests.Keychain())
        await phone.read()
        let use = try #require(phone.use(card: card))
        let named = PhoneMessages.phoneCardsApprovalOnDevices(computer: "build-server", devices: "Kun’s iPad or Studio Mac")
        #expect(phone.note(use, computer: "build-server") == named)
        #expect(PhoneSecrets.Choice.setUpFirst.notice(computer: "build-server", approvers: phone.approvals?.approvers) == named)

        home.approvers = []
        await phone.read()
        #expect(phone.note(use, computer: "build-server") == nil)

        // A computer that can confirm sends no list, and the phone says where to set up or allow, as before.
        home.approvers = nil
        await phone.read()
        #expect(phone.note(use, computer: "build-server") == PhoneMessages.phoneCardsApprovalTurnOn(computer: "build-server"))
    }

    /// INF-6221, from a user's report that a permission card offered Allow once, Always allow this and Don't allow on
    /// the computer while the phone showed only Don't allow (INF-6220's reproduction). Every choice the computer's
    /// card carries stays on the phone: a fresh phone, which the home gives no challenge, keeps Allow once and says
    /// where to set up; Always allow this, and Allow for 10 minutes, stay drawn for the computer to save.
    /// The waiting use and the passes are as SecretsSettings raises a deploy script's use card for them.
    @Test func everyChoiceOnTheComputersCardStaysOnThePhone() async throws {
        func use(nonce: String?) -> [String: Any] { [
            "request": "36a7854d-5203-4c4f-ac9a-9d93b7ddcbab", "card": "card-secrets-use-36a7854d-5203-4c4f-ac9a-9d93b7ddcbab",
            "digest": "59187c63ce9b30f0afdc7a037d6a4912fda81514f6a03e883a25127c81ceed46", "expires": 301000,
            "nonce": nonce ?? NSNull(), "reason": "Deploy the website to staging and check it", "recipient": "/bin/sh",
            "task": "Deploy the site",
            "secrets": [["ref": "website-staging", "label": "Website deployment", "version": 1, "environment": "Staging",
                         "name": "Website deployment"]],
            "facts": [["name": "Program", "value": "/bin/sh\u{2003}nothing you run can change it\u{2003}fingerprint f338dc2ba973"]],
        ] }
        let passes = ["allow-once:5d1f0c9e-2b7a-4c55-9a43-0e6f2d8b1a77", "deny:9b3e7f12-61d4-4f0a-8c2e-3a5b7d9e0f14"]
        let always = "allow-always:c2a8e4f6-0b1d-4e3f-9a7c-5d6e8f0a1b23"
        let short = "allow-short:e7f9a1b3-4c5d-4e6f-8a9b-0c1d2e3f4a56"
        let card = "card-secrets-use-36a7854d-5203-4c4f-ac9a-9d93b7ddcbab"

        let fresh = Home()
        fresh.waiting = [use(nonce: nil)]
        let freshPhone = Self.secrets(fresh, ApprovalStorageTests.Keychain())
        await freshPhone.read()
        let freshUse = try #require(freshPhone.use(card: card))
        #expect((passes + [always, short]).map { freshPhone.choice($0, for: freshUse) }
            == [.setUpFirst, .deny, .onComputer, .onComputer])
        // A press on a choice made elsewhere says where, as the note above the choices and every computer-only choice do.
        #expect(PhoneSecrets.Choice.setUpFirst.notice(computer: "Mac mini") == PhoneMessages.phoneCardsApprovalTurnOn(computer: "Mac mini"))
        #expect(PhoneSecrets.Choice.onComputer.notice(computer: "Mac mini") == PhoneMessages.phoneCardsDoThisOn(computer: "Mac mini"))
        #expect(PhoneSecrets.Choice.deny.notice(computer: "Mac mini") == nil)

        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let enrolled = Home()
        enrolled.enrolled = (kept.device, kept.publicKey)
        enrolled.waiting = [use(nonce: "Wm9vbVZhbGlkTm9uY2VGb3JUZXN0")]
        let enrolledPhone = Self.secrets(enrolled, keychain)
        await enrolledPhone.read()
        let enrolledUse = try #require(enrolledPhone.use(card: card))
        #expect((passes + [always]).map { enrolledPhone.choice($0, for: enrolledUse) } == [.allow, .deny, .onComputer])
    }

    /// INF-7282's approved plan, part 2 (the captain's choice: "Also on the phone, with Face ID, as its Allow once
    /// works"): a bring that gives a kept key to its program is approved on the phone. An enrolled phone signs its
    /// Bring over the bring's challenge as it signs an Allow once, with the confirmation naming the program and the
    /// key; a phone the home gives no challenge is not set up and signs nothing. The bring is as SecretBrings lists a
    /// `json` read run with `uses` (src/core/secrets/bring.ts, `keyBrings`).
    @Test func anEnrolledPhoneSignsABringThatGivesAKeptKey() async throws {
        func bring(nonce: String?) -> [String: Any] { [
            "card": "card-secrets-bring-6f1d2c0a9b3e4d58", "pass": "0d9b6e1c-4a2f-4c7e-9b1d-5e3a7f2c8d40",
            "request": "a5c1e9d7-3b2f-4e60-8d14-7f9b2c6e0a31",
            "digest": "3e7a91c0d5f24b68a0e1c7d93f5b2a4e6c8d0f1a3b5c7e9d2f4a6b8c0e1d3f5a", "expires": 1792900300000,
            "nonce": nonce ?? NSNull(), "recipient": "/usr/local/bin/av", "secrets": ["Vault unlock"],
        ] }
        let card = "card-secrets-bring-6f1d2c0a9b3e4d58"

        let fresh = Home()
        fresh.brings = [bring(nonce: nil)]
        let freshPhone = Self.secrets(fresh, ApprovalStorageTests.Keychain())
        await freshPhone.read()
        let unset = try #require(freshPhone.keyBring(card: card))
        #expect(!freshPhone.allows(unset))
        await #expect(throws: PhoneError.self) { _ = try await freshPhone.bringDecision(unset) }
        #expect(freshPhone.keyBring(card: "card-secrets-bring-other") == nil)

        let keychain = ApprovalStorageTests.Keychain()
        let kept = try ApprovalKey.create(on: .simulator, in: keychain)
        let enrolled = Home()
        enrolled.enrolled = (kept.device, kept.publicKey)
        enrolled.brings = [bring(nonce: "QnJpbmdDaGFsbGVuZ2VGb3JUZXN0")]
        let phone = Self.secrets(enrolled, keychain)
        await phone.read()
        let keyed = try #require(phone.keyBring(card: card))
        #expect(phone.allows(keyed))
        #expect(keyed.giving == "Give Vault unlock to /usr/local/bin/av once")
        let decision = try await phone.bringDecision(keyed)
        #expect(decision["device"] as? String == kept.device)
        #expect(decision["generation"] as? Int == 1)
        #expect(decision["nonce"] as? String == "QnJpbmdDaGFsbGVuZ2VGb3JUZXN0")
        let signature = try #require(decision["signature"] as? String)
        let signed = try P256.Signing.ECDSASignature(derRepresentation: try #require(Data(base64Encoded: signature)))
        let offered = try P256.Signing.PublicKey(derRepresentation: try #require(Data(base64Encoded: kept.publicKey)))
        let message = [
            "infinitary-secrets-decision/1", "home:c41a5779-70bc-400b-929d-19f4c4ed06ea", "device:\(kept.device)", "generation:1",
            "request:a5c1e9d7-3b2f-4e60-8d14-7f9b2c6e0a31", "digest:3e7a91c0d5f24b68a0e1c7d93f5b2a4e6c8d0f1a3b5c7e9d2f4a6b8c0e1d3f5a",
            "nonce:QnJpbmdDaGFsbGVuZ2VGb3JUZXN0", "expires:1792900300000", "decision:allow",
        ].joined(separator: "\n")
        #expect(offered.isValidSignature(signed, for: Data(message.utf8)))

        // A computer from before signed brings lists none, and the phone reads its answer as before.
        enrolled.brings = nil
        await phone.read()
        #expect(phone.approvals != nil && phone.keyBring(card: card) == nil)
    }

    /// #2917: "Each time the list failed, the card stayed on Do this on <computer> until something else changed." A failed
    /// read keeps the last list, and the phone reads again by itself, later each time, up to a minute.
    @Test func aFailedReadKeepsTheLastListAndReadsAgain() async throws {
        let home = Home(), pauses = Pauses(), card = "card-secrets-use-a"
        let secrets = Self.secrets(home, ApprovalStorageTests.Keychain(), pauses)
        home.waiting = [Self.waits("a", on: card)]
        await secrets.read()
        #expect(!pauses.due, "A list that landed is read again only for a change")
        home.failsReads = true
        await secrets.read()
        #expect(secrets.named(card: card)?.request == "a")
        for _ in 0..<6 { await Self.settle { pauses.due }; pauses.end() }
        await Self.settle { pauses.due }
        #expect(pauses.asked == [2, 4, 8, 16, 32, 60, 60].map { .seconds($0) })
        home.failsReads = false
        home.waiting = []
        pauses.end()
        await Self.settle { secrets.approvals?.waiting.isEmpty == true }
        #expect(secrets.approvals?.waiting.isEmpty == true)
        #expect(!pauses.due)
    }

    /// docs/secrets.md, "A list that comes late": a press on Bring into Secrets waits for the list it asked for, though
    /// four reads for changes are out and answer first.
    @Test func aPressThatReadsTheListWaitsForOneAskedAfterIt() async throws {
        let home = Home(), card = "card-secrets-use-a"
        home.holdsReads = true
        let secrets = Self.secrets(home, ApprovalStorageTests.Keychain())
        for change in 1...4 {
            secrets.changed()
            await Self.settle { home.heldReads == change }
        }
        home.waiting = [Self.waits("a", on: card)]
        var named: String?, returned = false
        let press = Task { await secrets.read(); named = secrets.named(card: card)?.request; returned = true }
        await Self.settle { home.heldReads == 5 }
        #expect(home.heldReads == 5)
        for read in 0..<4 { home.answerHeld(read) }
        await Self.settle { secrets.approvals != nil }
        #expect(!returned)
        if home.heldReads == 5 { home.answerHeld(4) }
        await press.value
        #expect(named == "a")
    }

    /// A first mate's computer that holds back the reads a test names; the sample home answers every other.
    private final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, holds: Set<String>
        private let kept = NSLock()
        private var asked: Set<String> = []
        init(holds: [PhoneRequest]) { self.holds = Set(holds.map(\.rawValue)); socket = home.connect() }
        func holds(_ read: PhoneRequest) -> Bool { kept.withLock { asked.contains(read.rawValue) } }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            if case .string(let text) = message,
               let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
               let channel = frame["channel"] as? String, holds.contains(channel) {
                _ = kept.withLock { asked.insert(channel) }
            } else { try await socket.send(message) }
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    /// #2917: a list slower than 40 seconds never came, since the phone cut the connection it waited on. Over the real
    /// session, a list still out never counts as a computer that stopped answering, as any other read out does.
    @Test func aSlowListNeverCountsAsAComputerThatStoppedAnswering() async throws {
        func until(_ why: Comment, _ met: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !met() {
                try #require(ContinuousClock.now < deadline, why)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
        let computer = Computer(holds: [.secretApprovals, .asks])
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
        session.start()
        defer { session.stop() }
        try await until("The phone never read the cards") { session.readsCurrent && !session.cards.isEmpty }
        let list = Task { await PhoneSecrets(home: session, loadKey: { nil }, createKey: { throw PhoneError.unavailable },
                                             replaceKey: { _ in throw PhoneError.unavailable }).read() }
        defer { list.cancel() }
        try await until("The list was never asked for") { computer.holds(.secretApprovals) }
        try await until("The list still out counts as a computer that stopped answering") { !session.awaitsAnswer }
        let other = Task { try await session.request(.asks, as: PhoneJSON.self) }
        defer { other.cancel() }
        try await until("The other read was never asked for") { computer.holds(.asks) }
        #expect(session.awaitsAnswer)
    }

    /// #2917: a card whose use the list does not name yet keeps the phone reading, so "still reading" stays true.
    @Test func aListThatDoesNotNameAShownCardIsReadAgain() async throws {
        let home = Home(), pauses = Pauses(), card = "card-secrets-use-a"
        let secrets = Self.secrets(home, ApprovalStorageTests.Keychain(), pauses)
        await secrets.read()
        #expect(!pauses.due)
        home.useCards = [card]
        secrets.look()
        await Self.settle { pauses.due }
        #expect(home.reads == 2 && pauses.due)
        let last = secrets.rereading
        secrets.look()
        #expect(secrets.rereading == last, "A read already due is not asked for twice")
        home.waiting = [Self.waits("a", on: card)]
        pauses.end()
        await Self.settle { secrets.named(card: card) != nil }
        #expect(secrets.named(card: card)?.request == "a")
        #expect(home.reads == 3)
        #expect(!pauses.due)
    }

    /// #2917: "frequent changes to Secrets cannot keep the list from landing", and an older answer never replaces a newer
    /// one. A bounded check of every order of up to six events on the real PhoneSecrets: the home's Secrets change, the
    /// oldest or the newest read out is answered, either fails, or the wait before the next read ends. After each, the
    /// list shown is the newest-asked one answered so far, each change and each wait has asked for its one read, and a next
    /// read is due only after a failure; once the home answers everything, the list is the home's last.
    @Test func everyOrderOfChangesAnswersAndFailuresEndsAtTheLastList() async throws {
        enum Event: CaseIterable { case change, oldest, newest, oldestFails, newestFails, waitEnds }
        var orders: [[Event]] = [[]], checked = 0
        for _ in 1...6 { orders = orders.flatMap { so in Event.allCases.map { so + [$0] } } }
        let keychain = ApprovalStorageTests.Keychain()
        for order in orders {
            let home = Home(), pauses = Pauses()
            home.holdsReads = true
            let secrets = Self.secrets(home, keychain, pauses)
            /// What the phone should hold: the version of the home's list each read answers with, the reads out, the
            /// newest-asked read that landed and that failed, and whether a change waits for a read to end.
            var version = 0, versions: [Int] = [], out: [Int] = [], newest = -1, missed = -1, behind = false
            func asks() { out.append(versions.count); versions.append(version) }
            func answer(_ read: Int?, fails: Bool) {
                guard let read else { return }
                out.removeAll { $0 == read }
                if fails { missed = max(missed, read) } else { newest = max(newest, read) }
                home.answerHeld(read, fails: fails)
                if behind { behind = false; asks() }
            }
            func shown() -> Int? { secrets.approvals?.waiting.first.flatMap { Int($0.request) } }
            func agrees() -> Bool {
                shown() == (newest < 0 ? nil : versions[newest]) && home.heldReads == versions.count
                    && pauses.due == (out.isEmpty && missed > newest)
            }
            func happens(_ event: Event) {
                switch event {
                case .change:
                    version += 1
                    home.waiting = [Self.waits("\(version)", on: "card-secrets-use-a")]
                    if out.count < 4 { asks() } else { behind = true }
                    secrets.changed()
                case .oldest: answer(out.first, fails: false)
                case .newest: answer(out.last, fails: false)
                case .oldestFails: answer(out.first, fails: true)
                case .newestFails: answer(out.last, fails: true)
                case .waitEnds:
                    if pauses.due { asks() }
                    pauses.end()
                }
            }
            for event in order {
                happens(event)
                await Self.settle(until: agrees)
                try #require(agrees(), "\(order)")
            }
            while !out.isEmpty || pauses.due {
                happens(out.isEmpty ? .waitEnds : .oldest)
                await Self.settle(until: agrees)
                try #require(agrees(), "\(order)")
            }
            try #require(shown() == (version == 0 ? nil : version), "\(order)")
            checked += 1
        }
        #expect(checked == 46656)
    }

    /// #2917: "nothing is approved from a stale or missing list", "the card says the phone is still reading and never names
    /// a computer that cannot confirm the person", and Not now works at once. A bounded check of every press on the real
    /// PhoneSecrets: a card drawing one to three rows, each ticked or not, every list of those rows and of another card,
    /// or none, on a phone set up to approve or not, on a home that confirms the person or not, with every choice.
    @Test func everyPressAnswersOnlyAUseTheListNamesOnThisCard() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let key = try ApprovalKey.create(on: .simulator, in: keychain)
        let card = "card-secrets-use-r1", other = "card-secrets-use-x", mac = "build-server"
        let rows = ["r1", "r2", "r3"]
        var checked = 0
        for enrolled in [true, false] { for approvers in [nil, ["Kun’s iPad"]] as [[String]?] { for listed in 0..<9 {
            let home = Home()
            if enrolled { home.enrolled = (key.device, key.publicKey) }
            home.approvers = approvers
            home.formats = [PhoneDecision.rowsFormat, PhoneDecision.taskFormat]
            let named = rows.enumerated().filter { listed & (1 << $0.offset) != 0 }.map(\.element)
            home.waiting = [Self.waits("x", on: other)] + named.map { Self.waits($0, on: card, nonce: enrolled ? "n" : nil) }
            let secrets = Self.secrets(home, keychain)
            // The ninth list is none at all.
            if listed < 8 { await secrets.read() }
            let names = listed < 8 ? named : []
            for drawn in 1...3 { for ticks in 0..<(1 << drawn) { for kind in ["deny", "allow-once", "allow-task", "allow-give", "allow-short", "allow-always"] {
                let boxes: [PhoneJSON] = drawn == 1 && ticks == 1 ? [] : (0..<drawn).map { row in
                    .object(["name": .string("inf-secret-allow-\(rows[row])"), "values": .array(ticks & (1 << row) != 0 ? [.string("allow")] : [])])
                }
                let covers = !names.isEmpty && (boxes.isEmpty || names == Array(rows[..<drawn]))
                let press = secrets.press("\(kind):5b0e", card: card, answers: boxes, computer: mac)
                let what: Comment = "\(kind) on \(drawn) rows ticked \(ticks), list \(names), enrolled \(enrolled)"
                switch press {
                case .asCard:
                    #expect(kind == "deny", what)
                case .says(let words):
                    #expect(kind != "deny", what)
                    if !covers { #expect(words == PhoneMessages.phoneCardsApprovalReading(computer: mac), what) }
                    else { #expect(words != PhoneMessages.phoneCardsApprovalReading(computer: mac), what) }
                case .decides(let choice, let use):
                    #expect(covers && names.contains(use.request), what)
                    if choice != .deny {
                        #expect(enrolled && ["allow-once", "allow-task", "allow-give"].contains(kind), what)
                        #expect(boxes.isEmpty || ticks & (1 << rows.firstIndex(of: use.request)!) != 0, what)
                    }
                }
                checked += 1
            } } }
        } } }
        #expect(checked == 2 * 2 * 9 * (2 + 4 + 8) * 6)
    }

    /// #2917: "a press made before the list came is never sent later by itself": the list lands after the press, and the
    /// home still heard no decision.
    @Test func aPressBeforeTheListSendsNothingLater() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let key = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home(), card = "card-secrets-use-a"
        home.enrolled = (key.device, key.publicKey)
        home.waiting = [Self.waits("a", on: card)]
        home.useCards = [card]
        home.holdsReads = true
        let secrets = Self.secrets(home, keychain)
        secrets.changed()
        await Self.settle { home.heldReads == 1 }
        #expect(secrets.press("allow-once:5b0e", card: card, answers: [], computer: "build-server")
            == .says(PhoneMessages.phoneCardsApprovalReading(computer: "build-server")))
        home.answerHeld(0)
        await Self.settle { secrets.named(card: card) != nil }
        #expect(secrets.named(card: card)?.request == "a")
        #expect(home.decided.isEmpty)
    }

    /// #2917: an accepted press is answered at once, though the next list may take the home a minute and a half.
    @Test func aDecisionNeverWaitsForTheNextList() async throws {
        let keychain = ApprovalStorageTests.Keychain()
        let key = try ApprovalKey.create(on: .simulator, in: keychain)
        let home = Home(), card = "card-secrets-use-a"
        home.enrolled = (key.device, key.publicKey)
        home.waiting = [Self.waits("a", on: card)]
        let secrets = Self.secrets(home, keychain)
        await secrets.read()
        home.holdsReads = true
        let use = try #require(secrets.named(card: card))
        var outcome: PhoneSecrets.Outcome?
        let press = Task { outcome = try await secrets.decide(.allow, use) }
        await Self.settle { outcome != nil && home.heldReads == 1 }
        #expect(outcome == .accepted)
        #expect(home.heldReads == 1)
        home.answerHeld(0)
        try await press.value
    }

    /// #2917 and INF-12285: a use card is known from the card alone, whatever the list says, and its Not now is the card's
    /// own choice on the phone, on a card of one use or several; every Allow stays the list's to name.
    @Test func aUseCardIsKnownBeforeItsListAndItsNotNowIsTheCardsOwn() throws {
        func choice(_ pass: String) -> PhoneJSON {
            .object(["id": .string(pass), "label": .string(pass), "effect": .object(["kind": .string("host"), "op": .string("secrets-decision"), "arg": .string(pass)])])
        }
        func made(_ id: String, author: String = "host") throws -> PhoneCard {
            try PhoneCard(.object(["id": .string(id), "title": .string("Allow"), "author": .string(author), "body": .string("<p>Body</p>"),
                                   "actions": .array([choice("deny:p"), choice("allow-once:p")])]))
        }
        let use = try made("card-secrets-use-a"), code = try made("card-secrets-enroll-a"), crew = try made("card-secrets-use-a", author: "crewmate")
        #expect(PhoneSecrets.asksUse(use) && !PhoneSecrets.asksUse(code) && !PhoneSecrets.asksUse(crew))
        #expect(!PhoneSwipeDecision.onMac(use.actions[0], on: use) && PhoneSwipeDecision.onMac(use.actions[1], on: use))
        #expect(PhoneSwipeDecision.onMac(code.actions[0], on: code) && PhoneSwipeDecision.onMac(crew.actions[0], on: crew))
    }
}
