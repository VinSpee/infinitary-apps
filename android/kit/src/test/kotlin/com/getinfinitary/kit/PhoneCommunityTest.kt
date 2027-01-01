package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
 * add", which the approved plan for its tabs carries to every press of Find, Added and Mine. The iPhone kit's
 * `PhoneCommunityTests` holds the same. INF-19771 gives the phones an item's own page and a panel's picture: "The phones ask
 * the first mate's computer for pages and pictures", and "A computer too old to answer says so in place of the page".
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneCommunityTest {
    private val mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Test Mac mini")
    private val none = StandInComputer.json(emptyList<String>())
    private val perKind = mapOf("panel" to 0, "runbook" to 0)
    private val reads = mapOf(
        PhoneRequest.`listingFind`.raw to StandInComputer.json(mapOf(
            "state" to "ready", "readAt" to 1_798_000_000_000, "shared" to perKind, "found" to perKind, "rows" to emptyList<String>(),
        )),
        PhoneRequest.`star`.raw to StandInComputer.json(mapOf("starred" to false)),
        PhoneRequest.`runbooks`.raw to none, PhoneRequest.`addedPanels`.raw to none, PhoneRequest.`listingsMine`.raw to none,
        PhoneRequest.`listingsCopies`.raw to StandInComputer.json(mapOf("items" to emptyList<String>(), "unmatched" to emptyList<String>())),
    )
    private val pressed = mapOf(
        PhoneRequest.`listingAdd`.raw to StandInComputer.json(mapOf("state" to "asking", "cardId" to "card-add")),
        PhoneRequest.`addedUpdate`.raw to StandInComputer.json(mapOf("went" to "asking", "card" to "card-update")),
        PhoneRequest.`addedTurnOn`.raw to none, PhoneRequest.`runbookRemove`.raw to none, PhoneRequest.`addedPanelRemove`.raw to none,
        PhoneRequest.`share`.raw to StandInComputer.json(mapOf("started" to true, "taskId" to "task-1", "title" to "Share", "already" to false)),
        PhoneRequest.`listingsLink`.raw to StandInComputer.json(mapOf("done" to true)),
    )

    private val ofItems = mapOf(
        PhoneRequest.`listingLook`.raw to StandInComputer.json(mapOf("state" to "refused", "why" to "withdrawn")),
        PhoneRequest.`listingPicture`.raw to StandInComputer.json(mapOf("png" to "cGljdHVyZQ==")),
    )

    /** One press a side offers, what it sends the computer, and the card its answer names. */
    private data class Pressed(val side: PhoneCommunity.Side, val kind: String, val item: String, val sends: String, val card: String? = null) {
        val press = PhoneCommunityPage.Press(kind, "item", item, "", "")
    }

    private val presses = listOf(
        Pressed(PhoneCommunity.Side.Find, "add", "runbook", "${PhoneRequest.`listingAdd`.raw} item", "card-add"),
        Pressed(PhoneCommunity.Side.Find, "update", "panel", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "update", "runbook", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "turn-on", "panel", "${PhoneRequest.`addedTurnOn`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "runbook", "${PhoneRequest.`runbookRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "panel", "${PhoneRequest.`addedPanelRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Mine, "share", "panel", "${PhoneRequest.`share`.raw} panel item"),
        Pressed(PhoneCommunity.Side.Mine, "take-back", "runbook", "${PhoneRequest.`share`.raw} runbook item take-back"),
    )

    private data class Case(val access: String, val inReach: Boolean, val finds: Boolean, val keeps: Boolean, val opened: Boolean)

    private val both = listOf(true, false)
    private val cases = listOf("full", "read").flatMap { access ->
        both.flatMap { inReach -> both.flatMap { finds -> both.flatMap { keeps -> both.map { Case(access, inReach, finds, keeps, it) } } } }
    }

    @Before fun words() = EnglishWords.use()

    private inner class Harness(val test: TestScope, script: PhoneSettingsScript? = null) {
        val computer = StandInComputer(reads + pressed + ofItems)
        private var dialed = false
        val session = PhoneSession(
            mac = mac,
            dialer = { if (dialed) throw PhoneSocketEnded(null) else { dialed = true; computer } },
            scope = test.backgroundScope,
            appVersion = "1.0.0",
            now = { test.testScheduler.currentTime },
            wall = { test.testScheduler.currentTime },
            random = { 1.0 },
            decoding = StandardTestDispatcher(test.testScheduler),
        )
        val community = PhoneCommunity(session.communityHome, script)
        private var counted = 0

        fun reach(one: Case) = reach(one.access, listOfNotNull(
            PhoneContract.communityFind.takeIf { one.finds }, PhoneContract.communityTabs.takeIf { one.keeps },
        ))

        fun reach(access: String, answers: List<String>) {
            session.start()
            test.runCurrent()
            computer.welcome(0, "reload", access = access, changes = answers)
            test.runCurrent()
            computer.answer()
            test.runCurrent()
            assertEquals(PhoneReach.InReach, session.reach.value)
        }

        /** Runs `work` while the computer answers whatever it is asked. */
        fun answering(work: suspend () -> Unit) {
            val job = test.backgroundScope.launch { work() }
            repeat(40) { if (job.isActive) { test.runCurrent(); computer.answer(); test.runCurrent() } }
            assertEquals("The work ended once the computer answered", false, job.isActive)
        }

        /** The computer stops answering and the patience passes: the session reads it out of reach. */
        fun lose() {
            computer.cancel(1001)
            test.advanceTimeBy(PhoneSession.PATIENCE_MS * 2 + 1)
            test.runCurrent()
            assertEquals(PhoneReach.Lost, session.reach.value)
        }

        /** The presses and asks of an item that reached the computer since they were last taken, each as its channel and what it named. */
        fun taken(): List<String> {
            val sent = computer.invokes.filter { it["channel"].text.let { channel -> channel in pressed || channel in ofItems } }
            return sent.drop(counted).also { counted = sent.size }.map { frame ->
                val named = (frame["args"] as JsonArray).first()
                val words = named.text?.let(::listOf) ?: listOfNotNull(
                    named["act"].text, named["listing"].text, named["kind"].text, named["id"].text, named["ask"].text,
                )
                "${frame["channel"].text} ${words.joinToString(" ")}"
            }
        }

        /** How Mine was asked for in all: `mine`, or `copies` and whether GitHub was to be read. */
        fun mineAsks() = computer.invokes.mapNotNull { frame ->
            when (frame["channel"].text) {
                PhoneRequest.`listingsMine`.raw -> "mine"
                PhoneRequest.`listingsCopies`.raw -> "copies ${(frame["args"] as JsonArray).first().flag}"
                else -> null
            }
        }
    }

    /**
     * Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
     * computer that has Find or is too old for it × one that has Added and Mine or is too old for them × each side read
     * before or not × each of the 8 presses the sides offer, 256 cases, on the real session. The rule: a phone sends a
     * press only in reach of a computer that answers its side and lets the phone change things.
     */
    @Test fun aPhoneThatMayOnlyReadOrIsOutOfReachSendsNoPress() {
        assertEquals(256, cases.size * presses.size)
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one)
            if (one.opened) h.answering {
                for (side in PhoneCommunity.Side.entries) h.community.choose(side)
                h.community.choose(PhoneCommunity.Side.Find)
                h.community.read(fresh = true)
            }
            if (!one.inReach) h.lose()
            for (pressed in presses) {
                var card: String? = null
                h.answering { h.community.choose(pressed.side); card = h.community.press(pressed.press, "row") }
                val goes = one.access == "full" && one.inReach && if (pressed.side == PhoneCommunity.Side.Find) one.finds else one.keeps
                val sent = h.taken()
                if (sent != (if (goes) listOf(pressed.sends) else emptyList<String>())) wrong += "$one, $pressed sent $sent"
                if (card != pressed.card.takeIf { goes }) wrong += "$one, $pressed answered $card"
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private data class CopyCase(
        val access: String, val inReach: Boolean, val keeps: Boolean, val links: Boolean, val brings: Boolean, val opened: Boolean,
    )

    private fun linked(kind: String, vararg change: Pair<String, JsonElement?>) =
        PhoneCommunityPage.Press(kind, "item", "panel", "", "", change = JsonObject(change.associate { (key, value) -> key to (value ?: JsonNull) }))

    /** The presses only a computer that knows shared copies takes, and what each sends. */
    private val copyPresses = listOf(
        PhoneCommunityPage.Press("bring", "item", "runbook", "", "") to "${PhoneRequest.`share`.raw} runbook item bring",
        linked("keep", "act" to JsonPrimitive("keep"), "item" to StandInComputer.json(mapOf("kind" to "panel", "id" to "item")), "seen" to JsonPrimitive("seen")) to
            "${PhoneRequest.`listingsLink`.raw} keep",
        linked("match", "act" to JsonPrimitive("match"), "listing" to JsonPrimitive("listed"), "item" to JsonPrimitive("item")) to
            "${PhoneRequest.`listingsLink`.raw} match listed",
        linked("unlink", "act" to JsonPrimitive("match"), "listing" to JsonPrimitive("listed"), "item" to null) to
            "${PhoneRequest.`listingsLink`.raw} match listed",
    )

    /**
     * INF-21958's approved plan: "The first mate's computer answers everything; the phone reads nothing from GitHub itself",
     * and "With an older first mate's computer, Mine reads as it does now".
     *
     * Formal verification, bounded check: each access the computer gives × in reach or out of reach × one that has Mine or is
     * too old for it × one that says how copies stand or is too old to × one that brings GitHub's changes or is too old to ×
     * Mine read before or not × each of the 4 presses, 256 cases, on the real session. The rule: a phone asks how copies
     * stand, keeps a change, links a listing or brings a change only of a computer that lists it, in reach, and presses only
     * with full access; of any other that has Mine it asks for the items alone.
     */
    @Test fun whatNeedsASharedCopyGoesOnlyToAComputerThatKnowsOne() {
        val cases = listOf("full", "read").flatMap { access ->
            both.flatMap { inReach -> both.flatMap { keeps -> both.flatMap { links -> both.flatMap { brings -> both.map { CopyCase(access, inReach, keeps, links, brings, it) } } } } }
        }
        assertEquals(256, cases.size * copyPresses.size)
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one.access, listOfNotNull(
                PhoneContract.communityFind, PhoneContract.communityTabs.takeIf { one.keeps },
                PhoneContract.linkedCopies.takeIf { one.links }, PhoneContract.bringShared.takeIf { one.brings },
            ))
            if (one.opened) h.answering { h.community.choose(PhoneCommunity.Side.Mine); h.community.choose(PhoneCommunity.Side.Find) }
            val before = h.mineAsks().size
            if (!one.inReach) h.lose()
            h.answering { h.community.choose(PhoneCommunity.Side.Mine) }
            val asks = if (!one.inReach || !one.keeps) emptyList() else if (one.links) listOf("copies false", "copies true") else listOf("mine")
            if (h.mineAsks().drop(before) != asks) wrong += "$one opened Mine with ${h.mineAsks().drop(before)}"
            for ((press, sends) in copyPresses) {
                h.answering { h.community.press(press, "row") }
                val goes = one.access == "full" && one.inReach && one.keeps && if (press.kind == "bring") one.brings else one.links
                val sent = h.taken()
                if (sent != (if (goes) listOf(sends) else emptyList<String>())) wrong += "$one, ${press.kind} sent $sent"
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private enum class MineStep { Open, Read, Change, AnswerOldest, AnswerNewest }

    /** Holds each ask for Mine until it is answered with the item as it stood when it was asked; one given a `list` has Find. */
    private class HeldCopies(private val list: JsonElement? = null) : CommunityHome {
        val held = mutableListOf<Pair<JsonElement, CompletableDeferred<JsonElement>>>()
        /** What was asked in order: `copies` and whether GitHub was to be read, and `list` for the public list read again. */
        val asks = mutableListOf<String>()
        var version = 1
        var open: String? = null
        var newest = 0
        override val canChange = true
        override val name = "Test Mac mini"
        override val linksCopies = true
        override val bringsShared = true
        override val versionKeepsGitHub = true
        override fun reach(side: PhoneCommunity.Side) = if (side == PhoneCommunity.Side.Mine || side == PhoneCommunity.Side.Find && list != null) PhoneCommunity.Reach.Ready else PhoneCommunity.Reach.Older
        override val itemsReach = PhoneCommunity.Reach.Ready
        override val picturesReach = PhoneCommunity.Reach.Ready
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            if (list != null && channel == PhoneRequest.`listingFind`) {
                if (args.first()["read"].text == "newest") asks += "list"
                return list
            }
            assertEquals(PhoneRequest.`listingsCopies`, channel)
            asks += "copies ${args.first().flag}"
            newest = version
            val item = mapOf("kind" to "panel", "id" to "tides", "version" to "$version") + listOfNotNull(open?.let { "open" to it })
            val answer = StandInComputer.json(mapOf("items" to listOf(item), "unmatched" to emptyList<String>()))
            return CompletableDeferred<JsonElement>().also { held += answer to it }.await()
        }
        fun answer(index: Int) {
            val (answer, asked) = held.removeAt(index)
            asked.complete(answer)
        }
    }

    /** A page whose summary stands in for its rows: what `reading` makes of the input it was handed. */
    private fun summing(reading: (JsonElement) -> String) = PhoneSettingsScript { _, input ->
        """{"summary":"${reading(PhoneJson.format.parseToJsonElement(input))}","sections":[]}"""
    }
    private val versionShown = summing { it["mine"].list.firstOrNull()["version"].text ?: "0" }

    /**
     * INF-21958's approved plan has the phones say what the computer says: once a share task closed, its window reads the
     * public list again and Mine after it, whichever answer said so. Here the read of GitHub is the first to say it.
     */
    @Test fun aShareThatClosedAsGitHubAnsweredHasTheListReadAgain() = runTest {
        val home = HeldCopies(list = reads.getValue(PhoneRequest.`listingFind`.raw)).apply { open = "share" }
        val community = PhoneCommunity(home, versionShown)
        backgroundScope.launch { community.choose(PhoneCommunity.Side.Mine) }
        runCurrent()
        home.open = null
        home.answer(0)
        runCurrent()
        home.version = 2
        home.answer(0)
        runCurrent()
        assertEquals(listOf("copies false", "copies true", "list", "copies false"), home.asks)
        home.answer(0)
        runCurrent()
        assertEquals("2", community.page.value?.summary)
    }

    /**
     * INF-21958's approved plan: a new version made by a computer from before versions kept GitHub's changes could undo them,
     * so the page is told which of the two later changes its computer lists.
     */
    @Test fun thePageHearsWhatItsComputerCanDoWithASharedCopy() {
        for (brings in both) for (keeps in both) runTest {
            val h = Harness(this, summing { "brings ${it["copies"]["brings"].flag}, keeps ${it["copies"]["keepsGitHub"].flag}" })
            h.reach("full", listOfNotNull(
                PhoneContract.communityTabs, PhoneContract.linkedCopies,
                PhoneContract.bringShared.takeIf { brings }, PhoneContract.versionKeepsGitHub.takeIf { keeps },
            ))
            h.answering { h.community.choose(PhoneCommunity.Side.Mine) }
            assertEquals("brings $brings, keeps $keeps", h.community.page.value?.summary)
        }
    }

    /**
     * Opening Mine draws what the computer last knew, then what it read on GitHub since.
     *
     * Formal verification, bounded check: every order of five steps among opening Mine, reading it again, something changing,
     * and the computer answering the oldest or the newest ask it holds, 3,125 orders, each then answered to its end. The rule:
     * Mine never goes back to an older answer, and ends on what the newest ask was answered.
     */
    @Test fun anAnswerFromBeforeNeverCoversANewerOneInMine() = runTest {
        val steps = MineStep.entries
        val wrong = mutableListOf<String>()
        for (number in 0 until 3_125) {
            val order = listOf(number / 625, number / 125 % 5, number / 25 % 5, number / 5 % 5, number % 5).map { steps[it] }
            val home = HeldCopies()
            val community = PhoneCommunity(home, versionShown)
            var shown = 0
            fun settle(step: String) {
                runCurrent()
                val now = community.page.value?.summary?.toInt() ?: 0
                if (now < shown) wrong += "$step in $order went from $shown back to $now"
                shown = now
            }
            for (step in order) {
                when (step) {
                    MineStep.Open -> backgroundScope.launch { community.choose(PhoneCommunity.Side.Find); community.choose(PhoneCommunity.Side.Mine) }
                    MineStep.Read -> backgroundScope.launch { community.read(fresh = false) }
                    MineStep.Change -> home.version++
                    MineStep.AnswerOldest -> if (home.held.isNotEmpty()) home.answer(0)
                    MineStep.AnswerNewest -> if (home.held.isNotEmpty()) home.answer(home.held.lastIndex)
                }
                settle("$step")
            }
            while (home.held.isNotEmpty()) { home.answer(0); settle("the end") }
            if (shown != home.newest) wrong += "$order ended on $shown, not ${home.newest}"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private data class ItemCase(val access: String, val inReach: Boolean, val items: Boolean, val pictures: Boolean, val read: Boolean)

    /**
     * Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a computer
     * that answers an item's page or is too old to × one that hands over a panel's picture or is too old to × both read before
     * or not, 32 cases, on the real session. The rule: a phone asks for an item's page or a picture only in reach of a computer
     * that answers it, and never again for a picture it holds.
     */
    @Test fun aPageAndAPictureAreAskedOnlyOfAComputerThatAnswersThem() {
        val cases = listOf("full", "read").flatMap { access ->
            both.flatMap { inReach -> both.flatMap { items -> both.flatMap { pictures -> both.map { ItemCase(access, inReach, items, pictures, it) } } } }
        }
        assertEquals(32, cases.size)
        val item = PhoneCommunityPage.Open("item", "panel", "Item")
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one.access, listOfNotNull(
                PhoneContract.communityFind, PhoneContract.communityItemPages.takeIf { one.items }, PhoneContract.listedPictures.takeIf { one.pictures },
            ))
            if (one.read) h.answering { h.community.open(item); h.community.picture("print", "item"); h.community.back() }
            h.taken()
            if (!one.inReach) h.lose()
            h.answering { h.community.open(item) }
            val page = h.taken()
            if (page != listOf("${PhoneRequest.`listingLook`.raw} item").takeIf { one.inReach && one.items }.orEmpty()) wrong += "$one asked $page for the page"
            var drawn: ByteArray? = null
            h.answering { drawn = h.community.picture("print", "item") }
            val kept = one.read && one.pictures
            val picture = h.taken()
            if (picture != listOf("${PhoneRequest.`listingPicture`.raw} item").takeIf { one.inReach && one.pictures && !kept }.orEmpty()) wrong += "$one asked $picture for the picture"
            if ((drawn != null) != (kept || one.inReach && one.pictures)) wrong += "$one drew ${drawn?.size}"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    /** Answers Mine's rows as they stand and every look with a page, and keeps what the looks named. */
    private class MadeHome(var mine: Map<String, String>) : CommunityHome {
        val looks = mutableListOf<String?>()
        override val canChange = true
        override val name = "Test Mac mini"
        override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Ready
        override val itemsReach = PhoneCommunity.Reach.Ready
        override val picturesReach = PhoneCommunity.Reach.Ready
        override val linksCopies = false
        override val bringsShared = false
        override val versionKeepsGitHub = false
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            if (channel == PhoneRequest.`listingsMine`) return StandInComputer.json(listOf(mine))
            assertEquals(PhoneRequest.`listingLook`, channel)
            looks += args.first().text
            return StandInComputer.json(mapOf("state" to "panel"))
        }
    }

    /**
     * INF-21991: a panel shared under another name ("computers, listed as infinitary-panel-computers") opens its listing's
     * page from Mine, and that page follows its row as an item shared under its own name does.
     */
    @Test fun aRenamedItemsPageFollowsItsRowInMine() = runTest {
        val listing = "infinitary-panel-computers"
        val row = mapOf("kind" to "panel", "id" to "computers", "name" to "Computers", "listing" to listing, "stands" to "shared", "version" to "1.0.0")
        val home = MadeHome(row)
        val community = PhoneCommunity(home, script = null)
        community.choose(PhoneCommunity.Side.Mine)
        community.open(PhoneCommunityPage.Open(listing, "panel", "Computers"))
        assertEquals(listOf(listing), home.looks)
        community.read(fresh = false)
        assertEquals("Nothing changed, so the page is not asked for again", listOf(listing), home.looks)
        home.mine = row + ("version" to "1.1.0")
        community.read(fresh = false)
        assertEquals("A new version went live", listOf(listing, listing), home.looks)
        home.mine = row + mapOf("version" to "1.1.0", "stands" to "taken-back")
        community.read(fresh = false)
        assertEquals("The listing was taken back", listOf(listing, listing, listing), home.looks)
    }

    private enum class Step { OpenFirst, OpenSecond, Back, AnswerOldest, AnswerNewest }

    /** Holds each look until it is answered with a file that says whose it is. */
    private class HeldLooks : CommunityHome {
        val held = mutableListOf<Triple<Int, String, CompletableDeferred<JsonElement>>>()
        var asked = 0
        override val canChange = true
        override val name = "Test Mac mini"
        override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Ready
        override val itemsReach = PhoneCommunity.Reach.Ready
        override val picturesReach = PhoneCommunity.Reach.Ready
        override val linksCopies = false
        override val bringsShared = false
        override val versionKeepsGitHub = false
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            assertEquals(PhoneRequest.`listingLook`, channel)
            return CompletableDeferred<JsonElement>().also { held += Triple(++asked, args.first().text.orEmpty(), it) }.await()
        }
    }

    /**
     * Formal verification, bounded check: every order of four steps among opening one item, opening another, going back, and
     * the computer answering the oldest or the newest look it holds, 625 orders. The rule: an item's page shows only what was
     * answered for the opening it stands for, whatever order the answers come in.
     */
    @Test fun aLateLookNeverCoversTheItemOpenedSince() = runTest {
        val steps = Step.entries
        val orders = (0 until 625).map { order -> listOf(order / 125, order / 25 % 5, order / 5 % 5, order % 5).map { steps[it] } }
        val wrong = mutableListOf<String>()
        for (order in orders) {
            val home = HeldLooks()
            val community = PhoneCommunity(home, script = null)
            // The look the page now shown stands for, and what it was answered.
            var shown: Pair<Int, String?>? = null
            for (step in order) {
                when (step) {
                    Step.OpenFirst, Step.OpenSecond -> {
                        val id = if (step == Step.OpenFirst) "first" else "second"
                        backgroundScope.launch { community.open(PhoneCommunityPage.Open(id, "runbook", id)) }
                        runCurrent()
                        shown = home.asked to null
                    }
                    Step.Back -> { community.back(); shown = null }
                    Step.AnswerOldest, Step.AnswerNewest -> if (home.held.isNotEmpty()) {
                        val (turn, id, look) = if (step == Step.AnswerNewest) home.held.removeAt(home.held.lastIndex) else home.held.removeAt(0)
                        look.complete(StandInComputer.json(mapOf("state" to "runbook", "files" to listOf(mapOf("name" to "guide.md", "text" to id)))))
                        runCurrent()
                        if (shown?.first == turn) shown = turn to id
                    }
                }
                // A file opens only from the look the page holds.
                community.read("guide.md")
                if (community.file.value?.text != shown?.second) wrong += "$step in $order showed ${community.file.value?.text}"
                if (community.file.value != null) community.back()
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }
}
