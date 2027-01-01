package com.getinfinitary.app.journeys

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiObject2
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import java.net.Socket
import java.net.URI

/**
 * What the parts on Google's row in Settings share (`google` and `google-rows`): the row's own controls, the sheet's
 * pages, the browser's two ways back and Sign out.
 */
abstract class GoogleSettingsJourney : Journey() {
    protected val section = By.res("google-section")
    protected val account = By.res("google-account")
    protected val line = By.res("google-client-state")
    // A BySelector's setters change the selector they are called on, so each use builds its own.
    protected val next: BySelector get() = By.res("google-client-next")
    protected val setUp: BySelector get() = By.res("google-set-up").hasDescendant(By.text("Set up"))

    /** Signs the one Google account out from its row, as both parts end. */
    protected fun signOut() {
        press(By.res("google-sign-out"))
        press(By.res("google-sign-out-confirm"))
        // Removing Google forgets the person's own client too (docs/integrations.md), so the row offers Set up again.
        reveal(setUp, "Signed out, the row offers Set up", 20_000)
        val signedOut = googleState()
        assertTrue(signedOut.isNull("account"))
        assertFalse(signedOut.getBoolean("kept"))
    }

    /**
     * Finds `selector` in the sheet that holds it, scrolling the sheet's page by its accessibility action, as a screen
     * reader does: a small phone shows only part of the setup and the notice, and a swipe at the page's top would drag
     * the sheet itself down and close it. Both reads and presses use `withLatest` in case the page redraws the node.
     */
    protected fun reveal(selector: BySelector, why: String = "$selector", timeout: Long = WAIT_MS): UiObject2 {
        val deadline = SystemClock.uptimeMillis() + timeout
        var last = false
        while (true) {
            waitFor(selector, 1_000)?.let { return it }
            val page = PAGES.firstOrNull { pageNode(it) != null }
            if (page != null) {
                for (forward in listOf(true, false)) {
                    for (step in 0 until MOST_SCROLLS) {
                        // Read before each scroll, since a scroll from where `selector` already shows carries it back out.
                        device.findObject(selector)?.let { return it }
                        if (pageNode(page)?.let { CardNodes.scroll(it, forward) } != true) break
                    }
                }
            }
            if (last) fail("Never showed: $why\n${dump()}")
            // A pass takes longer than a short wait, and what shows mid-pass can sit where the pass already scrolled
            // by, so one whole pass more runs after the deadline before the wait gives up.
            last = SystemClock.uptimeMillis() > deadline
        }
    }

    protected fun <T> withControl(selector: BySelector, why: String, timeout: Long = WAIT_MS, use: (UiObject2) -> T): T =
        withLatest(why, timeout, find = { reveal(selector, why, timeout) }) { use(it.whenStill()) }

    protected fun press(selector: BySelector, timeout: Long = WAIT_MS) =
        withLatest("$selector", timeout, find = { reveal(selector, timeout = timeout) }) { it.tapWhenStill() }

    protected fun wordsOf(selector: BySelector, why: String, timeout: Long = WAIT_MS): String = withControl(selector, why, timeout) { it.text.orEmpty() }

    protected fun pageNode(tag: String): AccessibilityNodeInfo? {
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            node ?: return null
            if (node.viewIdResourceName == tag) return node
            for (index in 0 until node.childCount) find(node.getChild(index))?.let { return it }
            return null
        }
        return instrumentation.uiAutomation.windows.firstNotNullOfOrNull { find(it.root) }
    }

    protected fun googleState(): JSONObject = home("google-state", method = "GET")

    /** Waits until the computer opened its `count`th sign-in page for this phone. */
    protected fun awaitPage(count: Int) {
        if (!CardNodes.waitUntil(20_000) { googleState().getInt("pages") >= count }) fail("The computer never opened sign-in page $count\n${dump()}")
    }

    /**
     * Google's page opens in the phone's browser over the app; the person comes back to the app with Back, as the test
     * does once the browser shows. An emulator with no browser leaves the app in front, where Back is not pressed.
     */
    protected fun returnToApp() {
        device.wait(androidx.test.uiautomator.Until.gone(By.pkg(PACKAGE).depth(0)), BROWSER_MS)
        repeat(4) {
            if (waitFor(section, 2_000) != null) return
            back()
        }
        reveal(section, "The app comes back from the browser")
    }

    /**
     * The browser's request for the address Google sent it back to, on this phone's own loopback address where the app
     * listens: the status the browser hears.
     */
    protected fun browse(address: String): Int {
        val target = URI(address)
        val path = (target.rawPath.ifEmpty { "/" }) + (target.rawQuery?.let { "?$it" } ?: "")
        Socket("127.0.0.1", target.port).use { socket ->
            socket.soTimeout = 30_000
            val request = "GET $path HTTP/1.1\r\nHost: 127.0.0.1:${target.port}\r\nAccept: text/html\r\nConnection: close\r\n\r\n"
            socket.getOutputStream().apply { write(request.toByteArray(Charsets.US_ASCII)); flush() }
            val head = socket.getInputStream().readBytes().toString(Charsets.UTF_8).substringBefore("\r\n")
            return head.split(" ").getOrNull(1)?.toIntOrNull() ?: fail("The browser heard no answer: $head").let { 0 }
        }
    }

    /**
     * Google Cloud opens outside the app; the person does what it asks there (`there`) and comes back to the app. Home
     * puts the browser away whichever opened it, and the launcher's icon brings the app back.
     */
    protected fun leaveAndComeBack(there: () -> Unit) {
        device.wait(androidx.test.uiautomator.Until.gone(By.pkg(PACKAGE).depth(0)), BROWSER_MS)
        device.pressHome()
        waitForStop()
        there()
        bringBack()
        repeat(3) {
            if (waitFor(section, 2_000) != null) return
            back()
        }
        reveal(section, "The app comes back to Integrations")
    }

    protected fun openIntegrationsAgain() {
        closeSettings()
        openIntegrations()
        reveal(account, "The row names the account", 20_000)
    }

    protected fun closeSettings() {
        back()
        reveal(By.res("settings-integrations"), "Back from Integrations shows the list")
        back()
        if (!waitForGone(By.res("settings-sheet"))) fail("Settings never closed\n${dump()}")
    }

    protected fun openIntegrations() {
        press(By.res("settings-button"))
        reveal(By.res("settings-integrations"), "Integrations on Settings' list", 20_000)
        tapSettingsRow("settings-integrations")
    }

    protected fun lineSays(words: String) {
        var said: String? = null
        if (!CardNodes.waitUntil(20_000) { textOf(line).also { said = it } == words }) fail("The row's line never said \"$words\": \"$said\"\n${dump()}")
    }

    /** Sets a field's words; a hidden field draws dots, so only a shown one is read back. */
    protected fun typeInto(field: BySelector, words: String, hidden: Boolean = false) {
        withControl(field, "$field") { it.text = words }
        if (!hidden && !CardNodes.waitUntil(5_000) { textOf(field) == words }) fail("$field never took the words\n${dump()}")
        // The keyboard can cover the buttons under the field on a small screen; Back with no keyboard would close the sheet.
        val keyboard = { instrumentation.uiAutomation.windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD } }
        if (keyboard()) {
            back()
            CardNodes.waitUntil(5_000) { !keyboard() }
        }
    }

    protected fun textOf(selector: BySelector): String? = runCatching { waitFor(selector, 1_000)?.text }.getOrNull()

    private companion object {
        /** Long enough for the browser to take the front once it opens, so Back reaches it and not the app. */
        const val BROWSER_MS = 3_000L
        /** The pages a Google step can sit in, innermost first: the setup, the notice, then Settings itself. */
        val PAGES = listOf("google-setup", "google-notice", "settings-sheet")
        const val MOST_SCROLLS = 12
    }
}
