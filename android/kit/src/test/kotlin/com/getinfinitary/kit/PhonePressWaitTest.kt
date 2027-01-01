package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Outside issue #2904 and its approved plan: a press that closes a card waits 4 seconds with Undo before it is sent. The
 * cases are the desktop's own, the iPhone kit's `PressWait.json` (primitives/predicted-changes.md, "The wait before a send").
 */
class PhonePressWaitTest {
    /**
     * The cases a phone has no such event for: nothing rests on Undo with a finger, and a phone's window that shows
     * nothing of the first mate any more either leaves the front or loses its computer, which are cases of their own.
     */
    private val notOnAPhone = setOf(
        "the time stands still while the pointer or the focus is on Undo",
        "resting on Undo twice stops the time once",
        "a card that changes while Undo is rested on drops the press",
        "closing the window sends a press Undo is rested on",
        "a window that shows nothing any more forgets the press",
    )

    private val fixture = iosFixture("PressWait.json")

    private fun version(card: JsonElement?) =
        PhoneSwipeCardVersion(card["id"].text.orEmpty(), card["offer"].text, card["lifecycle"].text, ended = card["ended"].flag)

    @Test fun everySharedCaseSendsWhatTheDesktopSends() {
        assertEquals(PhoneSwipeDecideMotion.UNDO_HOLD_MS, fixture["waitMs"].numeric?.toLong())
        val cases = fixture["cases"].list
        assertEquals(notOnAPhone, cases.mapNotNull { it["name"].text }.filter { it in notOnAPhone }.toSet())
        val played = cases.filter { it["name"].text !in notOnAPhone }
        assertTrue(played.isNotEmpty())
        for (shared in played) {
            val name = shared["name"].text
            val hold = PhoneSwipeHold<String>()
            var rings: Pair<Long, Long>? = null
            for (step in shared["steps"].list) {
                val at = step["at"].numeric!!.toLong()
                val out = mutableListOf<String>()
                fun take(effect: PhoneSwipeHold.Effect<String>) {
                    when (effect) {
                        PhoneSwipeHold.Effect.None -> {}
                        is PhoneSwipeHold.Effect.Send -> out += "send ${effect.entry.payload}"
                        is PhoneSwipeHold.Effect.Undone -> out += "back ${effect.entry.payload}"
                        is PhoneSwipeHold.Effect.Dropped -> out += "drop ${effect.entry.payload} ${effect.why.name.lowercase()}"
                    }
                }
                when (step["do"].text) {
                    "press" -> {
                        val press = step["press"].text!!
                        val version = version(step["card"])
                        if (hold.holds(version.cardId)) take(hold.hold(version, press, press).second)
                        else if (step["waits"].flag) {
                            val (token, effect) = hold.hold(version, press, press)
                            rings = token to at + PhoneSwipeDecideMotion.UNDO_HOLD_MS
                            take(effect)
                        } else { take(hold.flush()); out += "send $press" }
                    }
                    "time" -> rings?.let { (token, ringsAt) -> if (at >= ringsAt) take(hold.timerFired(token)) }
                    "undo" -> take(hold.undo())
                    "cards" -> take(hold.stackChanged(step["cards"].list.map(::version)))
                    "unreachable" -> take(hold.reachChanged(canChange = false))
                    "leave" -> take(hold.flush())
                    // Only the case with nothing waiting reaches a rest here.
                    "rest" -> assertNull("$name: a phone has no rest on Undo", hold.current)
                    else -> error("$name: unknown step ${step["do"].text}")
                }
                val expected = step["out"].list.map { listOfNotNull(it["do"].text, it["press"].text, it["why"].text).joinToString(" ") }
                assertEquals("$name, at $at", expected, out)
            }
        }
    }

    @Test fun theSameChoicesWaitAsOnTheDesktop() {
        val choices = fixture["choices"].list
        assertTrue(choices.isNotEmpty())
        for (choice in choices) {
            // A button in the card's body never reaches the footer's rule: the page sends it itself.
            if (choice["source"].text != "chrome") { assertFalse(choice["waits"].flag); continue }
            val named = mapOf("id" to "card-1", "title" to "Harbour notice", "author" to "crewmate", "body" to "<p>The notice is ready.</p>")
            val card = PhoneCard.read(JsonObject((choice["card"] as JsonObject) + named.mapValues { JsonPrimitive(it.value) }))
            val action = card.actions.first { it["id"].text == choice["action"].text }
            assertEquals(choice["name"].text, choice["waits"].flag, PhoneSwipeDecision.waits(action, card))
        }
    }
}
