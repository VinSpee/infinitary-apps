package com.getinfinitary.app

import android.app.Application
import android.view.KeyEvent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.rules.ActivityScenarioRule
import com.getinfinitary.kit.JoinedMac
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneDialer
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneKeptMacs
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSwipeToDecide
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A tapped choice, Got it and Done wait 4 seconds with Undo before they are sent, as a throw does, whether Swipe to decide
 * is on or off (outside issues #2904 and #2781: a choice pressed by mistake could not be taken back). Which choices wait is
 * `PhonePressWaitTest`'s, and the order of sends and drops `PhoneSwipeToDecideTest`'s; these check that Home's row and deck
 * keep to them. Data: the iPhone kit's Home fixture, its chart card with Publish the chart and Hold it, then the buoys.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CardPressWaitTest : PhoneScreenFixture() {
    private val rule get() = compose as AndroidComposeTestRule<*, *>
    private val chart = StandInComputer.home.list[0]
    private val buoys = StandInComputer.home.list[1]
    private val plan = JsonObject(chart.jsonObject - setOf("lifecycleId", "offerId", "currentUpdateId") + mapOf(
        "id" to JsonPrimitive("c-plan"), "title" to JsonPrimitive("Plan the northern entrance"), "messages" to JsonArray(emptyList()),
        "ending" to PhoneJson.obj("how" to JsonPrimitive("chose"), "at" to JsonPrimitive(1_797_199_000_000), "actionId" to JsonPrimitive("publish"),
            "label" to JsonPrimitive("Publish the chart"), "by" to JsonPrimitive("captain")),
    ))
    private val computer = StandInComputer(mapOf(PhoneCardRequest.`past`.raw to plan))
    private var seq = 0

    private val note = PhoneJson.obj(
        "id" to JsonPrimitive("c-note"), "title" to JsonPrimitive("The tide note"), "author" to JsonPrimitive("firstmate"),
        "body" to JsonPrimitive("<p>The next tide is in the morning.</p>"), "actions" to JsonArray(emptyList()),
        "noteDone" to PhoneJson.obj("label" to JsonPrimitive("Got it"), "restWords" to JsonPrimitive("Got it\u2003the note stays saved"),
            "closesTask" to JsonPrimitive(false)),
        "lifecycleId" to JsonPrimitive("life-note-1"), "offerId" to JsonPrimitive("offer-note-1"),
    )

    /** Home with `cards`, its clock still from here on, so a wait runs only as far as the test says. */
    private fun home(cards: List<JsonElement>, swipe: Boolean): PhoneSession {
        val saved = PreferencesSaved(context)
        PhoneSwipeToDecide.save(swipe, saved)
        val session = inReach(computer, cards = JsonArray(cards), appearance = PhoneAppearance(saved))
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        return session
    }

    /** The answers sent so far, as the channel's own word and what was pressed. */
    private fun answers() = computer.invokes.mapNotNull { invoke ->
        when (invoke["channel"].text) {
            PhoneCardRequest.`act`.raw -> "${invoke["args"].list[0].text} ${invoke["args"].list[1].text}"
            PhoneCardRequest.`noteDone`.raw -> "${invoke["args"].list[0].text} done"
            PhoneCardRequest.`minimize`.raw -> "${invoke["args"].list[0].text} aside"
            else -> null
        }
    }

    private fun moment() { compose.mainClock.advanceTimeBy(600); compose.waitForIdle() }
    private fun tap(tag: String, card: String) {
        compose.onNode(hasTestTag(tag) and hasAnyAncestor(hasTestTag("card-$card"))).performClick()
        moment()
    }
    private fun restack(session: PhoneSession, cards: List<JsonElement>, arrived: (PhoneSession) -> Boolean) {
        computer.frame("t" to "push", "seq" to ++seq, "channel" to "inf:cards", "payload" to JsonArray(cards))
        until { computer.answer(JsonArray(cards)); arrived(session) }
        moment()
    }

    private fun undoTakesATapBack(swipe: Boolean) {
        val session = home(listOf(chart, buoys), swipe)
        compose.onNode(hasTestTag("card-reply") and hasAnyAncestor(hasTestTag("card-c-chart"))).performScrollTo().performTextInput("Once the buoy is checked.")
        moment()
        tap("card-action-hold", "c-chart")
        compose.onNodeWithText("The buoy count is in").assertIsDisplayed()
        assertEquals(
            listOf(PhoneMessages.`phoneCardsSwipeUndoChoice`(`choice` = "Hold it")),
            compose.onNodeWithTag("swipe-undo").fetchSemanticsNode().config[SemanticsProperties.ContentDescription],
        )
        picture("press-wait-undo-${if (swipe) "deck" else "row"}")
        compose.onNodeWithTag("swipe-undo").performClick()
        moment()
        compose.onNodeWithText("Chart the northern entrance").assertIsDisplayed()
        compose.onNode(hasTestTag("card-reply") and hasAnyAncestor(hasTestTag("card-c-chart"))).assertTextContains("Once the buoy is checked.")
        undoRunsOut()
        assertEquals("What was taken back never goes", emptyList<String>(), answers())
        assertEquals("Once the buoy is checked.", session.drafts.words.value["c-chart"])

        // Pressed again and left alone, it goes once.
        tap("card-action-hold", "c-chart")
        assertEquals(emptyList<String>(), answers())
        undoRunsOut()
        until { answers().isNotEmpty() }
        undoRunsOut()
        assertEquals(listOf("c-chart hold"), answers())
    }

    @Test fun undoTakesATappedChoiceBackInTheRow() = undoTakesATapBack(swipe = false)
    @Test fun undoTakesATappedChoiceBackInTheDeck() = undoTakesATapBack(swipe = true)

    /** The rule: after the last card Undo stands there alone, over the crew. */
    private fun theLastCardLeavesUndoAlone(swipe: Boolean) {
        home(listOf(note), swipe)
        tap("note-done", "c-note")
        assertTrue("The card left Home", !showing("card-c-note"))
        compose.onNodeWithTag("swipe-undo").assertIsDisplayed()
        assertTrue("No arrows or count stand beside it", !showing("card-pager-count") && !showing("card-new"))
        picture("press-wait-last-${if (swipe) "deck" else "row"}")
        press(rule.activity.window.decorView, KeyEvent.KEYCODE_Z, KeyEvent.META_CTRL_ON)
        moment()
        compose.onNodeWithText("The tide note").assertIsDisplayed()
        tap("note-done", "c-note")
        assertEquals(emptyList<String>(), answers())
        undoRunsOut()
        until { answers() == listOf("c-note done") }
    }

    @Test fun gotItOnTheLastCardLeavesUndoAloneInTheRow() = theLastCardLeavesUndoAlone(swipe = false)
    @Test fun gotItOnTheLastCardLeavesUndoAloneInTheDeck() = theLastCardLeavesUndoAlone(swipe = true)

    /**
     * The rule: Undo brings back the same card. A past card a task's Builds on row opened meanwhile goes without opening
     * that task's record again, as only its Hide does.
     */
    private fun undoOverAPastCardStaysOnTheCard(swipe: Boolean) {
        val session = home(listOf(chart, buoys), swipe)
        tap("card-action-hold", "c-chart")
        scope.launch { session.readPast("c-plan"); session.show("c-plan", back = "t-build") }
        until { computer.answer(JsonArray(listOf(chart, buoys))); compose.mainClock.advanceTimeByFrame(); showing("card-c-plan") }
        compose.onNodeWithTag("swipe-undo").performClick()
        moment()
        compose.onNodeWithText("Chart the northern entrance").assertIsDisplayed()
        assertTrue("The past card is let go", !showing("card-c-plan"))
        undoRunsOut()
        assertEquals(emptyList<String>(), answers())
    }

    @Test fun undoOverAPastCardStaysOnTheCardInTheRow() = undoOverAPastCardStaysOnTheCard(swipe = false)
    @Test fun undoOverAPastCardStaysOnTheCardInTheDeck() = undoOverAPastCardStaysOnTheCard(swipe = true)

    /** The rules: the next press on another card sends the waiting one first, and putting a card aside never waits. */
    @Test fun theNextPressSendsTheOneThatWaits() {
        home(listOf(chart, note, buoys), swipe = false)
        tap("card-action-publish", "c-chart")
        assertEquals(emptyList<String>(), answers())
        tap("note-done", "c-note")
        until { answers() == listOf("c-chart publish") }
        tap("card-aside", "c-buoys")
        until { answers() == listOf("c-chart publish", "c-note done", "c-buoys aside") }
    }

    /** The rule: the app leaving the front sends the waiting choice at once, as for a throw. */
    @Test fun leavingTheAppSendsTheWaitingChoiceAtOnce() {
        home(listOf(chart, buoys), swipe = false)
        tap("card-action-publish", "c-chart")
        assertEquals(emptyList<String>(), answers())
        (rule.activityRule as ActivityScenarioRule<*>).scenario.moveToState(Lifecycle.State.CREATED)
        until { answers() == listOf("c-chart publish") }
    }

    /** The rule: a card changed on the computer drops the choice, and the card returns with the reason. */
    @Test fun aCardThatChangesDropsItsChoiceAndComesBackSayingWhy() {
        val session = home(listOf(chart, buoys), swipe = false)
        tap("card-action-publish", "c-chart")
        val changed = JsonObject(chart.jsonObject + mapOf("offerId" to JsonPrimitive("offer-chart-2"), "body" to JsonPrimitive("<p>The north light moved.</p>")))
        restack(session, listOf(changed, buoys)) { it.cards.value.first().offerId == "offer-chart-2" }
        compose.onNodeWithTag("swipe-not-sent").assertTextEquals(PhoneMessages.`phoneCardsSwipeNotSentChanged`())
        compose.onNodeWithText("Chart the northern entrance").assertIsDisplayed()
        picture("press-wait-changed")
        undoRunsOut()
        assertEquals(emptyList<String>(), answers())
    }

    /** On a narrow phone a long choice's Undo leaves "2 new" no room, which was drawn cut to "2". It comes back once Undo goes. */
    @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    @Test fun theNewCountShowsWholeOrNotAtAllBesideUndo() {
        val more = JsonObject(buoys.jsonObject + listOf("id", "lifecycleId", "offerId", "currentUpdateId").associateWith { JsonPrimitive("more-$it") })
        home(listOf(chart, buoys, more, note), swipe = false)
        compose.onNodeWithTag("card-new", useUnmergedTree = true).assertIsDisplayed()
        tap("card-action-publish", "c-chart")
        compose.onNodeWithTag("swipe-undo").assertIsDisplayed()
        picture("press-wait-narrow")
        compose.onNodeWithTag("card-new", useUnmergedTree = true).assertIsNotDisplayed()
        assertTrue("The arrow marks the new cards meanwhile", showing("card-new-dot-next"))
        undoRunsOut()
        compose.onNodeWithTag("card-new", useUnmergedTree = true).assertIsDisplayed()
    }

    /**
     * The rule: turning to another computer sends the waiting choice before the phone lets go of the one it was made on,
     * which has 2 seconds to answer.
     */
    @Test fun turningToAnotherComputerSendsTheWaitingChoice() {
        val laptop = JoinedMac(listOf("10.0.0.4:47623"), "b".repeat(43), "phone-2", "Laptop")
        JoinedStore(context.noBackupFilesDir).write(PhoneKeptMacs(mac, listOf(laptop)))
        val other = StandInComputer()
        val home = PhoneHome(context, scope, "1.0.0", dialer = { kept -> PhoneDialer { if (kept.pin == mac.pin) computer else other } })
        compose.setContent {
            val screen by home.screen.collectAsState()
            PhoneLook(dark = false) { (screen as? PhoneHome.Screen.Joined)?.let { PhoneWorkspace(home, it.session, null) } }
        }
        val session = (home.screen.value as PhoneHome.Screen.Joined).session
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload")
        until { computer.answer(JsonArray(listOf(chart, buoys))); session.reach.value == PhoneReach.InReach }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        tap("card-action-publish", "c-chart")
        assertEquals(emptyList<String>(), answers())

        assertTrue(home.show(laptop.pin))
        until { answers() == listOf("c-chart publish") }
        assertEquals("The phone stays with the computer until it answers", null, computer.cancelled)
        until { computer.answer(JsonArray(listOf(buoys))); computer.cancelled != null }
    }
}
