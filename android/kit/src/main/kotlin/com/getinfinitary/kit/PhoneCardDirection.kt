package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A standing direction a card names, as the card's page hands it over on the captain's press (docs/knowledge.md,
 * "Directions a card names"): its id, its facts in the phone's language, its whole words, and where its link sits in the
 * body view, in dp. The iPhone's `PhoneCardDirection` reads the same message.
 */
data class PhoneCardDirection(
    /** The id as people read it, with its `d:`. */
    val id: String,
    val facts: String,
    val text: String,
    val top: Float,
    val bottom: Float,
    val left: Float,
    val right: Float,
) {
    /** What the Knowledge panel's browser card opens on, as the desktop's `openKnowledgeDirection` sends it. */
    val opening: JsonObject get() = PhoneJson.obj(
        "tab" to JsonPrimitive("directions"), "direction" to JsonPrimitive(id.removePrefix("d:")), "focus" to JsonPrimitive("inspector"),
    )

    companion object {
        /** The page's own read of the directions its card's body names, which needs no declaration of the card's. */
        val ask = PhonePanelRequest.`knowledgeRefs`

        /** The pushes that read is asked again on. */
        val pushes: Set<String> = PhonePanelRequest.readPushes["knowledge.refs"].orEmpty()

        fun of(payload: JsonElement?): PhoneCardDirection? {
            val direction = payload["direction"]
            val box = payload["box"]
            val id = direction["id"].text?.takeIf { it.startsWith("d:") && it.length > 2 } ?: return null
            val facts = direction["facts"].text ?: return null
            val text = direction["text"].text?.takeIf { it.isNotEmpty() } ?: return null
            val (top, bottom, left, right) = listOf("top", "bottom", "left", "right").map { box[it].numeric?.toFloat() ?: return null }
            return PhoneCardDirection(id, facts, text, top, bottom, left, right)
        }
    }
}
