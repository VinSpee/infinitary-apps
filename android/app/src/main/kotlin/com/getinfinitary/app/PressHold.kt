package com.getinfinitary.app

import android.animation.ValueAnimator
import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneChrome
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneNewWalk
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSwipeCardVersion
import com.getinfinitary.kit.PhoneSwipeDecideMotion
import com.getinfinitary.kit.PhoneSwipeDropReason
import com.getinfinitary.kit.PhoneSwipeHold
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlin.math.max

/**
 * A card's press, built when its button, throw or menu pick asked and sent when called. `giveBack` is for one held for
 * Undo that never goes: what it carries is still in its card's field, unless the question left with that field.
 */
class CardSend(val giveBack: () -> Unit = {}, private val send: suspend () -> Unit) {
    suspend operator fun invoke() = send()
}

/**
 * The choice Home holds for 4 seconds with Undo (primitives/predicted-changes.md, "The wait before a send"), one for the
 * card row and Swipe to decide's deck alike: a throw's, a menu pick's or a tapped button's. The workspace keeps it, so a
 * choice goes on waiting while another tab shows.
 */
internal class PressHold(private val session: PhoneSession, private val scope: CoroutineScope) {
    /** The card Undo, or a choice that could not be sent, brings back in front: `from` is the side a throw took it to. */
    class Back(val card: String, val from: Float?, val undone: Boolean)

    private val hold = PhoneSwipeHold<CardSend>()
    // The hold is a plain object, so each change to it bumps this for what drew it to draw again.
    private var changes by mutableIntStateOf(0)
    private var timer: Job? = null
    private var side: Float? = null
    var heldAt = 0L
        private set
    var notSent by mutableStateOf<String?>(null)
    /** The card to bring back, until what draws Home's cards next has it in front. */
    var back by mutableStateOf<Back?>(null)
    /** The deck's own way to bring a card back at once, over the one on screen. */
    var bringsBack: ((Back) -> Unit)? = null
    /** Whether the person went on to something else, which a choice that could not be sent never takes them from. */
    var wentOn: (() -> Boolean)? = null
    /** The card that came up in the row as the held one left it. */
    var next: String? = null

    val current: PhoneSwipeHold.Entry<CardSend>? get() = changes.let { hold.current }
    /** The held card and those whose choice went to be sent, which Home leaves out. */
    val hidden: Set<String> get() = changes.let { hold.hidden }

    private val canChange get() = session.reach.value == PhoneReach.InReach && session.changesOff.value == null

    /**
     * Holds a choice made on `version`, sending the one held before it; false, with nothing held, when the phone cannot
     * change its computer, whose refusal the press then hears by going at once.
     */
    fun take(version: PhoneSwipeCardVersion, label: String, side: Float?, send: CardSend): Boolean {
        if (!canChange) return false
        if (hold.holds(version.cardId)) return true
        notSent = null
        check()
        val (token, effect) = hold.hold(version, label, send)
        this.side = side
        back = null; next = null
        heldAt = SystemClock.uptimeMillis()
        timer?.cancel()
        follow(effect)
        timer = scope.launch {
            delay(PhoneSwipeDecideMotion.UNDO_HOLD_MS)
            check()
            follow(hold.timerFired(token))
        }
        return true
    }

    /** Sends the held choice at once: a press that goes at once, the swipe menu, leaving the app or its computer, or the switch going off. */
    fun flush(): Job? {
        check()
        timer?.cancel()
        return follow(hold.flush())
    }

    fun undo(): Boolean {
        val undone = hold.undo() as? PhoneSwipeHold.Effect.Undone ?: return false
        timer?.cancel()
        notSent = null
        changes++
        bring(Back(undone.entry.version.cardId, side, undone = true))
        return true
    }

    /**
     * Drops a held choice whose card changed, closed or can no longer be reached. The timer and a send ask it too: what
     * the session last heard reaches this hold a moment after the session has it.
     */
    fun check() {
        val before = hold.hidden
        val cards = onStage(session.cards.value)
        dropped(hold.stackChanged(cards.map(PhoneSwipeCardVersion::of)), cards)
        dropped(hold.reachChanged(canChange), cards)
        if (hold.hidden != before) changes++
    }

    private fun dropped(effect: PhoneSwipeHold.Effect<CardSend>, cards: List<PhoneCard>) {
        val (entry, why) = effect as? PhoneSwipeHold.Effect.Dropped ?: return
        timer?.cancel()
        entry.payload.giveBack()
        notSent = when (why) {
            PhoneSwipeDropReason.Changed -> PhoneMessages.`phoneCardsSwipeNotSentChanged`()
            PhoneSwipeDropReason.Closed -> PhoneMessages.`phoneCardsSwipeNotSentClosed`()
            // In reach, the computer stopped taking changes, which its own line says.
            PhoneSwipeDropReason.Unreachable -> if (session.reach.value == PhoneReach.InReach) null
                else PhoneMessages.`phoneCardsSwipeNotSentOutOfReach`(`computer` = session.mac.value.name)
        }
        if (cards.any { it.id == entry.version.cardId } && wentOn?.invoke() != true) bring(Back(entry.version.cardId, null, undone = false))
    }

    private fun bring(card: Back) { bringsBack?.invoke(card) ?: run { back = card } }

    private fun follow(effect: PhoneSwipeHold.Effect<CardSend>): Job? {
        changes++
        val entry = (effect as? PhoneSwipeHold.Effect.Send)?.entry ?: return null
        return session.launch {
            try { entry.payload() } catch (_: Exception) {
            } finally { hold.settled(entry.version.cardId); changes++ }
        }
    }
}

/** Home's hold for `session`, which sends what it holds as the app leaves the screen or turns to another computer. */
@Composable
internal fun rememberPressHold(session: PhoneSession): PressHold {
    val scope = rememberCoroutineScope()
    val hold = remember(session) { PressHold(session, scope) }
    LaunchedEffect(hold) { combine(session.cards, session.reach, session.changesOff) { _, _, _ -> }.collect { hold.check() } }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(hold, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) hold.flush() }
        val sends = { hold.flush() }
        session.sendsHeld = sends
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            if (session.sendsHeld === sends) session.sendsHeld = null
            hold.flush()
        }
    }
    return hold
}

/** Home's Undo for `hold`, which the pager's button and Ctrl+Z press alike; `onBack` lets go of a past card shown over it. */
@Composable
internal fun rememberUndo(hold: PressHold, keys: PagerKeys?, swipe: Boolean, onBack: () -> Unit): () -> Unit {
    val undo: () -> Unit = { if (hold.undo()) onBack() }
    val undoNow by rememberUpdatedState(undo)
    DisposableEffect(keys, hold) {
        val mine: () -> Boolean = { (hold.current != null).also { if (it) undoNow() } }
        keys?.undo = mine
        onDispose { if (keys != null && keys.undo === mine) keys.undo = null }
    }
    // Turning the switch off sends a held choice at once.
    val swiped = remember(hold) { booleanArrayOf(swipe) }
    LaunchedEffect(hold, swipe) { if (swiped[0] && !swipe) hold.flush(); swiped[0] = swipe }
    return undo
}

/** Why the choice held last was not sent, over the pager. */
@Composable
internal fun NotSentLine(hold: PressHold) {
    hold.notSent?.let {
        Text(it, style = PhoneFonts.callout.ownDirectionFromLeading(), color = LocalPalette.current.warning,
            modifier = Modifier.padding(horizontal = PhoneTheme.space4, vertical = 4.dp).testTag("swipe-not-sent"))
    }
}

/**
 * The pager of Home's row and deck: a chevron, the count with its menu of the cards' titles or, while a choice waits, Undo
 * in the count's place, a chevron, and "N new" beside them. Undo stands alone once fewer than two cards are left, as on the
 * desktop. `at` is the place of `current`, the card shown, in `cards`.
 *
 * The captain's "Short Undo with arrows": beside the message box Undo leaves out the choice's name, and "N new" waits. With
 * both, the pill outgrew the row, so the pager moved under the card and the card shrank as each choice landed, and grew back
 * four seconds later.
 */
@Composable
internal fun CardPager(
    hold: PressHold, scene: CrewSceneHost, cards: List<PhoneCard>, at: Int, aside: Boolean, walk: PhoneNewWalk, isNew: (PhoneCard) -> Boolean,
    turn: (Int) -> Unit, show: (PhoneCard) -> Unit, showNew: () -> Unit, undo: () -> Unit,
) {
    val palette = LocalPalette.current
    val view = LocalView.current
    val current = cards.getOrNull(at)
    val held = hold.current
    val chrome = LocalHomeChrome.current
    val saying = held != null || hold.notSent != null
    LaunchedEffect(chrome, saying) { chrome?.change { pin(PhoneChrome.Pin.Undo, saying) } }
    val undoInPill = held != null && chrome?.overRow == true
    val count = PhoneMessages.`phoneCardsPagerPosition`(`position` = PhoneCardLinks.number(at + 1), `total` = PhoneCardLinks.number(cards.size))
    PagerPlace((cards.size > 1 || held != null) && !aside, count, undo = held != null, pager = {
        Row(
            Modifier.fillMaxHeight().widthIn(min = if (undoInPill) chrome!!.restingPager.dp else 0.dp).testTag("card-pager"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            if (cards.size > 1) PagerArrow(PhoneIcons.chevronLeft, PhoneNewWalk.newBefore(cards, current, isNew), "card-new-dot-previous") { turn(-1) }
            if (held != null) {
                val rate = scene.kept.value.rate(view.display?.refreshRate ?: 60f)
                UndoCapsule(held.label, hold.heldAt, ValueAnimator.areAnimatorsEnabled(), rate, inPill = undoInPill,
                    modifier = if (undoInPill) Modifier.weight(1f, fill = false) else Modifier, undo)
            } else {
                var menu by remember { mutableStateOf(false) }
                Box {
                    Text(
                        count, style = PhoneFonts.mono, color = palette.secondary,
                        modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { menu = true }
                            .wrapContentHeight().padding(horizontal = PhoneTheme.space2).testTag("card-pager-count"),
                    )
                    DropdownMenu(menu, onDismissRequest = { menu = false }, containerColor = palette.panel, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
                        cards.forEach { card ->
                            DropdownMenuItem(
                                text = { Text(card.title, style = PhoneFonts.callout.ownDirectionFromLeading(), color = palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                onClick = { menu = false; show(card) },
                                modifier = Modifier.testTag("card-pager-pick-${card.id}"),
                            )
                        }
                    }
                }
            }
            if (cards.size > 1) PagerArrow(PhoneIcons.chevronRight, PhoneNewWalk.newAfter(cards, current, isNew), "card-new-dot-next") { turn(1) }
        }
    }) {
        if (!undoInPill && walk.unshown(cards, current, isNew).isNotEmpty()) NewCards(walk.fresh(cards, current, isNew).size, showNew)
    }
}

/**
 * The Undo capsule in the count's place while a choice is held: the undo mark, "Undo", a gap and the choice, or "Undo" alone
 * in the pill beside the message box ([inPill]), and a ring that drains over the 4 seconds, drawn again no faster than the crew scene's level allows, and whole and still with animations off.
 */
@Composable
private fun UndoCapsule(label: String, since: Long, motion: Boolean, rate: Float, inPill: Boolean, modifier: Modifier, onUndo: () -> Unit) {
    val palette = LocalPalette.current
    val words = PhoneMessages.`phoneCardsSwipeUndoChoice`(`choice` = label)
    var left by remember(since) { mutableFloatStateOf(1f) }
    if (motion) LaunchedEffect(since, rate) {
        val step = (1000f / rate.coerceIn(1f, 120f)).toLong()
        while (left > 0f) {
            left = max(0f, 1f - (SystemClock.uptimeMillis() - since) / PhoneSwipeDecideMotion.UNDO_HOLD_MS.toFloat())
            delay(step)
        }
    }
    Row(
        // The tag sits outside the cleared words, which would clear it too.
        modifier.testTag("swipe-undo").heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onUndo)
            .clearAndSetSemantics { contentDescription = words },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            // In the pager's pill, which is the button's surface, it draws none of its own.
            Modifier.widthIn(max = 220.dp).height(30.dp)
                .then(
                    if (inPill) Modifier
                    else Modifier.clip(RoundedCornerShape(50)).background(palette.raised).border(1.dp, palette.lineStrong, RoundedCornerShape(50))
                        .padding(start = 10.dp, end = 8.dp)
                ),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(PhoneIcons.undo, contentDescription = null, tint = palette.text, modifier = Modifier.size(14.dp))
            Text(if (inPill) PhoneMessages.`phoneCardsSwipeUndo`() else words, style = PhoneFonts.caption.ownDirectionFromLeading(), fontWeight = FontWeight.Medium, color = palette.text, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            val accent = palette.accent
            val track = palette.line
            Canvas(Modifier.size(16.dp)) {
                val stroke = Stroke(width = 2.dp.toPx())
                drawArc(track, 0f, 360f, false, style = stroke)
                drawArc(accent, -90f, 360f * left, false, style = stroke)
            }
        }
    }
}
