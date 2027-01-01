package com.getinfinitary.app

import android.view.KeyEvent as NativeKeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import com.getinfinitary.kit.PhoneMessages

/**
 * The app's keyboard commands, one table that both the key handlers and Android's own shortcut list read, so the list
 * a person opens with Meta+/ names exactly the keys the app answers, in the catalog's words (docs/android.md, "Keyboard").
 * Ctrl stands for Ctrl or Meta, as a keyboard made for another system has one or the other where the command key sits,
 * except for Stop, whose Ctrl+C is the terminal's interrupt.
 */
enum class PhoneKeyCommand(
    val key: Key,
    /** The same key for Android's shortcut list, which names keys by their key code. */
    val keyCode: Int,
    val shift: Boolean = false,
    val alt: Boolean = false,
    /** Answers Ctrl alone, never Meta. */
    val ctrlOnly: Boolean = false,
    val label: () -> String,
) {
    Home(Key.One, NativeKeyEvent.KEYCODE_1, label = { PhoneMessages.`phoneTabHome`() }),
    Tasks(Key.Two, NativeKeyEvent.KEYCODE_2, label = { PhoneMessages.`phoneTabTasks`() }),
    Activity(Key.Three, NativeKeyEvent.KEYCODE_3, label = { PhoneMessages.`phoneTabActivity`() }),
    Panels(Key.Four, NativeKeyEvent.KEYCODE_4, label = { PhoneMessages.`phoneTabPanels`() }),
    FindTask(Key.F, NativeKeyEvent.KEYCODE_F, shift = true, label = { PhoneMessages.`phoneTasksFind`() }),
    FocusProject(Key.P, NativeKeyEvent.KEYCODE_P, shift = true, label = { PhoneMessages.`commandProjectFocusOpen`() }),
    ShowAllProjects(Key.P, NativeKeyEvent.KEYCODE_P, shift = true, alt = true, label = { PhoneMessages.`shellProjectShowAll`() }),
    BrowseCrew(Key.C, NativeKeyEvent.KEYCODE_C, shift = true, label = { PhoneMessages.`commandCrewBrowse`() }),
    Call(Key.C, NativeKeyEvent.KEYCODE_C, alt = true, label = { PhoneMessages.`phoneCallStart`() }),
    MuteCall(Key.U, NativeKeyEvent.KEYCODE_U, alt = true, label = { PhoneMessages.`phoneCallMute`() }),
    PreviousCard(Key.LeftBracket, NativeKeyEvent.KEYCODE_LEFT_BRACKET, shift = true, label = { PhoneMessages.`uiCardStackPrevious`() }),
    NextCard(Key.RightBracket, NativeKeyEvent.KEYCODE_RIGHT_BRACKET, shift = true, label = { PhoneMessages.`uiCardStackNext`() }),
    NextNewCard(Key.RightBracket, NativeKeyEvent.KEYCODE_RIGHT_BRACKET, shift = true, alt = true, label = { PhoneMessages.`uiCardStackShowNew`() }),
    PutAside(Key.M, NativeKeyEvent.KEYCODE_M, shift = true, label = { PhoneMessages.`commandCardsMinimize`() }),
    TurnCard(Key.Backslash, NativeKeyEvent.KEYCODE_BACKSLASH, label = { PhoneMessages.`commandCardsThread`() }),
    NextQuestion(Key.J, NativeKeyEvent.KEYCODE_J, label = { PhoneMessages.`commandCardsNextQuestion`() }),
    PreviousQuestion(Key.J, NativeKeyEvent.KEYCODE_J, shift = true, label = { PhoneMessages.`commandCardsPreviousQuestion`() }),
    Undo(Key.Z, NativeKeyEvent.KEYCODE_Z, label = { PhoneMessages.`phoneCardsSwipeUndo`() }),
    Settings(Key.Comma, NativeKeyEvent.KEYCODE_COMMA, label = { PhoneMessages.`phoneCommonSettings`() }),
    YourComputer(Key.I, NativeKeyEvent.KEYCODE_I, label = { PhoneMessages.`phoneAppYourComputer`() }),
    Back(Key.LeftBracket, NativeKeyEvent.KEYCODE_LEFT_BRACKET, label = { PhoneMessages.`shellTopBarBack`() }),
    HideKeyboard(Key.K, NativeKeyEvent.KEYCODE_K, shift = true, label = { PhoneMessages.`phoneAppHideKeyboard`() }),
    Send(Key.Enter, NativeKeyEvent.KEYCODE_ENTER, label = { PhoneMessages.`phoneCommonSend`() }),
    Stop(Key.C, NativeKeyEvent.KEYCODE_C, ctrlOnly = true, label = { PhoneMessages.`crewmateStop`() }),
    ;

    /** Whether this press is the command's chord: its key with exactly its modifiers. */
    fun matches(event: KeyEvent): Boolean {
        val command = if (ctrlOnly) event.isCtrlPressed && !event.isMetaPressed else event.isCtrlPressed || event.isMetaPressed
        return event.key == key && command && event.isShiftPressed == shift && event.isAltPressed == alt
    }

    /** The command's line in Android's shortcut list: its words and its chord with Ctrl. */
    fun shortcut(): KeyboardShortcutInfo {
        var modifiers = NativeKeyEvent.META_CTRL_ON
        if (shift) modifiers = modifiers or NativeKeyEvent.META_SHIFT_ON
        if (alt) modifiers = modifiers or NativeKeyEvent.META_ALT_ON
        return KeyboardShortcutInfo(label(), keyCode, modifiers)
    }

    companion object {
        /** The command a press makes, if any. */
        fun of(event: KeyEvent): PhoneKeyCommand? = entries.firstOrNull { it.matches(event) }

        /** Android's shortcut list for the app: every command, in the table's order, under the app's name. */
        fun group(appName: String): KeyboardShortcutGroup = KeyboardShortcutGroup(appName, entries.map { it.shortcut() })
    }
}

/**
 * The shown card's minus, which Ctrl+Shift+M presses, as Shift-Command-M does on the iPhone: the shown card on Home and
 * the card a panel shows each register theirs while it can be pressed, and the workspace's keys press the one in view.
 */
internal object CardAsideKeys {
    private var aside: ((Boolean) -> Unit)? = null
    private var panel: ((Boolean) -> Unit)? = null

    /** Presses Home's card's minus, or with [inPanel] the panel card's, and answers true, or false while none is registered. `spoken` says a call's voice pressed it. */
    fun press(inPanel: Boolean = false, spoken: Boolean = false): Boolean = (if (inPanel) panel else aside)?.let { it(spoken); true } ?: false

    @Composable
    fun Register(active: Boolean, inPanel: Boolean = false, onAside: (spoken: Boolean) -> Unit) {
        val current by rememberUpdatedState(onAside)
        DisposableEffect(active, inPanel) {
            if (!active) return@DisposableEffect onDispose {}
            val entry: (Boolean) -> Unit = { current(it) }
            if (inPanel) panel = entry else aside = entry
            onDispose {
                if (inPanel && panel === entry) panel = null
                if (!inPanel && aside === entry) aside = null
            }
        }
    }
}
