package com.getinfinitary.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.onGloballyPositioned
import com.getinfinitary.kit.PhoneMessages
import kotlinx.coroutines.flow.first

/**
 * Waits until buttons at the card's foot can scroll into view after something above them grew. While reading holds the
 * chrome aside, the card's drawn edge stands above its scroller's own bottom, where the buttons would come into view
 * behind the bottom row, so the chrome comes back first and its room settles.
 */
internal suspend fun HomeChrome?.standsForReveal() {
    this?.showAll()
    if (this != null) snapshotFlow { hidden || fold == 0f }.first { it }
    // The first frame lays out that room and the new height, which the scroller reads in the second.
    repeat(2) { withFrameNanos {} }
}

@Composable
internal fun DiscardQuestion(enabled: Boolean, face: CardFacePlace?, answer: (Boolean) -> Unit) =
    ConfirmQuestion(PhoneMessages.`cardMergeDiscardConfirm`(), PhoneMessages.`cardMergeDiscard`(), danger = true,
        tag = "card-discard", enabled = enabled, face = face, answer = answer)

/**
 * A choice that asks first, in place of the foot's choices: its question, then Cancel, focused, and the choice itself.
 * It stands taller than the choices it replaces, so it scrolls into view as it opens, its buttons last: they win a card
 * too short for both. On the card's face (`face`) they then stay in view as the card loses room or its status line changes height (`keepsInView`).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ConfirmQuestion(words: String, yes: String, danger: Boolean, tag: String, enabled: Boolean, face: CardFacePlace?, answer: (Boolean) -> Unit) {
    val cancel = remember { FocusRequester() }
    val whole = remember { BringIntoViewRequester() }
    val buttons = remember { BringIntoViewRequester() }
    var buttonsAt by remember { mutableStateOf<Rect?>(null) }
    val chrome = LocalHomeChrome.current
    Column(Modifier.fillMaxWidth().bringIntoViewRequester(whole).padding(horizontal = PhoneTheme.space3, vertical = PhoneTheme.space2)) {
        Text(words, color = LocalPalette.current.secondary)
        FlowRow(Modifier.fillMaxWidth().bringIntoViewRequester(buttons).onGloballyPositioned { placed -> face?.of(placed)?.let { buttonsAt = it } }, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.End)) {
            Box(Modifier.focusRequester(cancel)) {
                PhoneButton(PhoneMessages.`recordDropCancel`(), tag = "$tag-cancel") { answer(false) }
            }
            Box(Modifier.onPreviewKeyEvent { it.key == Key.Enter || it.key == Key.NumPadEnter }) {
                PhoneButton(yes, primary = !danger, danger = danger, enabled = enabled, tag = "$tag-confirm") { answer(true) }
            }
        }
    }
    LaunchedEffect(cancel) {
        cancel.requestFocus()
        chrome.standsForReveal()
        whole.bringIntoView()
        buttons.bringIntoView()
        face?.keepsInView { buttonsAt }
    }
}
