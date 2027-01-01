package com.getinfinitary.app.journeys

import android.app.LocaleManager
import android.graphics.Rect
import android.os.LocaleList
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiObject2
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-directions` part (scripts/android-test-plan.ts), what the iPhone's `testCardDirections` checks. The captain:
 * "unify them to just render the direction as a link", "click will open the knowledge panel and see the direction", and
 * their answer for the phones, that a tap "Shows the words beside the link, with Open in Knowledge".
 *
 * Data: the test home's real core (tests/helpers/phoneCardDirections.ts) keeps two directions, one with a line break and
 * one of 42 lines, and puts up a card naming both and an id nothing answers to. Completion: each kept id is a link and the
 * other stays text; a tap shows the direction's id, facts and whole words beside its link, and no Open in Knowledge while
 * the computer serves no Knowledge panel; the long one scrolls to its last line; Tab reaches the link, Enter shows its
 * words and Escape closes them; once Knowledge is served, Open in Knowledge puts its browser at the front of Home on that
 * direction; in Arabic the words still open by their link; and the card brought back as a past card links the id too.
 */
@RunWith(AndroidJUnit4::class)
class CardsDirectionsJourney : CardBodyJourney() {
    @Test fun aDirectionsIdOpensItsWords() {
        launchFresh()
        join()
        val fixture = home("direction-card")
        val title = fixture.getString("title")
        val short = fixture.getString("short")
        val shortWords = fixture.getString("shortWords")
        val long = fixture.getString("long")
        cardTitle(title)
        waitForShownBodyRevealed()
        picture("0-card-names-directions")

        // Section: the kept ids are links, and the one nothing answers to is words.
        requireLink(short)
        requireLink(long)
        assertTrue("An id the computer does not know stays text", link(fixture.getString("unknown")) == null)

        // Section: a tap shows the words beside the link, with no way to a Knowledge panel the computer does not serve.
        val place = showDirection(short, shortWords)
        val facts = requireVisible(By.res("card-direction-facts")).text
        assertTrue("The facts read \"$facts\"", facts.startsWith("Everywhere\u2003Instruction"))
        requireAbsent(By.res("card-direction-open"), "No Knowledge panel is served yet")
        requireBeside(place)
        picture("1-words-beside-the-link")
        closeWithEscape()

        // Section: from the keyboard, Tab reaches the link, Enter shows the words and Escape closes them.
        val focused = "focused: Direction ${long.removePrefix("d:")}"
        for (press in 0 until 12) {
            if (focused in bodyTexts()) break
            device.pressKeyCode(KeyEvent.KEYCODE_TAB)
            // A busy emulator read the page's line over a second late, and another Tab by then leaves the link.
            CardNodes.waitUntil(10_000) { focused in bodyTexts() }
        }
        assertTrue("Tab never reached $long\n${dump()}", focused in bodyTexts())
        picture("2-link-focused")
        device.pressKeyCode(KeyEvent.KEYCODE_ENTER)
        assertEquals(long, requireVisible(By.res("card-direction-id"), "Enter shows the words").text)

        // Section: the long direction's words are whole, and scroll inside the popover to their last line.
        assertEquals(fixture.getString("longWords"), requireVisible(By.res("card-direction-words")).text)
        val scroller = requireVisible(By.res("card-direction-scroll"))
        assertTrue("The long words fit, so nothing scrolls", scroller.isScrollable)
        picture("3-long-words")
        for (swipe in 0 until 30) { if (wordsEnd()) break; scroller.scroll(Direction.DOWN, 0.8f) }
        assertTrue("The words scroll to their last line", wordsEnd())
        picture("4-long-words-end")
        closeWithEscape()

        // Section: once the computer serves Knowledge, the words offer it, and it opens at the front of Home on the direction.
        home("direction-card-panel")
        try {
            night(true)
            waitForShownBodyRevealed()
            showDirection(short, shortWords)
            requireVisible(By.res("card-direction-open"), "Open in Knowledge", 30_000)
            picture("5-open-in-knowledge-dark")
        } finally {
            night(false)
        }
        waitForShownBodyRevealed()
        showDirection(short, shortWords)
        val open = requireVisible(By.res("card-direction-open"), "Open in Knowledge", 30_000)
        picture("5-open-in-knowledge")
        val wholeButton = open.visibleBounds.height()
        open.tapWhenStill()
        val browser = By.res("panel-card-knowledge-browser")
        requireVisible(browser, "the Knowledge browser on Home", 20_000)
        requireAbsent(By.res("card-direction-id"), "The words close as Knowledge opens")
        val told = CardNodes.waitUntil(60_000) { CardNodes.read(instrumentation).any { it.visible && shortWords.lineSequence().first() in it.label } }
        picture("6-knowledge-on-the-direction")
        assertTrue("Knowledge never showed $short\n${CardNodes.tree(instrumentation)}", told)
        requireVisible(By.res("panel-card-hide")).tapWhenStill()
        assertTrue("Hide puts Knowledge away\n${dump()}", waitForGone(browser))

        // Section: right to left, the words open by their link, not at its mirrored place.
        try {
            appLanguage("ar")
            waitForShownBodyRevealed()
            requireBeside(showDirection(short, shortWords) { By.descContains(it).clickable(true) })
            picture("7-arabic")
            closeWithEscape()
        } finally {
            appLanguage("")
        }

        // Section: a past card links its directions too.
        home("direction-card-past")
        requireVisible(By.res("card-kind").text("Past"), "the past card's mark", 10_000)
        waitForShownBodyRevealed()
        showDirection(short, shortWords)
        picture("8-past-card")

        // Section: words longer than the popover's room leave Open in Knowledge in reach under them.
        closeWithEscape()
        showDirection(long, fixture.getString("longWords"))
        assertTrue("The long words fit, so nothing scrolls", requireVisible(By.res("card-direction-scroll")).isScrollable)
        val button = requireVisible(By.res("card-direction-open"), "Open in Knowledge under long words").visibleBounds
        val popover = requireVisible(By.res("card-direction")).visibleBounds
        // Android reads only the part inside the popover's window, so a cut button shows in its height.
        assertEquals("Open in Knowledge is cut: $button in $popover", wholeButton, button.height())
        picture("9-long-words-open")
    }

    /** The app's own language, as its page in Android's Settings sets it, which draws the open window again; empty is the system's. */
    private fun appLanguage(tags: String) {
        instrumentation.runOnMainSync {
            instrumentation.targetContext.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(tags)
        }
        CardNodes.awaitSettled()
    }

    private fun requireBeside(place: Rect) {
        val popover = requireVisible(By.res("card-direction")).visibleBounds
        val near = (80 * instrumentation.targetContext.resources.displayMetrics.density).toInt()
        assertTrue(
            "The words are not beside their link: $place, $popover",
            (popover.top - place.bottom in 0..near || place.top - popover.bottom in 0..near) && place.centerX() in popover.left..popover.right,
        )
    }

    /** The shown body's link for a direction, by the name a screen reader reads. */
    private fun link(id: String): UiObject2? = runCatching {
        shownBody()?.let { it.findObject(By.text("Direction $id")) ?: it.findObject(By.desc("Direction $id")) }
    }.getOrNull()

    private fun requireLink(id: String): UiObject2 {
        CardNodes.waitUntil(20_000) { link(id) != null }
        return link(id) ?: run { fail("$id is no link\n${dump()}"); error("unreachable") }
    }

    /** Presses the link of `id`, checks its words and answers where the link stood; `named` finds it in another language. */
    private fun showDirection(id: String, words: String, named: ((String) -> BySelector)? = null): Rect {
        if (named != null) CardNodes.waitUntil(20_000) { shownBody()?.findObject(named(id)) != null }
        val link = named?.let { shownBody()?.findObject(it(id)) } ?: requireLink(id)
        val place = link.visibleBounds
        link.tapWhenStill()
        assertEquals(id, requireVisible(By.res("card-direction-id"), "the words of $id").text)
        assertEquals(words, requireVisible(By.res("card-direction-words")).text)
        return place
    }

    /** Whether the popover's words stand at their end: Compose offers no scroll forward there. */
    private fun wordsEnd(): Boolean {
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? = node?.let {
            if (it.viewIdResourceName == "card-direction-scroll") it else (0 until it.childCount).firstNotNullOfOrNull { child -> find(it.getChild(child)) }
        }
        CardNodes.awaitSettled()
        val words = instrumentation.uiAutomation.windows.firstNotNullOfOrNull { find(it.root) } ?: return false
        return words.refresh() && words.actionList.none { it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD }
    }

    private fun closeWithEscape() {
        device.pressKeyCode(KeyEvent.KEYCODE_ESCAPE)
        assertTrue("Escape closes the words\n${dump()}", waitForGone(By.res("card-direction-id")))
    }
}
