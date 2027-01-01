package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import com.getinfinitary.kit.PhoneSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `google` part (scripts/android-test-plan.ts), what the iPhone's `testGoogleSignInAndOut` checks: INF-3454's phone
 * part, the captain's choices where=settings ("A Google row in the phone's Settings, showing who is signed in, with Sign
 * in and Sign out") and how=catch ("Catch it in the app, with pasting the address as the fallback, like the computers"),
 * and INF-6342's setup-on-phone ("Bring the client file setup to the phone itself").
 *
 * Data: the test home signs in to a stand-in Google (tests/helpers/phoneGoogle.ts), whose page the test approves as the
 * person's browser would. Unlike the iPhone's simulator, the emulator has its own loopback address, so the phone catches
 * the return there: the test plays the browser and asks the phone's listener for the address Google sent it back to,
 * once with the app away longer than the connection is usually kept and after the window was made again. The
 * second sign-in loses the computer as the browser comes back, so the phone asks for the address and the pasted way runs
 * end to end too.
 *
 * Completion: the home keeps the person's own client and the sign-in, the row names its account, and Sign out removes it
 * there; what the signed-in row then says and does is `GoogleRowsJourney`'s. Then, as the iPhone's talk-drafts part
 * checks, an older computer the phone only reads offers its own update under the message box, Update asks first, and the
 * home takes Update and Update later.
 */
@RunWith(AndroidJUnit4::class)
class GoogleJourney : GoogleSettingsJourney() {
    @Test fun signsInAndOut() {
        launchFresh()
        join()
        press(By.res("settings-button"))
        reveal(By.res("settings-integrations").hasDescendant(By.text("Google: Not signed in")), "Integrations names Google", 20_000)
        tapSettingsRow("settings-integrations")
        reveal(setUp, "With no client kept, Sign in is Set up", 20_000)
        picture("google-signed-out")

        // The setup comes first: a file that is not Google's is refused, and the computer keeps nothing.
        press(By.res("google-set-up"))
        reveal(By.res("google-setup-file"), "The setup shows its file field")
        reveal(By.text("Set up your own Google connection"), "The setup names itself")
        reveal(By.res("google-setup-page"), "The setup opens Google's page")
        assertFalse("Nothing to keep yet", withControl(By.res("google-setup-keep"), "Keep") { it.isEnabled })
        picture("google-setup")
        typeInto(By.res("google-setup-file"), "client_id=1", hidden = true)
        press(By.res("google-setup-keep").enabled(true))
        val problem = wordsOf(By.res("google-setup-problem"), "The computer refuses a file that is not Google's", 20_000)
        assertTrue(problem, problem.startsWith("That isn't a Google client file."))
        val unkept = googleState()
        assertFalse(unkept.getBoolean("kept"))
        picture("google-setup-refused")

        // The client file Google gives is kept on the computer, and the sign-in goes on to Google's notice.
        val own = unkept.getJSONObject("own")
        typeInto(By.res("google-setup-file"), own.getString("file"), hidden = true)
        press(By.res("google-setup-keep").enabled(true))
        reveal(By.res("google-accept"), "Google's notice follows the kept file")
        reveal(By.text("Before you connect Google"), "The notice names itself")
        val unasked = googleState()
        assertEquals("Nothing is asked of the computer before Accept", 0, unasked.getInt("pages"))
        assertTrue(unasked.getBoolean("kept"))
        picture("google-notice")

        // Issue 2439: before the account connects, the notice takes another client file in place of the kept one.
        press(By.res("google-replace-client"))
        typeInto(By.res("google-setup-file"), own.getString("file"), hidden = true)
        press(By.res("google-setup-keep").enabled(true))
        reveal(By.res("google-accept"), "Google's notice follows the file kept in place of the first")
        // And it removes the file: the computer keeps none, and the setup opens for another.
        press(By.res("google-remove-client"))
        reveal(By.res("google-setup-file"), "The setup opens once the file is removed", 20_000)
        assertFalse(googleState().getBoolean("kept"))
        typeInto(By.res("google-setup-file"), own.getString("file"), hidden = true)
        press(By.res("google-setup-keep").enabled(true))
        reveal(By.res("google-accept"), "Google's notice follows the file kept again")
        // INF-7009, the captain's answer 2a ("Keep Gmail and Calendar; Drive waits for a new sign-in"): this first sign-in
        // leaves Drive unticked on Google's page.
        home("google-without-drive")
        press(By.res("google-accept"))

        // The computer's sign-in opened its page for this phone, which shows it in the phone's browser and listens.
        awaitPage(1)
        val asked = googleState()
        assertEquals("Google's page names the person's own client", own.getString("id"), asked.getString("client"))
        returnToApp()
        reveal(By.res("google-waiting"), "The row waits for the browser")
        assertFalse("A caught return asks for no address", exists(By.res("google-paste")))
        picture("google-waiting")
        val approved = home("google-approve")

        // The browser comes back from another sign-in: the computer refuses it, and the sign-in still waits.
        val refusedReturn = browse(approved.getString("other"))
        assertNotEquals("The waiting sign-in refuses another sign-in's return", 200, refusedReturn)
        reveal(By.res("google-waiting"), "The sign-in still waits for its own return")

        // Turning the phone makes the window again; the waiting sign-in and the Integrations page are still there.
        device.setOrientationLeft()
        reveal(By.res("google-waiting"), "The sign-in still waits after the window is made again", 20_000)
        device.setOrientationNatural()
        reveal(By.res("google-waiting"), "The sign-in still waits once the phone is upright again", 20_000)

        // The browser's own return reaches the computer through the phone, though the app has been away longer than the
        // connection is usually kept; back in the app, the row names who it is.
        leaveAndComeBack {
            CardNodes.staysTrue(PhoneSession.AWAY_KEEP_MS + 5_000, "The app came back before the browser returned") {
                resumedActivity() == null
            }
            assertEquals("The browser hears the sign-in's own page", 200, browse(approved.getString("address")))
        }
        val signedIn = wordsOf(account, "The row names the account", 30_000)
        val kept = googleState()
        val who = kept.getString("account")
        assertTrue(signedIn, signedIn.contains(who))
        assertTrue(kept.getBoolean("withoutDrive"))
        // The row keeps the sign-in and says quietly that Drive, Docs and Sheets were left out, with Sign in again.
        lineSays("Drive, Docs and Sheets not added")
        val detail = wordsOf(By.res("google-client-detail"), "The row says what the sign-in left out")
        assertTrue(detail, detail.startsWith("Your Google sign-in on Test Mac mini leaves out Drive, Docs and Sheets."))
        reveal(next.hasDescendant(By.text("Sign in again")), "The row offers Sign in again")
        picture("google-signed-in-without-drive")

        // Sign in again with every box ticked. The computer goes away as the browser comes back, so the return cannot
        // reach it: the browser is told so, and the phone asks for the address instead, as the computers do.
        home("google-every-box")
        press(next)
        press(By.res("google-accept"))
        awaitPage(2)
        returnToApp()
        reveal(By.res("google-waiting"), "The row waits for the browser")
        val again = home("google-approve")
        home("offline")
        assertEquals("A return that cannot reach the computer says so to the browser", 502, browse(again.getString("address")))
        reveal(By.res("google-paste"), "The phone asks for the address instead", 20_000)
        // Home's reach line sits under the sheet, so the journey closes Settings to see the phone back in reach; the
        // waiting sign-in outlives the sheet.
        home("online")
        closeSettings()
        reach()
        if (!waitForGone(By.res("reach-line"), 30_000)) fail("The phone never came back in reach\n${dump()}")
        openIntegrations()
        reveal(By.res("google-paste"), "The sign-in still asks for the address after Settings closed")
        typeInto(By.res("google-paste"), again.getString("other"))
        press(By.res("google-paste-send").enabled(true))
        reveal(By.res("google-paste-refused"), "Another sign-in's address is refused", 20_000)
        assertTrue("The sign-in still waits for its own return", exists(By.res("google-paste")))
        picture("google-paste-refused")
        typeInto(By.res("google-paste"), again.getString("address"))
        press(By.res("google-paste-send").enabled(true))
        // The stand-in's client in Testing brings back the date it stops, a line that outranks the Drive line.
        if (!CardNodes.waitUntil(30_000) { textOf(line)?.startsWith("Stops ") == true }) fail("The row never named the day Google stops\n${dump()}")
        assertTrue(wordsOf(account, "The row still names the account").contains(who))
        assertFalse(googleState().getBoolean("withoutDrive"))
        picture("google-signed-in")

        signOut()

        closeSettings()
        checkUpdateFromAfar()
    }

    /**
     * INF-4012's direction 1 (docs/android.md, "Updating the computer"), which the iPhone checks inside talk-drafts:
     * reading only, the phone still brings the older computer up to date. The test home stands in for an updater with a
     * newer version out, and Update checks it, then asks first, counting the running work. A phone that only reads re-reads the update
     * every few seconds, so the line follows each change to the home in place.
     */
    private fun checkUpdateFromAfar() {
        home(
            "home-update",
            body = """{"version":"0.7.2-alpha.585","channel":"alpha","offered":"0.7.2-alpha.590","step":"offered","waitingFor":[],"stops":{"tasks":["Check the phone connection"],"jobs":0},"problem":null}""",
        )
        switchHome("older-home")
        updateLineSays("Version 0.7.2-alpha.590 is available.")
        val update = { By.res("home-update").hasDescendant(By.text("Update Test Mac mini")) }
        requireVisible(update(), "Update names the computer", 20_000)
        picture("home-update-offered")
        tap(update())
        requireVisible(By.res("home-update-confirm"), "Update asks first")
        assertTrue("The question names the computer and the version", exists(By.text("Update Test Mac mini to 0.7.2-alpha.590?")))
        assertTrue(
            "The question counts the running work that finishes first, its names closed under What stops",
            exists(By.textContains("1 running task finishes what it is running")) && exists(By.res("home-update-stops-toggle")) &&
                !exists(By.res("home-update-stops-list")) && !exists(By.textContains("Check the phone connection")),
        )
        picture("home-update-confirm")
        tap(By.res("home-update-confirm"))
        if (!CardNodes.waitUntil(20_000) { textOf(By.res("home-update-line"))?.startsWith("Saving work on Test Mac mini.") == true }) {
            fail("After Update the line never said the computer saves its work\n${dump()}")
        }
        requireVisible(By.res("home-update-later"), "While it saves, Update later is offered")
        picture("home-update-saving")
        tap(By.res("home-update-later"))
        requireVisible(update(), "Update later keeps the version, and Update is offered again", 20_000)
        val asks = home("home-update-state", method = "GET").getJSONArray("asks")
        val sent = (0 until asks.length()).map { asks.getString(it) }.filter { it != "inf:home-update:status" }
        assertEquals(
            "Update checked the older home's release source first (INF-14651's plan, part 2), then the home took Update, then Update later",
            listOf("inf:home-update:check", "inf:home-update:install", "inf:home-update:later"),
            sent,
        )
        home("home-update", body = "")
        // Back on the computer's own updater, nothing is offered from afar; the phone reads it on its next poll.
        updateLineSays("This copy is updated at the computer itself, not from afar.")
        if (!waitForGone(By.res("home-update"))) fail("With nothing offered from afar, Update never left\n${dump()}")
    }

    /**
     * Turns the test home into another computer and waits until this phone has reached it: the home counts the phone in
     * reach once more, and the phone's reach line leaves. The reach line keeps saying In reach through its grace while
     * the phone redials, so it cannot tell the new home from the old one.
     */
    private fun switchHome(command: String) {
        val before = readings().getInt("connections")
        home(command)
        if (!CardNodes.waitUntil(OUT_OF_REACH_MS + REACH_MS) { readings().getInt("connections") > before }) {
            fail("After $command, the phone never reached the test home again\n${dump()}")
        }
        reach()
        if (!waitForGone(By.res("reach-line"), REACH_MS)) fail("The computer never came back in reach\n${dump()}")
    }

    private fun updateLineSays(words: String) {
        var said: String? = null
        if (!CardNodes.waitUntil(20_000) { textOf(By.res("home-update-line")).also { said = it } == words }) {
            fail("The line under the message box never said \"$words\": \"$said\"\n${dump()}")
        }
    }
}
