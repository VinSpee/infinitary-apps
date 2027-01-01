package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A standing direction a card names, pressed on its link (docs/knowledge.md, "Directions a card names"): the phone shows
 * the words its card's page hands over and opens Knowledge on that id, and refuses a message that names none, as the
 * iPhone's PhoneCardDirectionTests reads it.
 */
class PhoneCardDirectionTest {
    private val direction = words("d:d-harbor1", "Ask me first.\nA fix may go.")
    private val box = place("top" to 40.0, "bottom" to 58.5, "left" to 12.0, "right" to 92.0)

    private fun words(id: String, text: String) = JsonObject(
        mapOf("id" to JsonPrimitive(id), "facts" to JsonPrimitive("Everywhere\u2003Instruction\u2003Revision 1"), "text" to JsonPrimitive(text)),
    )

    private fun place(vararg edges: Pair<String, Double>) = JsonObject(edges.associate { it.first to JsonPrimitive(it.second) })

    private fun read(vararg fields: Pair<String, JsonElement>) = PhoneCardDirection.of(JsonObject(mapOf(*fields)))

    @Test fun aPressedLinkCarriesItsWordsItsPlaceAndWhereItOpens() {
        val pressed = read("direction" to direction, "box" to box)
        assertEquals(
            PhoneCardDirection("d:d-harbor1", "Everywhere\u2003Instruction\u2003Revision 1", "Ask me first.\nA fix may go.", 40f, 58.5f, 12f, 92f),
            pressed,
        )
        assertEquals(
            JsonObject(mapOf("tab" to JsonPrimitive("directions"), "direction" to JsonPrimitive("d-harbor1"), "focus" to JsonPrimitive("inspector"))),
            pressed?.opening,
        )
    }

    @Test fun aMessageWithNoDirectionWordsOrPlaceIsRefused() {
        assertNull(read("box" to box))
        assertNull(read("direction" to words("f-abc123", "A finding."), "box" to box))
        assertNull(read("direction" to words("d:", "No id."), "box" to box))
        assertNull(read("direction" to words("d:d-harbor1", ""), "box" to box))
        assertNull(read("direction" to direction))
        assertNull(read("direction" to direction, "box" to place("top" to 40.0, "bottom" to 58.0, "left" to 12.0)))
    }

    /** The page reads which directions a body names with no declaration of the card's, on this one read, and asks again when knowledge changes. */
    @Test fun thePagesOwnReadIsOneTheCardsScriptCannotAsk() {
        assertEquals("inf:knowledge:refs", PhoneCardDirection.ask.raw)
        assertFalse(PhoneCardDirection.ask in PhonePanelRequest.cardReads)
        assertEquals(setOf("inf:event"), PhoneCardDirection.pushes)
    }
}
