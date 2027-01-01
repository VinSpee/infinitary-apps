package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement

/**
 * What a refused press carried, as a message reads it: the picks the person made, the parts they noted and the words
 * they wrote. The Mac's `refusedPress.ts` and the iPhone write the same (`Fixtures/RefusedPress.json`).
 */
object PhoneRefusedPress {
    fun message(answers: List<JsonElement>, questions: List<JsonElement>, notes: List<JsonElement>, words: String): String {
        val picks = answers.mapNotNull { answer ->
            val name = answer["name"].text
            if (!answer["changed"].flag || name == null || name == "anything_else") return@mapNotNull null
            val labels = answer["labels"].list
            val picked = answer["values"].list.mapIndexed { at, value -> labels.getOrNull(at).text?.ifEmpty { null } ?: value.text }
            val lines = (picked + answer["written"].text).filterNotNull().filter { it.isNotEmpty() }
            // An answer that holds nothing, such as the mark that a text is open, is no pick.
            if (lines.isEmpty()) null else under(questions.firstOrNull { it["name"].text == name }["prompt"].text ?: name, lines)
        }
        val noted = notes.map { note -> under("\"${note["excerpt"].text.orEmpty()}\"", listOf(note["comment"].text.orEmpty()).filter { it.isNotEmpty() }) }
        return (picks + noted + words.trim()).filter { it.isNotEmpty() }.joinToString("\n\n")
    }

    private fun under(head: String, lines: List<String>): String = (listOf(head) + lines.map { "- $it" }).joinToString("\n")
}
