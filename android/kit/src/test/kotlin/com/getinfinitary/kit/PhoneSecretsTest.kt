package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/**
 * The phone's side of Secrets approvals (docs/secrets.md, "Remote decisions"; docs/android.md, "Secrets approvals"), as
 * the iPhone's `PhoneSecretsTests` holds it: a press decides only after the person confirmed it, a shared card's press
 * signs exactly the rows it did not read unticked, and the computer's switch offers this phone's key. The home stand-in
 * answers as the home's SecretsSettings.approvals, enroll and decideRemotely do (src/core/secrets/settings.ts); the key
 * stand-in is a software P-256 key, so each signature is checked as the home checks it.
 */
class PhoneSecretsTest {
    private val computer = "c41a5779-70bc-400b-929d-19f4c4ed06ea"
    private val card = "card-secrets-use-7f3a"

    @Before fun words() = EnglishWords.use()

    /** One computer with Secrets set up and open, which holds the key it enrolled for the device a phone names. */
    private class Home(var waiting: List<JsonElement> = emptyList(), var formats: List<String>? = null) : SecretsHome {
        var enrolled: Pair<String, String>? = null
        var asked: Boolean? = null
        /** The devices that can still approve, while this computer cannot confirm the person. */
        var approvers: List<String>? = null
        val decided = mutableListOf<JsonObject>()
        val offered = mutableListOf<String>()
        /** While set, each approvals read waits, whose answer it has already worked out, until the test ends it. */
        var holdsReads = false
        /** Each held read: true answers it, false fails it. */
        val held = mutableListOf<CompletableDeferred<Boolean>>()
        /** While set, each approvals read is refused, as a computer whose list fails answers it. */
        var failsReads = false
        /** How many times the list was asked for. */
        var reads = 0
        override var useCards = emptyList<String>()

        override suspend fun request(channel: PhoneRequest, args: List<JsonElement>): JsonElement {
            val input = args.first() as JsonObject
            if (channel == PhoneRequest.`secretDecide`) { decided += input; return json(mapOf("state" to "executing")) }
            val device = input["device"].text!!
            when (channel) {
                PhoneRequest.`secretApprovals` -> {}
                PhoneRequest.`secretEnroll` -> { offered += input["key"].text!!; enrolled = device to input["key"].text!! ; asked = null }
                else -> error("No answer for $channel")
            }
            val holds = enrolled?.takeIf { it.first == device }
            val answer = json(mapOf(
                "availability" to "available", "home" to "c41a5779-70bc-400b-929d-19f4c4ed06ea",
                "device" to holds?.let { mapOf("label" to "Pixel", "generation" to 1, "key" to it.second) },
                "offered" to false, "waiting" to waiting, "asked" to asked, "formats" to formats, "approvers" to approvers,
            ).filterValues { it != null })
            if (channel == PhoneRequest.`secretApprovals`) {
                reads += 1
                if (holdsReads && !CompletableDeferred<Boolean>().also(held::add).await() || failsReads) throw PhoneError.Refused("The list failed.")
            }
            return answer
        }
    }

    /** A software key standing in for Android Keystore; `confirms` false is a person who cancelled the system prompt. */
    private class Keys : ApprovalKeys {
        var confirms = true
        var asked = 0
        /** The sentence each confirmation showed. */
        val reasons = mutableListOf<String>()
        private var kept: ApprovalKey? = null
        override suspend fun load(): ApprovalKey? = kept
        override suspend fun create(): ApprovalKey {
            val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
            return ApprovalKey("pixel-device", Base64.getEncoder().encodeToString(pair.public.encoded)) { message, reason ->
                asked += 1
                reasons += reason
                if (!confirms) throw PhoneError.Refused(ApprovalKey.notConfirmed)
                Signature.getInstance("SHA256withECDSA").run { initSign(pair.private); update(message); sign() }
            }.also { kept = it }
        }
        override suspend fun replace(damage: ApprovalKey.Damage): ApprovalKey = create()
        override val confirmation: String get() = "your fingerprint, face or screen lock"
    }

    private fun row(request: String, card: String = this.card, nonce: String? = "nonce-$request") = json(mapOf(
        "request" to request, "card" to card, "digest" to "digest-$request", "expires" to 1792900300000L,
        "nonce" to nonce, "reason" to "Upload the nightly build", "recipient" to "Nightly upload",
        "task" to "Upload the nightly build",
        "secrets" to listOf(mapOf("ref" to "signing", "label" to "Release signing key", "version" to 1, "environment" to "")),
        "facts" to emptyList<Any>(),
    ))

    private fun verifies(key: String, message: String, signature: String): Boolean {
        val public = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(key)))
        return Signature.getInstance("SHA256withECDSA").run { initVerify(public); update(message.toByteArray()); verify(Base64.getDecoder().decode(signature)) }
    }

    private suspend fun TestScope.enrolled(home: Home, keys: Keys = Keys()): Pair<PhoneSecrets, ApprovalKey> {
        val key = keys.create()
        home.enrolled = key.device to key.publicKey
        val secrets = PhoneSecrets(home, "Pixel", keys, backgroundScope)
        secrets.read()
        assertEquals(PhoneSecrets.Standing.Enrolled, secrets.standing)
        return secrets to key
    }

    /** How a press reads one row's Allow box, as the card's form sends it. */
    private enum class Box(val answer: List<String>?) { Absent(null), Ticked(listOf("allow")), Unticked(emptyList()), Other(listOf("maybe")), Twice(listOf("allow", "allow")) }

    /**
     * A bounded check of "a press on a shared card signs exactly the rows it did not read unticked, in the card's order,
     * and refuses the rest; when it cannot read a box it allows only the oldest row it read ticked, alone": every card of
     * one to three rows, each row's box in each of five readings, is pressed with Only this time, and what the home
     * received is compared with the rows worked out here.
     */
    @Test fun everyPressSignsExactlyTheRowsItDidNotReadUnticked() = runTest {
        var checked = 0
        for (count in 1..3) {
            val requests = (1..count).map { "r$it" }
            var readings = listOf(emptyList<Box>())
            repeat(count) { readings = readings.flatMap { so -> Box.entries.map { so + it } } }
            for (boxes in readings) {
                val home = Home(requests.map(::row), listOf(PhoneDecision.rowsFormat))
                val (secrets, key) = enrolled(home)
                val answers = requests.zip(boxes).mapNotNull { (request, box) ->
                    box.answer?.let { json(mapOf("name" to "inf-secret-allow-$request", "values" to it)) }
                }
                val unreadable = boxes.any { it == Box.Other || it == Box.Twice }
                val ticked = requests.zip(boxes).filter { it.second == Box.Absent || it.second == Box.Ticked }.map { it.first }
                val unticked = requests.zip(boxes).filter { it.second == Box.Unticked }.map { it.first }
                val use = secrets.use(card, answers)
                if (ticked.isEmpty()) {
                    // Every row read unticked: the press answers no use.
                    assertNull("$boxes", use)
                    checked += 1
                    continue
                }
                secrets.decide(PhoneSecrets.Choice.Allow, use!!, card, "allow-once:5b0e", answers)
                val sent = home.decided.single()
                if (count == 1 || unreadable) {
                    // One row, or a box it cannot read: only the oldest row read ticked is allowed, alone.
                    assertEquals("$boxes", "allow", sent["kind"].text)
                    assertEquals("$boxes", ticked.first(), sent["request"].text)
                    if (unreadable) assertNull("$boxes", secrets.listed(card, answers))
                } else {
                    assertEquals("$boxes", "allow-rows", sent["kind"].text)
                    assertEquals("$boxes", ticked, sent["uses"].list.map { it["request"].text })
                    assertEquals("$boxes", ticked.map { "nonce-$it" }, sent["uses"].list.map { it["nonce"].text })
                    assertEquals("$boxes", unticked, sent["refused"].list.map { it.text })
                    val lines = listOf("infinitary-secrets-decision/2", "home:$computer", "device:${key.device}", "generation:1", "uses:${ticked.size}") +
                        ticked.flatMap { listOf("request:$it", "digest:digest-$it", "nonce:nonce-$it", "expires:1792900300000") } + "decision:allow"
                    assertTrue("$boxes", verifies(key.publicKey, lines.joinToString("\n"), sent["signature"].text!!))
                }
                checked += 1
            }
        }
        // 5 + 25 + 125 cards.
        assertEquals(155, checked)
    }

    @Test fun eachPassAnswersWithItsOwnChoice() = runTest {
        val home = Home(listOf(row("7f3a")), listOf(PhoneDecision.rowsFormat, PhoneDecision.taskFormat))
        val (secrets, _) = enrolled(home)
        val use = secrets.use(card)!!
        val passes = listOf("allow-once:5b0e", "deny:9b3e", "allow-always:c2a8", "allow-task:e7f9")
        assertEquals(listOf(PhoneSecrets.Choice.Allow, PhoneSecrets.Choice.Deny, PhoneSecrets.Choice.OnComputer, PhoneSecrets.Choice.AllowTask),
            passes.map { secrets.choice(it, use) })
        // A computer that does not read Allow for this task signed keeps it there.
        home.formats = listOf(PhoneDecision.rowsFormat)
        secrets.read()
        assertEquals(PhoneSecrets.Choice.OnComputer, secrets.choice("allow-task:e7f9", secrets.use(card)!!))
        // A phone not enrolled says where to set up instead of allowing.
        val fresh = PhoneSecrets(Home(listOf(row("7f3a"))), "Pixel", Keys(), backgroundScope)
        fresh.read()
        assertEquals(PhoneSecrets.Choice.SetUpFirst, fresh.choice("allow-once:5b0e", fresh.use(card)!!))
        assertEquals("To allow here, turn on Approves secret uses in Settings. You can also allow on Mac mini.",
            PhoneSecrets.Choice.SetUpFirst.notice("Mac mini"))
        assertEquals("Mac mini cannot confirm it is you, so allow this once on Pixel or MacBook Air.",
            PhoneSecrets.Choice.SetUpFirst.notice("Mac mini", listOf("Pixel", "MacBook Air")))
    }

    /**
     * INF-17632 ("the user should only need to grant permissions, never doing manual mechanical steps themselves"): a
     * card that hands a kept secret to a connection for good has one Allow, which an enrolled phone signs as one use
     * under a confirmation saying it is for every start; a phone not enrolled says where to set up. The row is as the
     * computer sends a give's.
     */
    @Test fun aHandOverToAConnectionIsAllowedOnceForEveryStart() = runTest {
        val give = JsonObject(row("7f3a").jsonObject + ("recipient" to JsonPrimitive("Notes")))
        val home = Home(listOf(give), listOf(PhoneDecision.rowsFormat, PhoneDecision.taskFormat))
        val keys = Keys()
        val (secrets, key) = enrolled(home, keys)
        val use = secrets.use(card)!!
        val choice = secrets.choice("allow-give:4d1c", use)
        assertEquals(PhoneSecrets.Choice.AllowGive, choice)
        assertNull(choice.notice("Mac mini"))
        assertEquals(PhoneSecrets.Outcome.Accepted, secrets.decide(choice, use, card, "allow-give:4d1c", emptyList()))
        assertEquals(listOf(PhoneMessages.`secretsGiveConfirm`()), keys.reasons)
        val sent = home.decided.single()
        assertEquals("allow", sent["kind"].text)
        assertEquals("7f3a", sent["request"].text)
        val message = PhoneDecision.message(computer, key.device, 1, "7f3a", "digest-7f3a", "nonce-7f3a", 1792900300000L)
        assertTrue(verifies(key.publicKey, message, sent["signature"].text!!))

        val fresh = PhoneSecrets(Home(listOf(give)), "Pixel", Keys(), backgroundScope)
        fresh.read()
        assertEquals(PhoneSecrets.Choice.SetUpFirst, fresh.choice("allow-give:4d1c", fresh.use(card)!!))
    }

    /**
     * The captain's choice for a phone 320 dp wide, where a long sentence leaves the system's confirmation without its PIN
     * field: the confirmation names a program by its file name, and a recipient that is no path whole.
     */
    @Test fun theConfirmationNamesAProgramByItsFileName() = runTest {
        val program = "/private/var/folders/5x/4nqprl/T/infinitary-phone-home-02n7re/bring-project/av"
        val untasked = JsonObject(row("7f3a").jsonObject - "task" + ("recipient" to JsonPrimitive(program)))
        val home = Home(listOf(untasked))
        val keys = Keys()
        val (secrets, _) = enrolled(home, keys)
        secrets.decide(PhoneSecrets.Choice.Allow, secrets.use(card)!!, card, "allow-once:5b0e", emptyList())
        assertEquals(listOf("Give Release signing key to av once"), keys.reasons)

        val bring = PhoneApprovals.Bring("card-bring", "pass", "request", "digest", 1792900300000L, null, """C:\Tools\Vault\av.exe""", listOf("Vault login"))
        assertEquals("Give Vault login to av.exe once", bring.giving)
        assertEquals("https://www.googleapis.com", PhoneApprovals.program("https://www.googleapis.com"))
        assertEquals("Planning calendar", PhoneApprovals.program("Planning calendar"))
    }

    @Test fun aCancelledConfirmationDecidesNothing() = runTest {
        val home = Home(listOf(row("7f3a")))
        val keys = Keys()
        val (secrets, _) = enrolled(home, keys)
        keys.confirms = false
        try {
            secrets.decide(PhoneSecrets.Choice.Allow, secrets.use(card)!!, card, "allow-once:5b0e", emptyList())
            fail("A cancelled confirmation allowed the use")
        } catch (refused: PhoneError.Refused) {
            assertEquals("Not confirmed. Nothing was allowed.", refused.message)
        }
        assertEquals(1, keys.asked)
        assertEquals(emptyList<JsonObject>(), home.decided)
        // Not now asks for no confirmation.
        secrets.decide(PhoneSecrets.Choice.Deny, secrets.use(card)!!, card, "deny:9b3e", emptyList())
        assertEquals(1, keys.asked)
        assertEquals(json(mapOf("kind" to "deny", "request" to "7f3a")), home.decided.single())
    }

    @Test fun theComputersSwitchOffersThisPhonesKey() = runTest {
        val home = Home().apply { asked = true }
        val secrets = PhoneSecrets(home, "Pixel", Keys(), this)
        secrets.read()
        testScheduler.advanceUntilIdle()
        assertEquals(1, home.offered.size)
        assertEquals(PhoneSecrets.Standing.Enrolled, secrets.standing)
        assertEquals(ApprovalKey.code(home.offered.single()), secrets.key.value?.code)
    }

    @Test fun onlyTheRequestedDecisionIsAccepted() {
        assertEquals(PhoneSecrets.Outcome.Accepted, PhoneSecrets.Outcome.of("executing", allowing = true, computer = "Studio Mac mini"))
        assertEquals(PhoneSecrets.Outcome.Accepted, PhoneSecrets.Outcome.of("denied", allowing = false, computer = "Studio Mac mini"))
        assertEquals(PhoneSecrets.Outcome.StillWaiting, PhoneSecrets.Outcome.of("waiting", allowing = true, computer = "Studio Mac mini"))
        assertEquals(PhoneSecrets.Outcome.Refused("This request was denied. Nothing was allowed."), PhoneSecrets.Outcome.of("denied", allowing = true, computer = "Studio Mac mini"))
        assertTrue(PhoneSecrets.Outcome.of("executing", allowing = false, computer = "Studio Mac mini") is PhoneSecrets.Outcome.Refused)
    }

    @Test fun anEnrolledPhoneSignsABringThatGivesAKeptKey() = runTest {
        val home = Home()
        val (secrets, key) = enrolled(home)
        val bring = PhoneApprovals.Bring("card-secrets-bring-k1", "bring:1", "b-1", "digest-b", 1792900300000L, "nonce-b", "deploy.sh", listOf("API key"))
        val decision = secrets.bringDecision(bring)
        assertEquals("nonce-b", decision["nonce"].text)
        assertTrue(verifies(key.publicKey, PhoneDecision.message(computer, key.device, 1, "b-1", "digest-b", "nonce-b", 1792900300000L), decision["signature"].text!!))
    }

    /**
     * #2917: "Each time the list failed, the card stayed on Do this on <computer> until something else changed." A failed
     * read keeps the last list, and the phone reads again by itself, later each time, up to a minute.
     */
    @Test fun aFailedReadKeepsTheLastListAndReadsAgain() = runTest {
        val home = Home(listOf(row("a")))
        val secrets = PhoneSecrets(home, "Pixel", Keys(), backgroundScope)
        secrets.read()
        advanceTimeBy(300_000); runCurrent()
        assertEquals("A list that landed is read again only for a change", 1, home.reads)
        home.failsReads = true
        secrets.read()
        assertEquals("a", secrets.named(card)?.request)
        for (seconds in listOf(2L, 4, 8, 16, 32, 60, 60)) {
            val reads = home.reads
            advanceTimeBy(seconds * 1000 - 1); runCurrent()
            assertEquals("$seconds s", reads, home.reads)
            advanceTimeBy(1); runCurrent()
            assertEquals("$seconds s", reads + 1, home.reads)
        }
        home.failsReads = false
        home.waiting = emptyList()
        advanceTimeBy(60_000); runCurrent()
        assertEquals(emptyList<PhoneApprovals.Use>(), secrets.approvals.value?.waiting)
        val reads = home.reads
        advanceTimeBy(300_000); runCurrent()
        assertEquals(reads, home.reads)
    }

    /**
     * docs/secrets.md, "A list that comes late": a press on Bring into Secrets waits for the list it asked for, though
     * four reads for changes are out and answer first.
     */
    @Test fun aPressThatReadsTheListWaitsForOneAskedAfterIt() = runTest {
        val home = Home().apply { holdsReads = true }
        val secrets = PhoneSecrets(home, "Pixel", Keys(), backgroundScope)
        repeat(4) { secrets.changed(); runCurrent() }
        home.waiting = listOf(row("a"))
        var named: String? = null
        val press = launch { secrets.read(); named = secrets.named(card)?.request }
        runCurrent()
        assertEquals(5, home.held.size)
        for (read in home.held.take(4)) read.complete(true)
        runCurrent()
        assertTrue(press.isActive)
        home.held[4].complete(true); runCurrent()
        assertEquals("a", named)
    }

    /**
     * #2917: a list slower than 40 seconds never came, since the phone cut the connection it waited on. Over the real
     * session, a list still out never counts as a computer that stopped answering, as any other read out does.
     */
    @Test fun aSlowListNeverCountsAsAComputerThatStoppedAnswering() = runTest {
        val computer = StandInComputer()
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"), dialer = { computer },
            scope = backgroundScope, appVersion = "1.0.0", now = { testScheduler.currentTime }, wall = { testScheduler.currentTime },
            random = { 1.0 }, decoding = StandardTestDispatcher(testScheduler),
        )
        session.start(); runCurrent()
        computer.welcome(seq = 0, catchUp = "reload"); runCurrent()
        // An answer can start the session's next reads.
        repeat(3) { computer.answer(); runCurrent() }
        assertFalse(session.awaitsAnswer)
        val secrets = PhoneSecrets(session.secretsHome, "Pixel", Keys(), backgroundScope)
        backgroundScope.launch { secrets.read() }; runCurrent()
        assertEquals(1, computer.invokes.count { it["channel"].text == PhoneRequest.`secretApprovals`.raw })
        assertFalse(session.awaitsAnswer)
        backgroundScope.launch { session.ask(PhoneRequest.`asks`) }; runCurrent()
        assertTrue(session.awaitsAnswer)
    }

    /** #2917: a card whose use the list does not name yet keeps the phone reading, so "still reading" stays true. */
    @Test fun aListThatDoesNotNameAShownCardIsReadAgain() = runTest {
        val home = Home()
        val secrets = PhoneSecrets(home, "Pixel", Keys(), backgroundScope)
        secrets.read()
        home.useCards = listOf(card)
        secrets.look(); runCurrent()
        assertEquals(2, home.reads)
        secrets.look(); runCurrent()
        assertEquals("A read already due is not asked for twice", 2, home.reads)
        home.waiting = listOf(row("a"))
        advanceTimeBy(2_000); runCurrent()
        assertEquals("a", secrets.named(card)?.request)
        advanceTimeBy(300_000); runCurrent()
        assertEquals(3, home.reads)
    }

    private enum class Event { Change, Oldest, Newest, OldestFails, NewestFails, WaitEnds }

    /**
     * #2917: "frequent changes to Secrets cannot keep the list from landing", and an older answer never replaces a newer
     * one. A bounded check of every order of up to six events on the real PhoneSecrets: the computer's Secrets change, the
     * oldest or the newest read out is answered, either fails, or the wait before the next read ends. After each, the list
     * shown is the newest-asked one answered so far, and once the computer answers everything it is the computer's last.
     */
    @Test fun everyOrderOfChangesAnswersAndFailuresEndsAtTheLastList() = runTest {
        var orders = listOf(emptyList<Event>())
        repeat(6) { orders = orders.flatMap { so -> Event.entries.map { so + it } } }
        var checked = 0
        for (order in orders) {
            val home = Home().apply { holdsReads = true }
            val secrets = PhoneSecrets(home, "Pixel", Keys(), backgroundScope)
            // Each read out: the version of the computer's list its answer holds.
            var version = 0
            var newest = -1
            val versions = mutableListOf<Int>()
            val out = mutableListOf<Int>()
            fun turn() {
                runCurrent()
                while (versions.size < home.held.size) { out += versions.size; versions += version }
            }
            fun answer(read: Int, lands: Boolean) {
                out -= read
                if (lands) newest = maxOf(newest, read)
                home.held[read].complete(lands)
            }
            fun shown() = secrets.approvals.value?.waiting?.firstOrNull()?.request?.toInt()
            for (event in order) {
                when (event) {
                    Event.Change -> { version += 1; home.waiting = listOf(row("$version")); secrets.changed() }
                    Event.Oldest -> out.firstOrNull()?.let { answer(it, true) }
                    Event.Newest -> out.lastOrNull()?.let { answer(it, true) }
                    Event.OldestFails -> out.firstOrNull()?.let { answer(it, false) }
                    Event.NewestFails -> out.lastOrNull()?.let { answer(it, false) }
                    Event.WaitEnds -> advanceTimeBy(60_000)
                }
                turn()
                assertEquals("$order", if (newest < 0) null else versions[newest].takeIf { it > 0 }, shown())
                assertTrue("$order", out.size <= PhoneSecrets.READS_AT_ONCE)
            }
            repeat(12) {
                out.firstOrNull()?.let { answer(it, true) } ?: advanceTimeBy(60_000)
                turn()
            }
            assertEquals("$order", version.takeIf { it > 0 }, shown())
            checked += 1
        }
        assertEquals(46_656, checked)
    }

    /**
     * #2917: "nothing is approved from a stale or missing list", "the card says the phone is still reading and never names
     * a computer that cannot confirm the person", and Not now works at once. A bounded check of every press on the real
     * PhoneSecrets: a card drawing one to three rows, each ticked or not, every list of those rows and of another card, or
     * none, on a phone set up to approve or not, on a computer that confirms the person or not, with every choice.
     */
    @Test fun everyPressAnswersOnlyAUseTheListNamesOnThisCard() = runTest {
        val computer = "build-server"
        val rows = listOf("r1", "r2", "r3")
        val reading = PhoneMessages.`phoneCardsApprovalReading`(`computer` = computer)
        var checked = 0
        for (isEnrolled in listOf(true, false)) for (approvers in listOf(null, listOf("Kun’s iPad"))) for (listed in 0..8) {
            val named = rows.filterIndexed { row, _ -> listed and (1 shl row) != 0 }
            val home = Home(listOf(row("x", "card-secrets-use-other")) + named.map { row(it, nonce = if (isEnrolled) "n" else null) },
                listOf(PhoneDecision.rowsFormat, PhoneDecision.taskFormat)).apply { this.approvers = approvers }
            val keys = Keys()
            if (isEnrolled) keys.create().let { home.enrolled = it.device to it.publicKey }
            val secrets = PhoneSecrets(home, "Pixel", keys, backgroundScope)
            // The ninth list is none at all.
            if (listed < 8) secrets.read()
            val names = if (listed < 8) named else emptyList()
            for (drawn in 1..3) for (ticks in 0 until (1 shl drawn)) for (kind in listOf("deny", "allow-once", "allow-task", "allow-give", "allow-short", "allow-always")) {
                val boxes = if (drawn == 1 && ticks == 1) emptyList() else rows.take(drawn).mapIndexed { row, name ->
                    json(mapOf("name" to "inf-secret-allow-$name", "values" to if (ticks and (1 shl row) != 0) listOf("allow") else emptyList()))
                }
                val covers = names.isNotEmpty() && (boxes.isEmpty() || names == rows.take(drawn))
                val what = "$kind on $drawn rows ticked $ticks, list $names, enrolled $isEnrolled"
                when (val press = secrets.press("$kind:5b0e", card, boxes, computer)) {
                    PhoneSecrets.Press.AsCard -> assertEquals(what, "deny", kind)
                    is PhoneSecrets.Press.Says -> {
                        assertTrue(what, kind != "deny")
                        assertEquals(what, !covers, press.words == reading)
                    }
                    is PhoneSecrets.Press.Decides -> {
                        assertTrue(what, covers && press.use.request in names)
                        if (press.choice != PhoneSecrets.Choice.Deny) {
                            assertTrue(what, isEnrolled && kind in listOf("allow-once", "allow-task", "allow-give"))
                            assertTrue(what, boxes.isEmpty() || ticks and (1 shl rows.indexOf(press.use.request)) != 0)
                        }
                    }
                }
                checked += 1
            }
        }
        assertEquals(2 * 2 * 9 * (2 + 4 + 8) * 6, checked)
    }

    /**
     * #2917: "a press made before the list came is never sent later by itself": the list lands after the press, and the
     * computer still heard no decision.
     */
    @Test fun aPressBeforeTheListSendsNothingLater() = runTest {
        val home = Home(listOf(row("a"))).apply { useCards = listOf(card); holdsReads = true }
        val keys = Keys().also { val key = it.create(); home.enrolled = key.device to key.publicKey }
        val secrets = PhoneSecrets(home, "Pixel", keys, backgroundScope)
        secrets.changed(); runCurrent()
        assertEquals(PhoneSecrets.Press.Says(PhoneMessages.`phoneCardsApprovalReading`(`computer` = "build-server")),
            secrets.press("allow-once:5b0e", card, emptyList(), "build-server"))
        home.held.single().complete(true); runCurrent()
        assertEquals("a", secrets.named(card)?.request)
        assertEquals(emptyList<JsonObject>(), home.decided)
    }

    /** #2917: an accepted press is answered at once, though the next list may take the computer a minute and a half. */
    @Test fun aDecisionNeverWaitsForTheNextList() = runTest {
        val home = Home(listOf(row("a")))
        val (secrets, _) = enrolled(home)
        home.holdsReads = true
        var outcome: PhoneSecrets.Outcome? = null
        val use = secrets.named(card)!!
        backgroundScope.launch { outcome = secrets.decide(PhoneSecrets.Choice.Allow, use) }
        runCurrent()
        assertEquals(PhoneSecrets.Outcome.Accepted, outcome)
        assertEquals(1, home.held.size)
        home.held.single().complete(true)
    }

    /**
     * #2917 and INF-12285: a use card is known from the card alone, whatever the list says, and its Not now is the card's
     * own choice on the phone, on a card of one use or several; every Allow stays the list's to name.
     */
    @Test fun aUseCardIsKnownBeforeItsListAndItsNotNowIsTheCardsOwn() {
        fun made(id: String, author: String = "host") = PhoneCard.read(json(mapOf(
            "id" to id, "title" to "Allow", "author" to author, "body" to "<p>Body</p>",
            "actions" to listOf("deny:p", "allow-once:p").map { mapOf("id" to it, "label" to it, "effect" to mapOf("kind" to "host", "op" to "secrets-decision", "arg" to it)) },
        )))
        val use = made(card)
        val code = made("card-secrets-enroll-a")
        val crew = made(card, "crewmate")
        assertEquals(listOf(true, false, false), listOf(use, code, crew).map(PhoneSecrets::asksUse))
        assertEquals(listOf(false, true), use.actions.map { PhoneSwipeDecision.onMac(it, use) })
        assertEquals(listOf(true, true), listOf(code, crew).map { PhoneSwipeDecision.onMac(it.actions.first(), it) })
    }
}
