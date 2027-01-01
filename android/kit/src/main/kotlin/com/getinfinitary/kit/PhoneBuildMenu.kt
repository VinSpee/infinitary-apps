package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The settings picked on a ready plan card's approval menu (docs/task-graph.md, "Settings picked at approval"), which its
 * press carries and every build it files takes. A setting left out stays as an approval with nothing picked.
 */
@ConsistentCopyVisibility
data class PhoneBuildPicks private constructor(
    /** The button the picks are for. */
    val actionId: String,
    val computer: String? = null,
    val start: Start? = null,
    val model: String? = null,
    val priority: Priority? = null,
    val merging: Merging? = null,
    /** The names the line above the buttons shows, as they read when picked. */
    private val computerName: String? = null,
    private val modelName: String? = null,
) {
    enum class Priority(val key: String) { Urgent("urgent"), High("high"), Low("low") }
    enum class Merging(val key: String) { Own("own"), Asks("asks") }

    /** A 24-hour clock reading and the time zone it was picked in. */
    data class Start(val time: String, val zone: String)

    /** One pick on the menu; a null value takes that setting back to usual, and [Usual] takes back every one. */
    sealed interface Change {
        data object Usual : Change
        data class Computer(val id: String?, val name: String? = null) : Change
        data class StartAt(val start: Start?) : Change
        data class Model(val key: String?, val name: String? = null) : Change
        data class PriorityTo(val priority: Priority?) : Change
        data class MergingTo(val merging: Merging?) : Change
    }

    private val isEmpty: Boolean get() = computer == null && start == null && model == null && priority == null && merging == null

    /** What the press carries as its `buildSettings`. */
    val sent: JsonElement
        get() = JsonObject(buildMap {
            computer?.let { put("computer", JsonPrimitive(it)) }
            start?.let { put("start", PhoneJson.obj("time" to JsonPrimitive(it.time), "zone" to JsonPrimitive(it.zone))) }
            model?.let { put("model", JsonPrimitive(it)) }
            priority?.let { put("priority", JsonPrimitive(it.key)) }
            merging?.let { put("merging", JsonPrimitive(it.key)) }
        })

    /** The picks as the card's draft keeps them (`storedBuildSettingsSchema`). */
    val stored: JsonElement
        get() {
            val names = buildMap<String, JsonElement> {
                computerName?.let { put("computer", JsonPrimitive(it)) }
                modelName?.let { put("model", JsonPrimitive(it)) }
            }
            return JsonObject(buildMap {
                put("actionId", JsonPrimitive(actionId))
                put("settings", sent)
                if (names.isNotEmpty()) put("names", JsonObject(names))
            })
        }

    /** The picks as the line above the buttons names them, in the rows' order, each whole on its own. */
    val words: List<String>
        get() = listOfNotNull(
            computerShown, startShown?.let { PhoneMessages.`buildMenuStartsAt`(it) }, modelShown,
            priority?.let(PhoneBuildMenu::lineWords), merging?.let(PhoneBuildMenu::words),
        )

    internal val computerShown: String? get() = computer?.let { PhoneBuildMenu.computerWords(it, computerName) }
    internal val modelShown: String? get() = model?.let { modelName ?: it }
    internal val startShown: String? get() = start?.let { PhoneFormats.clockReading(it.time) ?: it.time }

    companion object {
        /** A draft's kept picks; null where nothing is picked. */
        fun read(stored: JsonElement?): PhoneBuildPicks? {
            val actionId = stored["actionId"].text ?: return null
            val settings = stored["settings"]
            val time = settings["start"]["time"].text
            val zone = settings["start"]["zone"].text
            return PhoneBuildPicks(
                actionId,
                computer = settings["computer"].text,
                start = if (time != null && zone != null) Start(time, zone) else null,
                model = settings["model"].text,
                priority = Priority.entries.firstOrNull { it.key == settings["priority"].text },
                merging = Merging.entries.firstOrNull { it.key == settings["merging"].text },
                computerName = stored["names"]["computer"].text, modelName = stored["names"]["model"].text,
            ).takeIf { !it.isEmpty }
        }

        /** The picks with one more pick on them; null once none is left. */
        fun changed(held: PhoneBuildPicks?, actionId: String, change: Change): PhoneBuildPicks? {
            val picks = held ?: PhoneBuildPicks(actionId)
            return when (change) {
                Change.Usual -> return null
                is Change.Computer -> picks.copy(computer = change.id, computerName = change.name.takeIf { change.id != null })
                is Change.StartAt -> picks.copy(start = change.start)
                is Change.Model -> picks.copy(model = change.key, modelName = change.name.takeIf { change.key != null })
                is Change.PriorityTo -> picks.copy(priority = change.priority)
                is Change.MergingTo -> picks.copy(merging = change.merging)
            }.takeIf { !it.isEmpty }
        }
    }
}

/**
 * The settings menu on a ready plan card's approval as every phone view reads it: which button has one, the picks a press
 * carries, and the menu's rows from what the computer listed (`inf:cards:build-menu`), as the Mac's `BuildSplit.tsx`
 * builds them.
 */
object PhoneBuildMenu {
    /** The time the Start row's picker opens at before one is picked. */
    const val FIRST_TIME = "03:00"

    /** Only the approval the computer marked (`hasBuildMenu`, src/shared/buildMenu.ts). */
    fun offers(action: JsonElement): Boolean = action["builds"].flag

    /** The picks the line shows and the button's press carries: those kept for that button, on a computer that reads them. */
    fun picks(kept: JsonElement?, action: JsonElement, homeTakes: Boolean): PhoneBuildPicks? {
        if (!homeTakes || !offers(action)) return null
        return PhoneBuildPicks.read(kept)?.takeIf { it.actionId == action["id"].text }
    }

    /** A press's value with its picks. */
    fun carry(value: JsonElement, picks: PhoneBuildPicks?): JsonElement =
        if (picks == null || value !is JsonObject) value else JsonObject(value + ("buildSettings" to picks.sent))

    /** One thing a row can be set to. */
    data class Choice(
        val id: String,
        val title: String,
        /** A model's level, or the time picked. */
        val side: String? = null,
        /** What the choice does, or why it cannot be picked. */
        val detail: String? = null,
        val chosen: Boolean,
        val enabled: Boolean = true,
        val does: Does,
    )

    sealed interface Does {
        data class Picks(val change: PhoneBuildPicks.Change) : Does
        /** Opens the system's time picker at a clock reading. */
        data class AsksTime(val at: String) : Does
    }

    /** A setting with its value now; its first choice is what an approval with nothing picked does. */
    data class Row(val id: String, val title: String, val value: String, val picked: Boolean, val choices: List<Choice>)

    sealed interface Listing {
        data class Rows(val rows: List<Row>) : Listing
        /** Nothing can be listed, and why. */
        data class Unread(val why: String) : Listing
    }

    /** A row with nothing to choose, such as Computer on the only one, is left out unless something is picked there. */
    fun listing(answer: JsonElement, picks: PhoneBuildPicks?): Listing {
        if (!answer["ok"].flag) return Listing.Unread(PhoneMessages.`buildMenuNone`())
        val computers = answer["computers"].list.mapNotNull { listed ->
            val id = listed["id"].text ?: return@mapNotNull null
            val name = computerWords(id, listed["name"].text)
            Choice("computer:$id", name, chosen = picks?.computer == id, does = Does.Picks(PhoneBuildPicks.Change.Computer(id, name)))
        }
        val models = answer["models"].list.mapNotNull { listed ->
            val key = listed["key"].text ?: return@mapNotNull null
            val name = listed["name"].text ?: key
            Choice("model:$key", name, side = listed["level"].text?.let(PhoneReviewModels::levelWords),
                detail = PhoneReviewModels.missWords(listed["miss"].text), chosen = picks?.model == key,
                enabled = listed["miss"].let { it == null || it is JsonNull }, does = Does.Picks(PhoneBuildPicks.Change.Model(key, name)))
        }
        val time = Choice("start:time", PhoneMessages.`buildMenuStartTime`(), side = picks?.startShown, chosen = picks?.start != null,
            does = Does.AsksTime(picks?.start?.time ?: FIRST_TIME))
        return Listing.Rows(listOfNotNull(
            row("computer", PhoneMessages.`buildMenuComputer`(), PhoneMessages.`buildMenuAutomatic`(), picks?.computerShown,
                PhoneBuildPicks.Change.Computer(null), computers).takeIf { computers.isNotEmpty() || picks?.computer != null },
            row("start", PhoneMessages.`buildMenuStart`(), PhoneMessages.`buildMenuAsSoonAsItCan`(), picks?.startShown,
                PhoneBuildPicks.Change.StartAt(null), listOf(time)),
            row("model", PhoneMessages.`uiTaskFactsModel`(), PhoneMessages.`buildMenuAutomatic`(), picks?.modelShown,
                PhoneBuildPicks.Change.Model(null), models),
            row("priority", PhoneMessages.`uiTaskFactsPriority`(), PhoneMessages.`uiTaskPriorityNormal`(), picks?.priority?.let(::words),
                PhoneBuildPicks.Change.PriorityTo(null), PhoneBuildPicks.Priority.entries.map {
                    Choice("priority:${it.key}", words(it), chosen = picks?.priority == it, does = Does.Picks(PhoneBuildPicks.Change.PriorityTo(it)))
                }),
            row("merging", PhoneMessages.`buildMenuMerging`(), PhoneMessages.`buildMenuAsProject`(), picks?.merging?.let(::words),
                PhoneBuildPicks.Change.MergingTo(null), PhoneBuildPicks.Merging.entries.map {
                    Choice("merging:${it.key}", words(it), detail = detail(it), chosen = picks?.merging == it,
                        does = Does.Picks(PhoneBuildPicks.Change.MergingTo(it)))
                }).takeIf { answer["merging"].flag || picks?.merging != null },
        ))
    }

    private fun row(id: String, title: String, usually: String, value: String?, back: PhoneBuildPicks.Change, choices: List<Choice>) =
        Row(id, title, value ?: usually, value != null, listOf(Choice("$id:usual", usually, chosen = value == null, does = Does.Picks(back))) + choices)

    /**
     * A place the Computer row lists, in the phone's language where the app itself names it: the computer sends Cloud
     * sandbox (`CLOUD`, src/shared/runsIn.ts) in its own language, and a draft keeps the name another screen wrote.
     */
    internal fun computerWords(id: String, name: String?): String = if (id == "cloud") PhoneMessages.`recordRunsOnCloud`() else name ?: id

    private fun words(priority: PhoneBuildPicks.Priority): String = when (priority) {
        PhoneBuildPicks.Priority.Urgent -> PhoneMessages.`uiTaskPriorityUrgent`()
        PhoneBuildPicks.Priority.High -> PhoneMessages.`uiTaskPriorityHigh`()
        PhoneBuildPicks.Priority.Low -> PhoneMessages.`uiTaskPriorityLow`()
    }

    /** The line names the setting too, where the row's own title does in the menu. */
    internal fun lineWords(priority: PhoneBuildPicks.Priority): String = when (priority) {
        PhoneBuildPicks.Priority.Urgent -> PhoneMessages.`uiTaskPriorityUrgent`()
        PhoneBuildPicks.Priority.High -> PhoneMessages.`buildMenuHighPriority`()
        PhoneBuildPicks.Priority.Low -> PhoneMessages.`buildMenuLowPriority`()
    }

    internal fun words(merging: PhoneBuildPicks.Merging): String = when (merging) {
        PhoneBuildPicks.Merging.Own -> PhoneMessages.`recordMergingOnItsOwn`()
        PhoneBuildPicks.Merging.Asks -> PhoneMessages.`recordMergingAsksFirst`()
    }

    private fun detail(merging: PhoneBuildPicks.Merging): String = when (merging) {
        PhoneBuildPicks.Merging.Own -> PhoneMessages.`buildMenuMergesOnItsOwnDetail`()
        PhoneBuildPicks.Merging.Asks -> PhoneMessages.`buildMenuAsksFirstDetail`()
    }
}
