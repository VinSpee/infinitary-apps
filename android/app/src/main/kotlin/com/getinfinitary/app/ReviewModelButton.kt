package com.getinfinitary.app

import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneReviewModels
import com.getinfinitary.kit.PhoneReviewPick
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonElement

/** What a card's review buttons need for their model menu, on a computer that reads a pick (`review-model-menu`). */
class ReviewModelChoices(
    /** The pick a button shows and its press carries. */
    val pick: (JsonElement) -> PhoneReviewPick?,
    /** Reads what the menu lists for a button, by the button's id. */
    val read: suspend (String) -> JsonElement,
    val choose: (PhoneReviewPick?) -> Unit,
)

/**
 * A review button with its model menu, the Mac's `ReviewModelSplit`: a tap on the words presses the button, and a pick on
 * the menu goes into its words.
 */
@Composable
internal fun ReviewModelButton(
    id: String,
    label: String,
    choices: ReviewModelChoices,
    pick: PhoneReviewPick?,
    primary: Boolean,
    danger: Boolean,
    muted: Boolean,
    enabled: Boolean,
    armed: Boolean,
    follows: String?,
    onPress: () -> Unit,
) {
    val palette = LocalPalette.current
    val color = choiceWords(palette, primary, danger, muted)
    val words = pick?.words(label)?.let { (before, name, after) ->
        buildAnnotatedString {
            append(before)
            withStyle(SpanStyle(color = if (primary || muted) color else palette.accent)) { append(name) }
            append(after)
        }
    } ?: AnnotatedString(label)
    MenuSplitButton(
        id, words, PhoneMessages.`cardReviewModelChevron`(label), pick?.shown ?: PhoneMessages.`recordModelMenuAuto`(), "review-model-$id",
        primary = primary, danger = danger, muted = muted, enabled = enabled, armed = armed, follows = follows, onPress = onPress,
    ) { close -> ReviewModelMenu(id, label, choices, pick, close) }
}

/**
 * The menu: Auto, then each level, whose row opens its own Auto and models in the menu's place. The levels are read from
 * the computer each time the menu opens.
 */
@Composable
private fun ReviewModelMenu(id: String, label: String, choices: ReviewModelChoices, pick: PhoneReviewPick?, close: () -> Unit) {
    val palette = LocalPalette.current
    var listing by remember { mutableStateOf<PhoneReviewModels.Listing?>(null) }
    var page by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(id) {
        listing = try {
            PhoneReviewModels.listing(choices.read(id), id, pick)
        } catch (caught: CancellationException) {
            throw caught
        } catch (caught: Exception) {
            PhoneReviewModels.Listing.Unread(caught.message ?: caught.toString())
        }
    }
    val choose = { picked: PhoneReviewPick? -> close(); choices.choose(picked) }
    val shown = (listing as? PhoneReviewModels.Listing.Levels)?.levels?.firstOrNull { it.id == page }
    DropdownMenu(true, onDismissRequest = close, containerColor = palette.panel,
        modifier = Modifier.sizeIn(minWidth = 240.dp).semantics { testTagsAsResourceId = true }.testTag("review-model-menu")) {
        if (shown != null) {
            MenuPageHead("review-model-back", shown.heading) { page = null }
            ModelRow(shown.auto, choose)
            shown.models.forEach { ModelRow(it, choose) }
            return@DropdownMenu
        }
        MenuHead(PhoneMessages.`cardReviewModelHead`(label))
        ModelRow(PhoneReviewModels.auto(pick), choose)
        HorizontalDivider(color = palette.line)
        when (val read = listing) {
            null -> ModelRow(PhoneReviewModels.Row("reading", PhoneMessages.`recordModelMenuReading`(), enabled = false), choose)
            is PhoneReviewModels.Listing.Unread ->
                ModelRow(PhoneReviewModels.Row("unread", PhoneMessages.`recordModelMenuUnread`(), detail = read.why, enabled = false), choose)
            is PhoneReviewModels.Listing.Levels -> read.levels.forEach { level ->
                DropdownMenuItem(
                    text = { MenuRowWords(level.title, listOfNotNull(level.chosenTitle), lit = true) },
                    leadingIcon = { SlotBars(level.id) }, trailingIcon = { RowChevron() },
                    onClick = { page = level.id }, modifier = Modifier.testTag("review-model-level-${level.id}"),
                )
            }
        }
    }
}

@Composable
private fun ModelRow(row: PhoneReviewModels.Row, choose: (PhoneReviewPick?) -> Unit) {
    MenuChoiceRow("review-model-${row.id}", row.title, row.under, row.chosen, row.enabled) { choose(row.pick) }
}
