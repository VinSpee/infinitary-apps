package com.getinfinitary.app

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages

private val CHEVRON = 34.dp
private val CHEVRON_TOUCH = 48.dp
private val HAIRLINE_INSET = 8.dp

/**
 * A card's button with a menu, the Mac's `MenuSplit`: one pill whose border wraps the words and a chevron, parted by a
 * hairline. A tap on the words presses the button; the chevron, and a long press on the words, open the menu.
 * [ReviewModelButton] picks a model, [BuildSettingsButton] settings for the builds an approval files.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun MenuSplitButton(
    id: String,
    words: AnnotatedString,
    chevronLabel: String,
    /** What the menu holds now, read after the chevron's label. */
    chevronState: String,
    chevronTag: String,
    primary: Boolean,
    danger: Boolean,
    muted: Boolean,
    enabled: Boolean,
    armed: Boolean,
    /** What follows the press, which only a screen reader hears, on the words' half. */
    follows: String?,
    onPress: () -> Unit,
    menu: @Composable (close: () -> Unit) -> Unit,
) {
    val palette = LocalPalette.current
    var open by remember(id) { mutableStateOf(false) }
    val color = choiceWords(palette, primary, danger, muted)
    val hairline = if (primary && !muted) palette.onAccent.copy(alpha = 0.35f) else palette.line
    val wordsTouch = remember { MutableInteractionSource() }
    val chevronTouch = remember { MutableInteractionSource() }
    Box(Modifier.sizeIn(minHeight = 48.dp), contentAlignment = Alignment.Center) {
        Row(
            Modifier.choiceFace(palette, primary, danger, muted, chosen = false, armed = armed, enabled = enabled)
                .drawBehind {
                    val x = if (layoutDirection == LayoutDirection.Ltr) size.width - CHEVRON.toPx() else CHEVRON.toPx()
                    drawLine(hairline, Offset(x, HAIRLINE_INSET.toPx()), Offset(x, size.height - HAIRLINE_INSET.toPx()), 1.dp.toPx())
                }
                .clip(RoundedCornerShape(PhoneTheme.controlRadius)).height(IntrinsicSize.Min)
                .clearAndSetSemantics {},
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f, fill = false).fillMaxHeight().indication(wordsTouch, ripple()), contentAlignment = Alignment.Center) {
                Text(words, style = PhoneFonts.callout.ownDirection(), color = color, textAlign = TextAlign.Center,
                    modifier = Modifier.padding(start = PhoneTheme.space4, end = PhoneTheme.space3, top = PhoneTheme.space2, bottom = PhoneTheme.space2))
            }
            Box(Modifier.width(CHEVRON).fillMaxHeight().indication(chevronTouch, ripple()), contentAlignment = Alignment.Center) {
                Icon(PhoneIcons.chevronDown, contentDescription = null, tint = if (primary || danger || muted) color else palette.secondary, modifier = Modifier.size(16.dp))
            }
        }
        // The touch halves stand over the drawn pill, each a button of its own to a finger, a keyboard and TalkBack. They are
        // taller than the pill, so the pill's own halves draw their presses, inside its border.
        Row(Modifier.matchParentSize()) {
            Box(Modifier.weight(1f).fillMaxHeight().testTag("card-action-$id")
                .then(described(if (armed) PhoneMessages.`uiCallArmed`() else null, follows))
                .semantics { text = words }
                .combinedClickable(wordsTouch, indication = null, enabled = enabled, role = Role.Button, onLongClickLabel = chevronLabel, onLongClick = { open = true }, onClick = onPress))
            Box(Modifier.width(CHEVRON_TOUCH).fillMaxHeight().testTag(chevronTag)
                .semantics {
                    contentDescription = chevronLabel
                    stateDescription = chevronState
                }
                .clickable(chevronTouch, indication = null, enabled = enabled, role = Role.DropdownList) { open = true })
        }
        if (open) menu { open = false }
    }
}

/** A menu row, checked while it is what stands. */
@Composable
internal fun MenuChoiceRow(tag: String, title: String, under: List<String>, chosen: Boolean, enabled: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { MenuRowWords(title, under, enabled = enabled) },
        leadingIcon = {
            if (chosen) Icon(PhoneIcons.check, contentDescription = null, tint = LocalPalette.current.accent, modifier = Modifier.size(18.dp))
        },
        enabled = enabled, onClick = onClick,
        modifier = Modifier.semantics { selected = chosen }.testTag(tag),
    )
}

/** The head of a row's own page, which stands in the menu's place and goes back to it. */
@Composable
internal fun MenuPageHead(tag: String, title: String, back: () -> Unit) {
    val palette = LocalPalette.current
    DropdownMenuItem(
        text = { Text(title, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.secondary) },
        leadingIcon = { BackChevron(18.dp, palette.secondary) },
        onClick = back, modifier = Modifier.testTag(tag),
    )
    HorizontalDivider(color = palette.line)
}

/** The words over a menu's rows that say whose they are. */
@Composable
internal fun MenuHead(words: String) {
    Text(words, style = PhoneFonts.caption.ownDirectionFromLeading(), color = LocalPalette.current.secondary,
        modifier = Modifier.padding(horizontal = PhoneTheme.space3, vertical = PhoneTheme.space2))
}

/** A row's title over the smaller lines that say whose it is, what stands or why it cannot be picked. */
@Composable
internal fun MenuRowWords(title: String, under: List<String>, enabled: Boolean = true, lit: Boolean = false) {
    val palette = LocalPalette.current
    Column {
        Text(title, style = PhoneFonts.callout.ownDirectionFromLeading(), color = if (enabled) palette.text else palette.secondary)
        under.forEach { Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = if (lit) palette.accent else palette.secondary) }
    }
}
