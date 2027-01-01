package com.getinfinitary.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.getinfinitary.kit.PhoneCardDirection
import com.getinfinitary.kit.PhoneMessages

/**
 * A standing direction's words beside the link that named it in a card's body (docs/knowledge.md, "Directions a card
 * names"), the iPhone's popover on Android: the desktop summary's head over its whole words, which scroll once they are
 * taller than the room. It sits in the Box that holds the body view, whose top left the link's place is measured from.
 * `open` is null where the computer serves no Knowledge panel.
 */
@Composable
internal fun CardDirectionPopover(direction: PhoneCardDirection, open: (() -> Unit)?, close: () -> Unit) {
    val palette = LocalPalette.current
    val density = LocalDensity.current
    val window = LocalWindowInfo.current.containerSize
    val gap = with(density) { PhoneTheme.space2.roundToPx() }
    val insets = WindowInsets.safeDrawing
    val top = insets.getTop(density)
    val bottom = window.height - insets.getBottom(density)
    var link by remember(direction) { mutableStateOf<Rect?>(null) }
    val keys = remember(direction) { FocusRequester() }
    // The link's place counts from the body's physical left, while a Box starts at the right in Arabic.
    Box(Modifier.fillMaxWidth()) {
        Box(
            Modifier.align(AbsoluteAlignment.TopLeft).absoluteOffset(direction.left.dp, direction.top.dp)
                .size((direction.right - direction.left).coerceAtLeast(1f).dp, (direction.bottom - direction.top).coerceAtLeast(1f).dp)
                .onGloballyPositioned { link = it.boundsInWindow() },
        ) {
            val at = link ?: return@Box
            val under = at.bottom + MIN_ROOM.value * density.density <= bottom || at.top - top < bottom - at.bottom
            val room = (if (under) bottom - at.bottom else at.top - top) - gap * 2
            Popup(remember(under, gap) { BesideLink(under, gap) }, onDismissRequest = close, properties = PopupProperties(focusable = true)) {
                LaunchedEffect(direction) { runCatching { keys.requestFocus() } }
                val shape = RoundedCornerShape(PhoneTheme.cardRadius)
                Column(
                    Modifier.widthIn(max = minOf(320.dp, with(density) { (window.width - gap * 2).toDp() })).heightIn(max = with(density) { room.coerceAtLeast(0f).toDp() })
                        .shadow(12.dp, shape, ambientColor = palette.background, spotColor = palette.background)
                        .background(palette.panel, shape).border(1.dp, palette.lineStrong, shape)
                        .onKeyEvent { event ->
                            val act = when (event.key) { Key.Escape -> close; Key.Enter, Key.NumPadEnter -> open; else -> null }
                            if (act != null && event.type == KeyEventType.KeyDown) act()
                            act != null
                        }
                        .focusRequester(keys).focusable()
                        .semantics { testTagsAsResourceId = true; paneTitle = direction.id }
                        .testTag("card-direction").padding(PhoneTheme.space4),
                    verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(direction.id, style = PhoneFonts.mono, color = palette.muted, modifier = Modifier.testTag("card-direction-id"))
                        Text(direction.facts, style = PhoneFonts.caption, color = palette.muted, modifier = Modifier.testTag("card-direction-facts"))
                    }
                    Box(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).testTag("card-direction-scroll")) {
                        Text(direction.text, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.text, modifier = Modifier.testTag("card-direction-words"))
                    }
                    if (open != null) PhoneButton(PhoneMessages.`phoneCardDirectionOpen`(), tag = "card-direction-open", onClick = open)
                }
            }
        }
    }
}

/** Room under a link that takes the words of a short direction; less, and the popover opens over the link when that side is roomier. */
private val MIN_ROOM = 240.dp

private class BesideLink(private val under: Boolean, private val gap: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val start = if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left else anchorBounds.right - popupContentSize.width
        val x = start.coerceIn(gap, (windowSize.width - popupContentSize.width - gap).coerceAtLeast(gap))
        return IntOffset(x, if (under) anchorBounds.bottom + gap else anchorBounds.top - gap - popupContentSize.height)
    }
}
