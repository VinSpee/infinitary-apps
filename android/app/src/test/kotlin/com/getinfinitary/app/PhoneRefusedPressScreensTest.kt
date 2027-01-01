package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSwipeDecideMotion
import com.getinfinitary.kit.PhoneSwipeToDecide
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import com.getinfinitary.kit.whole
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
 * Outside issue #2901: a choice pressed on a question that is gone is refused, and its words and photo go back where the
 * person can see them, with the words saying why: the message box once the question is gone, its card's field while it
 * stands. The computer sends its newest cards before the refusal (docs/android/refusals-inside-an-answer.md).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class PhoneRefusedPressScreensTest : PhoneScreenFixture() {
    private val chart = StandInComputer.home.list.single { it["id"].text == "c-chart" }
    private val others = StandInComputer.home.list.filter { it["id"].text != "c-chart" }
    private val said = "Print it on the heavy paper."
    private val why = "This card closed before your answer arrived, so the answer was not used."
    private val reply = hasTestTag("card-reply") and hasAnyAncestor(hasTestTag("card-c-chart"))

    private fun fill(computer: StandInComputer, appearance: PhoneAppearance? = null): PhoneSession {
        val session = inReach(computer, appearance = appearance, changes = listOf(PhoneContract.choiceAttachments))
        copyAScreenshot()
        compose.onNode(reply).performScrollTo().performTextInput(said)
        compose.onNode(reply).performSemanticsAction(SemanticsActions.PasteText)
        until { showing("reply-photo-chip") }
        return session
    }

    /** Presses Publish with the words and the photo in the field, then answers with `cards` and the refusal. */
    private fun refused(cards: List<JsonElement>): PhoneSession {
        val computer = StandInComputer()
        val session = fill(computer)
        val before = computer.invokes.size
        compose.onNodeWithTag("card-action-publish").performScrollTo().performClick()
        undoRunsOut()
        until { asked(computer, PhoneCardRequest.`act`, before).isNotEmpty() }
        val act = asked(computer, PhoneCardRequest.`act`, before).single()
        assertEquals("The photo went with the choice", 1, act["args"].list[3]["images"].list.size)
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:cards", "payload" to JsonArray(cards))
        computer.frame("t" to "result", "id" to act["id"].whole, "ok" to true, "value" to mapOf("refusal" to why))
        until { showing("change-notice") }
        compose.onNode(hasText(why) and hasAnyAncestor(hasTestTag("change-notice"))).assertExists()
        assertEquals(cards.map { it["id"].text }, session.cards.value.map { it.id })
        return session
    }

    /** Presses Publish and hears `cards` while the press waits for Undo, then lets the wait run out: nothing goes. */
    private fun dropped(cards: List<JsonElement>, says: String) {
        val computer = StandInComputer()
        val session = fill(computer)
        val before = computer.invokes.size
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("card-action-publish").performScrollTo().performClick()
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithTag("swipe-undo").assertExists()
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:cards", "payload" to JsonArray(cards))
        until { session.cards.value.map { it.id to it.lifecycleId } == cards.map { it["id"].text to it["lifecycleId"].text } }
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithTag("swipe-not-sent").assertTextEquals(says)
        compose.mainClock.autoAdvance = true
        undoRunsOut()
        assertTrue("The dropped choice never went", asked(computer, PhoneCardRequest.`act`, before).isEmpty())
    }

    private fun asked(computer: StandInComputer, request: PhoneCardRequest, from: Int) =
        computer.invokes.drop(from).filter { it["channel"].text == request.raw }

    private fun wordsIn(tag: String): String = compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty()

    private val anew = JsonObject(chart.jsonObject + mapOf(
        "title" to JsonPrimitive("Which harbour gets the chart?"), "lifecycleId" to JsonPrimitive("life-chart-2"), "offerId" to JsonPrimitive("offer-chart-2"),
    ))

    private fun theNewQuestionsFieldIsEmpty() {
        compose.onNode(reply).performScrollTo()
        assertEquals("", compose.onNode(reply).fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text.orEmpty())
        assertTrue("The old question's photo stays out of the new one's field", !showing("reply-photo-chip"))
    }

    private fun theMessageBoxHoldsIt() {
        until { wordsIn("message-input") == said }
        until { showing("photo-chip") }
        compose.onNodeWithTag("message-input").assertIsNotFocused()
    }

    @Test fun aChoiceOnACardThatIsGoneWaitsInTheMessageBox() {
        refused(others)
        theMessageBoxHoldsIt()
        picture("home-refused-gone")
    }

    @Test fun aChoiceOnACardThatAsksSomethingNewNeverFillsItsField() {
        refused(listOf(anew) + others)
        theMessageBoxHoldsIt()
        theNewQuestionsFieldIsEmpty()
        picture("home-refused-asked-anew")
    }

    @Test fun aChoiceRefusedWhileItsQuestionStandsGoesBackToItsField() {
        refused(listOf(chart) + others)
        until { showing("reply-photo-chip") }
        assertEquals(said, compose.onNode(reply).fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text)
        assertEquals("", wordsIn("message-input"))
        assertTrue(!showing("photo-chip"))
    }

    /** A tapped choice waits 4 seconds for Undo too (#2904, #2781), and what it carries must not leave with its question. */
    @Test fun aTappedChoiceWhoseCardLeavesWhileItWaitsGoesToTheMessageBoxUnsent() {
        dropped(others, says = PhoneMessages.`phoneCardsSwipeNotSentClosed`())
        theMessageBoxHoldsIt()
    }

    @Test fun aTappedChoiceWhoseCardAsksAnewWhileItWaitsNeverFillsItsField() {
        dropped(listOf(anew) + others, says = PhoneMessages.`phoneCardsSwipeNotSentClosed`())
        theMessageBoxHoldsIt()
        theNewQuestionsFieldIsEmpty()
    }

    /** A thrown choice waits 4 seconds for Undo, and its question can leave before it is sent (docs/android.md, "Swipe to decide"). */
    @Test fun aHeldChoiceWhoseCardLeavesWaitsInTheMessageBoxUnsent() {
        val saved = PreferencesSaved(context)
        PhoneSwipeToDecide.save(true, saved)
        val computer = StandInComputer()
        val session = fill(computer, PhoneAppearance(saved))
        val before = computer.invokes.size
        compose.onNodeWithTag("card-c-chart").performTouchInput { down(center); repeat(12) { moveBy(Offset(60f, 0f)) } }
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("card-c-chart").performTouchInput { up() }
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithTag("swipe-undo").assertExists()
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:cards", "payload" to JsonArray(others))
        until { session.cards.value.none { it.id == "c-chart" } }
        compose.mainClock.advanceTimeBy(PhoneSwipeDecideMotion.UNDO_HOLD_MS + 200)
        compose.mainClock.autoAdvance = true
        theMessageBoxHoldsIt()
        assertTrue("The held choice never went", asked(computer, PhoneCardRequest.`act`, before).isEmpty())
    }
}
