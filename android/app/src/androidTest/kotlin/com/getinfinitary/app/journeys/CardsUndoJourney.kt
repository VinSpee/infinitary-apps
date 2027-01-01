package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import com.getinfinitary.kit.PhoneSwipeDecideMotion
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-undo` part (scripts/android-test-plan.ts), what the iPhone's `testCardPressWaits` checks, for the reports in #2904
 * and #2781 of a card's button pressed by mistake: with Swipe to decide off, a tapped choice and a tapped Got it wait 4 seconds
 * with Undo in the count's place before the computer hears them; Undo brings the card back with its pick and its words, and
 * nothing goes; the next press sends the waiting one first; leaving the app sends it; a card changed on the computer meanwhile
 * comes back saying why; a reply on another card leaves it waiting; the minus goes at once; after the last card Undo stands
 * there alone; Discard, which asked first, and a Secrets card's choice go at once; and a card answered on the computer meanwhile
 * leaves the words typed on it in the message box, unsent (#2901). The `cards-swipe` part taps a choice
 * with the switch on, and the `cards-carried` part brings back a card with a note and a photo.
 *
 * Data: the disposable test home's cards (tests/helpers/phoneSwipeFixture.ts), its real Secrets controller's card, and the
 * actions it received.
 */
@RunWith(AndroidJUnit4::class)
class CardsUndoJourney : CardBodyJourney() {
    @Test fun aPressedChoiceWaitsForUndo() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val fixture = home("tap-wait-fixture")
        val berth = fixture.getString("berth")
        val flag = fixture.getString("flag")
        val horn = fixture.getString("horn")
        val slip = fixture.getString("slip")
        val aside = fixture.getString("aside")
        val note = fixture.getString("note")

        // 1. Undo: a tapped choice takes its card away at once and waits; Undo brings it back with its pick and its words.
        showCard(berth)
        waitForShownBodyRevealed()
        CardNodes.reveal(device) { CardNodes.read(instrumentation).firstOrNull { it.label == "Berth C" }?.bounds }
        requireVisible(By.text("Berth C"), "the question's second option").tapWhenStill()
        picked()
        val words = "Near the fuel dock"
        write(words)
        picture("tap-undo-before")
        press("card-action-book-berth")
        assertTrue("Undo names the choice\n${dump()}", requireVisible(UNDO, "Undo after a tapped choice").contentDescription.endsWith("Book it"))
        requireVisible(By.res("card-title").text(flag), "the next card, up at once", 1_000)
        picture("tap-undo-waiting")
        tap(UNDO)
        inFront(berth, "card-action-book-berth", "the card Undo brought back")
        assertTrue("Undo leaves once pressed\n${dump()}", waitForGone(UNDO))
        CardNodes.staysTrue(HOLD_PAST_MS, "The choice Undo took back reached the computer") {
            val state = tapState()
            "tap-berth" in state.open && state.sent["tap-berth"] == null
        }
        waitForShownBodyRevealed()
        picked()
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
        assertEquals("Undo keeps the words typed on the card\n${dump()}", words, requireVisible(By.res("card-reply"), "the card's field").text)
        picture("tap-undo-back")

        // 2. The next press sends the waiting one first, and waits itself. Every card is read before, so the flag comes up
        // with its buttons drawn: a card's first drawing can outlast the wait, which then sends the choice with no press.
        read("tap-flag", flag, "card-action-raise")
        read("tap-horn", horn, "card-action-sound")
        read("tap-slip", slip, "card-action-open-slip")
        read("tap-aside", aside, "card-action-order")
        read("tap-note", note, "note-done")
        read("tap-berth", berth, "card-action-book-berth")
        val booked = press("card-action-book-berth")
        requireVisible(By.res("card-title").text(flag), "the card after the berth")
        press("card-action-raise")
        waitForSent("tap-berth", "book-berth")
        assertTrue("The wait's end sent the first choice, not the next press", tapState().sentAt.getValue("tap-berth") - booked < 4_000)
        assertTrue("Undo names the newer choice\n${dump()}", requireVisible(UNDO, "Undo after the next press").contentDescription.endsWith("Raise it"))

        // 3. Leaving the app sends the waiting choice. Nothing stands between this press and leaving, so the 4 seconds are
        // never spent on another check.
        showCard(horn)
        waitForShownBodyRevealed()
        val sounded = press("card-action-sound")
        device.pressHome()
        waitForStop()
        waitForSent("tap-horn", "sound")
        assertTrue("The wait's end sent the choice, not leaving the app", tapState().sentAt.getValue("tap-horn") - sounded < 4_000)
        bringBack()
        reach()
        requireAbsent(UNDO, "A choice that went offers no Undo")

        // 4. A card changed on the computer while its choice waits comes back, says why and sends nothing.
        showCard(slip)
        waitForShownBodyRevealed()
        press("card-action-open-slip")
        requireVisible(UNDO, "Undo after the slipway's choice")
        home("tap-wait-change")
        assertEquals("Not sent: the card changed", requireVisible(By.res("swipe-not-sent"), "the line saying the changed card was not sent").text)
        inFront(slip, "card-action-open-slip", "the changed card, back")
        requireAbsent(UNDO, "A dropped choice takes its Undo away")
        picture("tap-undo-changed")
        CardNodes.staysTrue(HOLD_PAST_MS, "The choice of the changed card reached the computer") {
            val state = tapState()
            "tap-slip" in state.open && state.sent["tap-slip"] == null
        }

        // 5. A reply sent on another card leaves the choice waiting: the computer has the reply before it has the choice.
        showCard(note)
        showCard(aside)
        waitForShownBodyRevealed()
        write("Two of each")
        showCard(slip)
        waitForShownBodyRevealed()
        press("card-action-not-now")
        requireVisible(By.res("card-title").text(aside), "the card with a reply ready")
        press("card-send")
        waitForSent("tap-slip", "not-now")
        waitForState("the reply on the computer") { "tap-aside" in it.repliedAt }
        val state = tapState()
        assertTrue("A reply on another card sent the waiting choice", state.repliedAt.getValue("tap-aside") < state.sentAt.getValue("tap-slip"))
        assertTrue("Undo leaves once the choice goes\n${dump()}", waitForGone(UNDO))
        tap(By.res("thread-return"))

        // 6. The minus goes at once, with no Undo.
        showCard(aside)
        waitForShownBodyRevealed()
        press("card-aside")
        assertTrue("The minus takes the card away\n${dump()}", waitForGone(By.res("card-title").text(aside)))
        requireAbsent(UNDO, "Put aside answers nothing, so it has no Undo")
        waitForState("the card put aside on the computer") { "tap-aside" in it.aside }

        // 7. After the last card, a waiting Got it leaves Undo alone in the count's place, and Undo brings the note back.
        requireVisible(By.res("card-title").text(note), "the last card")
        waitForShownBodyRevealed()
        press("note-done")
        assertTrue("Got it takes the note away at once\n${dump()}", waitForGone(By.res("card-title").text(note)))
        requireVisible(UNDO, "Undo alone after the last card")
        requireAbsent(By.res("card-pager-count"), "With no card left there is no count")
        picture("tap-undo-alone")
        tap(UNDO)
        inFront(note, "note-done", "the last card, brought back")
        CardNodes.staysTrue(HOLD_PAST_MS, "The Got it Undo took back reached the computer") { "tap-note" in tapState().open }
        waitForShownBodyRevealed()
        press("note-done")
        waitForState("Got it closing the note once it goes") { "tap-note" !in it.open && "tap-note" !in it.aside }
        assertTrue("Undo leaves once the choice goes\n${dump()}", waitForGone(UNDO))

        // 8. A choice that asks first goes at once when its question is answered.
        showCard(home("swipe-discard-fixture").getString("title"))
        waitForShownBodyRevealed()
        press("card-action-discard")
        tap(By.res("card-discard-confirm"))
        CardNodes.staysTrue(2_000, "Undo stood for Discard, which asked first") { !device.hasObject(UNDO) }
        waitForSent("buoy-merge", "discard")

        // 9. So does a choice on a Secrets card.
        home("secrets-ready")
        val asked = home("secrets-ask-keep")
        showCard(asked.getString("title"))
        waitForShownBodyRevealed()
        press("card-action-${asked.getString("dontSave")}")
        CardNodes.staysTrue(2_000, "Undo stood for a Secrets card's choice") { !device.hasObject(UNDO) }
        eventually("The Secrets choice never reached the computer") { home("secrets-kept", method = "GET").getInt("asks") == 0 }

        // 10. A card answered on the computer while its choice waits leaves the words typed on it in the message box.
        showCard(home("tap-wait-closed-fixture").getString("title"))
        waitForShownBodyRevealed()
        write(words)
        press("card-action-not-now")
        requireVisible(UNDO, "Undo after the lamp's Not now")
        home("tap-wait-close")
        assertEquals("Not sent: the card closed", requireVisible(By.res("swipe-not-sent"), "the line saying the closed card's choice was not sent").text)
        requireAbsent(UNDO, "A dropped choice takes its Undo away")
        assertEquals("The words typed on the closed card wait in the message box\n${dump()}", words, requireVisible(By.res("message-input"), "the message box").text)
        picture("tap-undo-closed")
        CardNodes.staysTrue(HOLD_PAST_MS, "The phone's choice replaced the computer's answer") { tapState().sent["tap-lamp"] == "light" }
        assertEquals("The words left the message box once the wait was over\n${dump()}", words, requireVisible(By.res("message-input"), "the message box").text)
    }

    /** Types `words` in the shown card's field and puts the keyboard away. */
    private fun write(words: String) {
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
        tap(By.res("card-reply"))
        assertTrue("No keyboard came for the card's field\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
        device.executeShellCommand("input text ${words.replace(" ", "%s")}")
        tap(By.res("hide-keyboard"))
        assertTrue("The keyboard stayed up\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) == null })
    }

    /** A card comes back scrolled where it was left, so on a short screen its title or its button is out of sight. */
    private fun inFront(title: String, button: String, what: String) = eventually("Never came to the front: $what") {
        device.hasObject(By.res("card-title").text(title)) || device.hasObject(By.res(button))
    }

    /** Picked by name in the count's menu, which passes no other card. */
    private fun read(card: String, title: String, button: String) {
        tap(By.res("card-pager-count"))
        tap(By.res("card-pager-pick-card-fm-$card"))
        inFront(title, button, title)
        waitForShownBodyRevealed()
    }

    /** Taps the shown card's `tag`, and answers the computer's time just before the tap. */
    private fun press(tag: String): Long {
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, tag) }
        val now = tapState().now
        tap(By.res(tag).enabled(true))
        return now
    }

    /** The body's radio reports no checked state to UiAutomator, so the card's own count of answers shows the pick. */
    private fun picked() = eventually("The card never counted its pick") { device.hasObject(By.res("card-answers").hasDescendant(By.textStartsWith("1 of 1 picked"))) }

    private class TapState(val open: List<String>, val aside: List<String>, val sent: Map<String, String>, val sentAt: Map<String, Long>, val repliedAt: Map<String, Long>, val now: Long)

    private fun tapState(): TapState {
        val raw = home("swipe-decide-state", method = "GET")
        fun list(array: JSONArray?) = array?.let { List(it.length()) { at -> it.getString(at) } }.orEmpty()
        val past = raw.getJSONObject("pastActions")
        val sent = past.keys().asSequence().filter { !past.getJSONObject(it).isNull("actionId") }.associateWith { past.getJSONObject(it).getString("actionId") }
        val replied = raw.getJSONObject("repliedAt")
        return TapState(list(raw.optJSONArray("openIds")), list(raw.optJSONArray("minimizedIds")), sent,
            sent.keys.associateWith { past.getJSONObject(it).getLong("at") }, replied.keys().asSequence().associateWith(replied::getLong), raw.getLong("now"))
    }

    private fun waitForState(what: String, test: (TapState) -> Boolean) {
        if (!CardNodes.waitUntil(WAIT_MS) { test(tapState()) }) fail("Never happened: $what\n${dump()}")
    }

    private fun waitForSent(card: String, action: String) = waitForState("the computer recording $action on $card") { it.sent[card] == action }

    private companion object {
        val UNDO: BySelector = By.res("swipe-undo")
        const val HOLD_PAST_MS = PhoneSwipeDecideMotion.UNDO_HOLD_MS + 500L
    }
}
