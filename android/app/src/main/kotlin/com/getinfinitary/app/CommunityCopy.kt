package com.getinfinitary.app

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCommunityPage
import com.getinfinitary.kit.PhoneMessages

/**
 * Under a shared item of Mine, the iPhone's `PhoneCommunityCopy`: what changed in either copy since both were last level,
 * opened in place in the words of the tasks and commits that did it (docs/listing-share.md, "Linked copies"). It never
 * draws what is in a file.
 */
@Composable
internal fun CommunityCopy(
    row: PhoneCommunityPage.Row, copy: PhoneCommunityPage.Copy, enabled: Boolean, openTask: (String) -> Unit,
    press: (PhoneCommunityPage.Press) -> Unit,
) {
    // A change that comes after this one was settled starts closed: its line was never opened.
    var open by rememberSaveable(row.id, copy.changed == null) { mutableStateOf(false) }
    // A phone with no app for https links makes openUri throw; the press then does nothing.
    val browser = LocalUriHandler.current
    val page = { url: String -> runCatching { browser.openUri(url) }; Unit }
    Column {
        copy.notes?.let { notes ->
            FlowRow(
                Modifier.semantics(mergeDescendants = true) {}.testTag("community-notes-${row.id}"),
                horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
            ) { for (note in notes) Quiet(note) }
        }
        if (copy.changed != null || copy.keep != null) FlowRow(
            horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            copy.changed?.let { ChangedToggle(it, open, "community-changed-${row.id}") { open = !open } }
            copy.keep?.let { keep ->
                PhoneButton(keep.label, enabled = enabled, tag = "community-keep-${row.id}", spoken = keep.name) { press(keep) }
            }
        }
        if (open) copy.changed?.let { changed ->
            Column(
                Modifier.padding(vertical = PhoneTheme.space2).testTag("community-told-${row.id}"),
                verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
            ) { for (side in changed.sides) Side(row.id, side, page, openTask) }
        }
        copy.proposed?.let { CopyLink(it.label, it.label, "community-proposed-${row.id}") { page(it.url) } }
    }
}

@Composable
private fun ChangedToggle(changed: PhoneCommunityPage.Changed, open: Boolean, tag: String, toggle: () -> Unit) {
    val palette = LocalPalette.current
    val state = if (open) PhoneMessages.`phoneTasksGroupExpanded`() else PhoneMessages.`phoneTasksGroupCollapsed`()
    Row(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(PhoneTheme.controlRadius)).clickable(role = Role.Button, onClick = toggle)
            .semantics { contentDescription = changed.name; stateDescription = state }.testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
    ) {
        Text(changed.label, style = PhoneFonts.callout, color = palette.text, modifier = Modifier.clearAndSetSemantics {})
        Icon(if (open) PhoneIcons.chevronUp else PhoneIcons.chevronDown, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(16.dp))
    }
}

/** One copy's changes, in words, then the files they touched. A title names the copy where both changed. */
@Composable
private fun Side(row: String, side: PhoneCommunityPage.CopySide, page: (String) -> Unit, openTask: (String) -> Unit) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        side.title?.let { Text(it, style = PhoneFonts.callout, color = palette.text, modifier = Modifier.semantics { heading() }) }
        side.none?.let { Quiet(it) }
        side.changes.forEachIndexed { index, change ->
            Column {
                Text(change.words, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.text)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), itemVerticalAlignment = Alignment.CenterVertically) {
                    Quiet(change.day)
                    change.by?.let { Quiet(it) }
                    change.link?.let { CopyLink(it.label, it.name, "community-commit-${side.id}-$index-$row") { page(it.url) } }
                    change.task?.let { CopyLink(it.key, it.name, "community-task-${side.id}-$index-$row") { openTask(it.id) } }
                }
            }
        }
        side.more?.let { Quiet(it) }
        Quiet(side.files)
    }
}

@Composable
private fun Quiet(words: String) =
    Text(words, style = PhoneFonts.caption.ownDirectionFromLeading(), color = LocalPalette.current.secondary)

@Composable
private fun CopyLink(words: String, spoken: String, tag: String, press: () -> Unit) = Box(
    Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = press).semantics { contentDescription = spoken }.testTag(tag),
    contentAlignment = Alignment.CenterStart,
) {
    Text(words, style = PhoneFonts.caption, color = LocalPalette.current.accent, modifier = Modifier.clearAndSetSemantics {})
}

/** Which of the person's items a listing is, chosen from every item it may be and none of them. */
@Composable
internal fun CommunityPicker(
    row: PhoneCommunityPage.Row, pick: PhoneCommunityPage.Pick, enabled: Boolean, press: (PhoneCommunityPage.Press) -> Unit,
) {
    val palette = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    Box(Modifier.padding(top = PhoneTheme.space2)) {
        PhoneButton(pick.shown, enabled = enabled, tag = "community-pick-${row.id}", spoken = "${pick.name}, ${pick.shown}") { open = true }
        DropdownMenu(open, onDismissRequest = { open = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            for (choice in pick.choices) DropdownMenuItem(
                text = { Text(choice.label, style = PhoneFonts.callout, color = if (choice.chosen) palette.accent else palette.text) },
                onClick = { open = false; if (!choice.chosen) press(choice.press) },
                modifier = Modifier.testTag("community-pick-${choice.id}").semantics { selected = choice.chosen },
            )
        }
    }
}
