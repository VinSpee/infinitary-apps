package com.getinfinitary.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TimeInput
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TimePickerDialog
import androidx.compose.material3.TimePickerDialogDefaults
import androidx.compose.material3.TimePickerDisplayMode
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneBuildMenu
import com.getinfinitary.kit.PhoneBuildPicks
import com.getinfinitary.kit.PhoneFormats
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneWords
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonElement
import java.time.LocalTime
import java.time.ZoneId

/** What a ready plan's approval needs for its settings menu, on a computer that reads the picks (`build-menu`). */
class BuildSettingsChoices(
    /** The settings the line above the buttons names and a button's press carries. */
    val picks: (JsonElement) -> PhoneBuildPicks?,
    /** Reads what the menu lists for a button, by the button's id. */
    val read: suspend (String) -> JsonElement,
    val choose: (actionId: String, change: PhoneBuildPicks.Change) -> Unit,
)

/**
 * A ready plan card's approval with its settings menu, the Mac's `BuildSplit` (docs/android/approval-settings-menu.md). A
 * pick starts nothing and the button's words stay as they are: the line above the buttons names the picks, and the press
 * carries them.
 */
@Composable
internal fun BuildSettingsButton(
    id: String,
    label: String,
    choices: BuildSettingsChoices,
    picks: PhoneBuildPicks?,
    primary: Boolean,
    danger: Boolean,
    muted: Boolean,
    enabled: Boolean,
    armed: Boolean,
    follows: String?,
    onPress: () -> Unit,
) {
    /** The clock reading the time picker opened at, while it is open. */
    var timing by remember(id) { mutableStateOf<String?>(null) }
    MenuSplitButton(
        id, AnnotatedString(label), PhoneMessages.`buildMenuChevron`(label),
        picks?.let { PhoneWords.list(it.words) } ?: PhoneMessages.`buildMenuUsual`(), "build-menu-$id",
        primary = primary, danger = danger, muted = muted, enabled = enabled, armed = armed, follows = follows, onPress = onPress,
    ) { close -> BuildSettingsMenu(id, label, choices, picks, { timing = it }, close) }
    timing?.let { at ->
        StartTimeDialog(at) { time ->
            timing = null
            if (time != null) choices.choose(id, PhoneBuildPicks.Change.StartAt(PhoneBuildPicks.Start(time, ZoneId.systemDefault().id)))
        }
    }
}

/** The picks above the buttons, in the rows' order, each whole on its own. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BuildPicksLine(picks: PhoneBuildPicks) {
    val palette = LocalPalette.current
    val spoken = PhoneWords.list(picks.words)
    FlowRow(
        Modifier.fillMaxWidth().padding(start = PhoneTheme.space3, end = PhoneTheme.space3, top = PhoneTheme.space2).testTag("card-build-picks").clearAndSetSemantics { text = AnnotatedString(spoken) },
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3, Alignment.End),
    ) {
        picks.words.forEach { Text(it, style = PhoneFonts.caption.ownDirection(), color = palette.accent) }
    }
}

/**
 * The menu: Usual settings, then each setting over its value now, whose row opens its choices in the menu's place. The
 * rows are read from the computer each time the menu opens.
 */
@Composable
private fun BuildSettingsMenu(
    id: String, label: String, choices: BuildSettingsChoices, picks: PhoneBuildPicks?, askTime: (String) -> Unit, close: () -> Unit,
) {
    val palette = LocalPalette.current
    var listing by remember { mutableStateOf<PhoneBuildMenu.Listing?>(null) }
    var page by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(id) {
        listing = try {
            PhoneBuildMenu.listing(choices.read(id), picks)
        } catch (caught: CancellationException) {
            throw caught
        } catch (caught: Exception) {
            PhoneBuildMenu.Listing.Unread(caught.message ?: caught.toString())
        }
    }
    val choose = { choice: PhoneBuildMenu.Choice ->
        close()
        when (val does = choice.does) {
            is PhoneBuildMenu.Does.Picks -> choices.choose(id, does.change)
            is PhoneBuildMenu.Does.AsksTime -> askTime(does.at)
        }
    }
    val shown = (listing as? PhoneBuildMenu.Listing.Rows)?.rows?.firstOrNull { it.id == page }
    DropdownMenu(true, onDismissRequest = close, containerColor = palette.panel,
        modifier = Modifier.sizeIn(minWidth = 240.dp).semantics { testTagsAsResourceId = true }.testTag("build-menu")) {
        if (shown != null) {
            MenuPageHead("build-menu-back", shown.title) { page = null }
            shown.choices.forEach { choice ->
                MenuChoiceRow("build-menu-${choice.id}", choice.title, listOfNotNull(choice.side, choice.detail), choice.chosen, choice.enabled) { choose(choice) }
            }
            return@DropdownMenu
        }
        MenuHead(PhoneMessages.`buildMenuHead`(label))
        MenuChoiceRow("build-menu-usual", PhoneMessages.`buildMenuUsual`(), emptyList(), chosen = picks == null, enabled = true) {
            close()
            choices.choose(id, PhoneBuildPicks.Change.Usual)
        }
        HorizontalDivider(color = palette.line)
        when (val read = listing) {
            null -> MenuChoiceRow("build-menu-reading", PhoneMessages.`buildMenuReading`(), emptyList(), chosen = false, enabled = false) {}
            is PhoneBuildMenu.Listing.Unread ->
                MenuChoiceRow("build-menu-unread", PhoneMessages.`buildMenuUnread`(), listOf(read.why), chosen = false, enabled = false) {}
            is PhoneBuildMenu.Listing.Rows -> read.rows.forEach { row ->
                DropdownMenuItem(
                    text = { MenuRowWords(row.title, listOf(row.value), lit = row.picked) }, trailingIcon = { RowChevron() },
                    onClick = { page = row.id }, modifier = Modifier.testTag("build-menu-row-${row.id}"),
                )
            }
        }
    }
}

/** The Start row's time on the system's own picker; turning it changes nothing until Set, which hands back a clock reading. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StartTimeDialog(at: String, done: (String?) -> Unit) {
    val palette = LocalPalette.current
    val opens = PhoneFormats.clockTime(at) ?: LocalTime.MIDNIGHT
    val state = rememberTimePickerState(opens.hour, opens.minute)
    var mode by remember { mutableStateOf(TimePickerDisplayMode.Picker) }
    val chosen = palette.accent.copy(alpha = 0.18f)
    // The app's scheme names no primary or tertiary container and no surface tint, so the picked hour, the picked half of
    // the day and the dialog's own surface would show Material's.
    val scheme = MaterialTheme.colorScheme.copy(
        surfaceTint = palette.panel, primaryContainer = chosen, onPrimaryContainer = palette.accent, tertiaryContainer = chosen, onTertiaryContainer = palette.accent,
    )
    MaterialTheme(colorScheme = scheme) {
        TimePickerDialog(
            onDismissRequest = { done(null) },
            title = { Text(PhoneMessages.`buildMenuStartTime`(), style = PhoneFonts.headline, color = palette.text, modifier = Modifier.padding(bottom = PhoneTheme.space4)) },
            modifier = Modifier.semantics { testTagsAsResourceId = true }.testTag("build-start-time"),
            containerColor = palette.panel,
            modeToggleButton = {
                TimePickerDialogDefaults.DisplayModeToggle(
                    onDisplayModeChange = { mode = if (mode == TimePickerDisplayMode.Picker) TimePickerDisplayMode.Input else TimePickerDisplayMode.Picker },
                    displayMode = mode,
                )
            },
            dismissButton = { PhoneButton(PhoneMessages.`phoneCommonCancel`(), tag = "build-start-cancel") { done(null) } },
            confirmButton = {
                PhoneButton(PhoneMessages.`buildMenuSet`(), primary = true, tag = "build-start-set") { done(PhoneFormats.clockReading(state.hour, state.minute)) }
            },
        ) {
            if (mode == TimePickerDisplayMode.Picker) TimePicker(state) else TimeInput(state)
        }
    }
}
