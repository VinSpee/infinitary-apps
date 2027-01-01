package com.getinfinitary.kit

import com.getinfinitary.kit.PhoneBuildPicks.Change
import com.getinfinitary.kit.PhoneBuildPicks.Merging
import com.getinfinitary.kit.PhoneBuildPicks.Priority
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * The settings menu on a ready plan card's approval (docs/task-graph.md, "Settings picked at approval"), as the iPhone's
 * `PhoneBuildMenuTests` checks it. The ask: "i would consider a dropdown menu on the approve and build button, like how
 * we did on critique, review carefully etc.", with "granular control" over what "a user may want to override".
 */
class PhoneBuildMenuTest {
    @Before fun words() = EnglishWords.use()

    /**
     * A plan card's buttons as the core sends them (`cardActionSchema`): the approval it marked, one it did not, which a
     * plan with no parts carries, and Critique.
     */
    private val buttons = listOf(
        json(mapOf("id" to "approve", "label" to "Approve and build", "default" to true, "builds" to true)),
        json(mapOf("id" to "approve", "label" to "Approve and build", "default" to true)),
        json(mapOf("id" to "critique", "label" to "Critique", "critique" to true)),
    )

    private class Value(val key: String, val change: Change, val sent: Any, val words: String)

    /**
     * Formal verification, bounded check (the ask above; `build-menu.md` in the contract's changes): a press carries
     * exactly the settings the line above the buttons names, only on the approval the computer marked, only when they were
     * picked for that button, and never to a computer without the menu; and picks kept in the card's draft read back as
     * they were made. Every combination of a value or none for each of the five settings, kept for the approval or for
     * another button, on each of a plan card's buttons, on a computer with the menu and one without.
     */
    @Test fun aPressCarriesExactlyThePicksItsLineNames() {
        val rows = listOf(
            listOf(Value("computer", Change.Computer("mini", "Mac mini"), "mini", "Mac mini")),
            listOf(Value("start", Change.StartAt(PhoneBuildPicks.Start("13:05", "Europe/Madrid")), mapOf("time" to "13:05", "zone" to "Europe/Madrid"), "Starts at 1:05 PM")),
            listOf(Value("model", Change.Model("anthropic-claude/claude-opus-5-6", "Opus 5.6"), "anthropic-claude/claude-opus-5-6", "Opus 5.6")),
            listOf(Value("priority", Change.PriorityTo(Priority.Urgent), "urgent", "Urgent"), Value("priority", Change.PriorityTo(Priority.High), "high", "High priority"),
                Value("priority", Change.PriorityTo(Priority.Low), "low", "Low priority")),
            listOf(Value("merging", Change.MergingTo(Merging.Own), "own", "Merges on its own"), Value("merging", Change.MergingTo(Merging.Asks), "asks", "Asks first")),
        )
        val combinations = rows.fold(listOf(emptyList<Value>())) { all, values -> all.flatMap { picked -> listOf(picked) + values.map { picked + it } } }
        val value = json(mapOf("answers" to emptyList<Any>()))
        var cases = 0
        for (picked in combinations) for (keptFor in listOf("approve", "critique")) {
            // Made in the rows' order and in the other, since nothing about a press says which was picked first.
            val (made, reversed) = listOf(picked, picked.reversed()).map { it.fold(null as PhoneBuildPicks?) { held, next -> PhoneBuildPicks.changed(held, keptFor, next.change) } }
            assertEquals(made, reversed)
            val kept = made?.stored
            assertEquals(made, PhoneBuildPicks.read(kept))
            for ((at, button) in buttons.withIndex()) for (takes in listOf(true, false)) {
                cases += 1
                val carries = takes && at == 0 && keptFor == "approve" && picked.isNotEmpty()
                val read = PhoneBuildMenu.picks(kept, button, takes)
                val want = if (carries) json(mapOf("answers" to emptyList<Any>(), "buildSettings" to picked.associate { it.key to it.sent })) else value
                assertEquals(want, PhoneBuildMenu.carry(value, read))
                assertEquals(if (carries) picked.map { it.words } else emptyList(), read?.words.orEmpty().map { it.replace('\u202F', ' ') })
            }
        }
        assertEquals(2 * 2 * 2 * 4 * 3 * 2 * 3 * 2, cases)
    }

    /** Going back to the first choice takes that setting off alone, and Usual settings takes them all off. */
    @Test fun theFirstChoiceTakesOneSettingBackAndUsualSettingsTakesThemAll() {
        val high = PhoneBuildPicks.changed(null, "approve", Change.PriorityTo(Priority.High))
        val both = PhoneBuildPicks.changed(high, "approve", Change.Model("openai-codex/gpt-6.2-sol", "GPT-6.2 Sol"))
        assertEquals(listOf("GPT-6.2 Sol", "High priority"), both?.words)
        assertEquals(high, PhoneBuildPicks.changed(both, "approve", Change.Model(null)))
        assertNull(PhoneBuildPicks.changed(high, "approve", Change.PriorityTo(null)))
        assertNull(PhoneBuildPicks.changed(both, "approve", Change.Usual))
    }

    /**
     * The answer `inf:cards:build-menu` gives (`buildMenuSchema`): a second computer, a model that can take the builds and
     * one whose allowance is spent, and builds that ship a change.
     */
    private val answer = json(mapOf(
        "ok" to true,
        "computers" to listOf(mapOf("id" to "this-mac", "name" to "MacBook Pro"), mapOf("id" to "mini", "name" to "Mac mini")),
        "models" to listOf(
            mapOf("key" to "anthropic-claude/claude-opus-5-6", "name" to "Opus 5.6", "level" to "premium"),
            mapOf("key" to "openai-codex/gpt-6.2-sol", "name" to "GPT-6.2 Sol", "level" to "high", "miss" to "spent"),
        ),
        "merging" to true,
    ))

    private fun rows(answer: JsonElement, picks: PhoneBuildPicks?) = (PhoneBuildMenu.listing(answer, picks) as PhoneBuildMenu.Listing.Rows).rows

    /** The approved menu: five rows, each with its value now and, first, what an approval with nothing picked does. */
    @Test fun eachRowShowsItsValueNowAndLeadsWithTheUsualOne() {
        val usual = rows(answer, null)
        assertEquals(listOf("Computer", "Start", "Model", "Priority", "Merging"), usual.map { it.title })
        assertEquals(listOf("Automatic", "As soon as it can", "Automatic", "Normal", "As this project does"), usual.map { it.value })
        for (row in usual) {
            assertEquals(row.value, row.choices.first().title)
            assertEquals(listOf(row.value), row.choices.filter { it.chosen }.map { it.title })
        }
        assertEquals(listOf("Automatic", "MacBook Pro", "Mac mini"), usual[0].choices.map { it.title })
        assertEquals(PhoneBuildMenu.Does.AsksTime("03:00"), usual[1].choices.last().does)
        assertEquals(listOf(null, "On demand", "Hard"), usual[2].choices.map { it.side })
        assertEquals(listOf(true, true, false), usual[2].choices.map { it.enabled })
        assertEquals("Its allowance is used up", usual[2].choices.last().detail)
        assertEquals(listOf("Normal", "Urgent", "High", "Low"), usual[3].choices.map { it.title })

        val start = PhoneBuildPicks.changed(null, "approve", Change.StartAt(PhoneBuildPicks.Start("22:30", "Asia/Kolkata")))
        val picked = rows(answer, PhoneBuildPicks.changed(start, "approve", Change.Computer("mini", "Mac mini")))
        assertEquals(listOf(true, true, false, false, false), picked.map { it.picked })
        assertEquals("Mac mini", picked[0].value)
        assertEquals(PhoneBuildMenu.Does.AsksTime("22:30"), picked[1].choices.last().does)
        assertEquals(listOf(false, true), picked[1].choices.map { it.chosen })
    }

    /**
     * Computer on the only one, and Merging where no build ships a change, offer nothing to choose, so neither is drawn;
     * one picked before still is, so it can be taken back.
     */
    @Test fun aRowWithNothingToChooseIsLeftOutUnlessItHoldsAPick() {
        val alone = json(mapOf("ok" to true, "computers" to emptyList<Any>(), "models" to emptyList<Any>(), "merging" to false))
        assertEquals(listOf("start", "model", "priority"), rows(alone, null).map { it.id })
        val picks = PhoneBuildPicks.changed(PhoneBuildPicks.changed(null, "approve", Change.MergingTo(Merging.Asks)), "approve", Change.Computer("mini", "Mac mini"))
        assertEquals(listOf("computer", "start", "model", "priority", "merging"), rows(alone, picks).map { it.id })
        assertEquals(PhoneBuildMenu.Listing.Unread("This button offers no settings now"),
            PhoneBuildMenu.listing(json(mapOf("ok" to false, "reason" to "no-menu")), null))
    }

    /**
     * The goal: the phones' menu has "the same rows, values, words and picks" as the computer's, which words Cloud sandbox
     * in the language of the window it is read in. Here a computer in Japanese sends it, and the draft keeps that name.
     */
    @Test fun cloudSandboxReadsInThePhonesLanguage() {
        val sent = "クラウドサンドボックス"
        val answer = json(mapOf("ok" to true, "models" to emptyList<Any>(), "merging" to false,
            "computers" to listOf(mapOf("id" to "mini", "name" to "Mac mini"), mapOf("id" to "cloud", "name" to sent))))
        val picks = PhoneBuildPicks.changed(null, "approve", Change.Computer("cloud", sent))
        assertEquals(listOf("Cloud sandbox"), picks?.words)
        val computer = rows(answer, picks).first()
        assertEquals("Cloud sandbox", computer.value)
        assertEquals(listOf("Automatic", "Mac mini", "Cloud sandbox"), computer.choices.map { it.title })
    }

    /**
     * Formal verification, bounded check (the approved Start row, whose time each system's own picker sets): the time the
     * picker opens at and hands back is the clock reading it was given, for every minute of the day.
     */
    @Test fun everyClockReadingComesBackFromThePickersTime() {
        val digits = (0 until 60).map { if (it < 10) "0$it" else "$it" }
        for (hour in digits.take(24)) for (minute in digits) {
            val time = PhoneFormats.clockTime("$hour:$minute")!!
            assertEquals("$hour:$minute", PhoneFormats.clockReading(time.hour, time.minute))
        }
        for (wrong in listOf("24:00", "12:60", "3:00", "03:00 ", "", "ab:cd")) assertNull(PhoneFormats.clockTime(wrong))
    }
}
