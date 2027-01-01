package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `google-rows` part (scripts/android-test-plan.ts), what the iPhone's `testGoogleRowsOnceSignedIn` checks: what a
 * signed-in Google row says and does.
 *
 * Data: the test home signs in to its stand-in Google itself (`google-sign-in`, tests/helpers/phoneGoogle.ts), as the
 * person's own client with every box ticked, so the phone opens Settings on a signed-in row.
 *
 * Completion: Google Cloud's steps check again on the return, a second account is its own row, and each account's Sign
 * out removes it on the home.
 */
@RunWith(AndroidJUnit4::class)
class GoogleRowsJourney : GoogleSettingsJourney() {
    @Test fun saysWhatGoogleNeedsAndKeepsTwoAccounts() {
        launchFresh()
        join()
        val who = home("google-sign-in").getString("account")
        openIntegrations()
        if (!CardNodes.waitUntil(20_000) { textOf(line)?.startsWith("Stops ") == true }) fail("The row never named the day Google stops\n${dump()}")
        assertTrue(wordsOf(account, "The row names the account").contains(who))

        // INF-7012's piece 1: a row line with a link appears when Google refuses an unmarked client; the row keeps its
        // sign-in. The phone reads its computer's rows as Settings opens, so Settings opens again after each answer.
        assertEquals("agent", home("google-agent-refused").getString("refused"))
        openIntegrationsAgain()
        lineSays("Mark your client for agents")
        val marking = wordsOf(By.res("google-client-detail"), "The row says what Google refuses")
        assertTrue(marking, marking.startsWith("Google's Gmail, Calendar and Drive servers only take a client marked"))
        reveal(next.hasDescendant(By.text("Open Google Cloud")).enabled(true), "Google Cloud's page reads nothing on the computer")
        picture("google-agent-refused")
        // INF-7536's A4 and A6: the row's button opens Google Cloud; once the person marks the client there and comes
        // back, the phone asks its computer to check again, and the row says Google takes the client.
        press(next)
        leaveAndComeBack { assertTrue("Google's next answer clears the line", home("google-agent-marked").isNull("refused")) }
        assertEquals("Google now takes your client.", wordsOf(By.res("google-client-cleared"), "The row says Google takes the client", 30_000))
        reveal(next.hasDescendant(By.text("Set up again")), "The client's own line comes back", 20_000)

        // INF-7536's A5 and A6: the return check still finds Calendar off and the row waits; the computer's own
        // follow-up check then sees it on, and the phone's row says so.
        val off = home("google-calendar-off").getJSONArray("off")
        assertEquals(listOf("calendar"), (0 until off.length()).map { off.getString(it) })
        openIntegrationsAgain()
        lineSays("Turn on Calendar")
        reveal(next.hasDescendant(By.text("Turn on in Google Cloud")), "The row offers Google Cloud's switch")
        picture("google-service-off")
        press(next)
        leaveAndComeBack {}
        if (!CardNodes.waitUntil(30_000) { textOf(By.res("google-client-detail"))?.startsWith("Google has not switched it on yet") == true }) {
            fail("The row never said it waits for Google\n${dump()}")
        }
        picture("google-service-waiting")
        assertEquals(0, home("google-calendar-on").getJSONArray("off").length())
        assertEquals("Calendar is on.", wordsOf(By.res("google-client-cleared"), "The follow-up check clears the line", 60_000))
        picture("google-service-cleared")

        // INF-14501's approved plan, part 2: another Google account is its own row, set up with the client its own person
        // made; signing it out asks first, saying the other accounts' saved content goes too, and leaves the first row.
        val second = home("google-second-account")
        val secondWho = second.getString("account")
        press(By.res("google-add-account"))
        reveal(By.res("google-setup-file"), "Another account starts at its own setup")
        typeInto(By.res("google-setup-file"), second.getString("file"), hidden = true)
        press(By.res("google-setup-keep").enabled(true))
        press(By.res("google-accept"))
        awaitPage(2)
        returnToApp()
        reveal(By.res("google-waiting"), "The new row waits for the browser")
        val secondApproved = home("google-approve")
        assertEquals("The browser hears the second sign-in's own page", 200, browse(secondApproved.getString("address")))
        if (!CardNodes.waitUntil(30_000) { googleState().getJSONArray("rows").length() == 2 }) fail("The second account never got its row\n${dump()}")
        val rows = googleState().getJSONArray("rows")
        assertEquals(listOf(who, secondWho), (0 until rows.length()).map { rows.getJSONObject(it).getString("account") })
        val secondRow = "google-row-${rows.getJSONObject(1).getString("id")}"
        val secondSays = wordsOf(By.res("google-account").hasAncestor(By.res(secondRow)), "The second row names its account", 30_000)
        assertTrue(secondSays, secondSays.contains(secondWho))
        picture("google-two-accounts")
        press(By.res("google-sign-out").hasAncestor(By.res(secondRow)))
        reveal(By.text("Removing $secondWho also deletes the Google content your first mate and crew read through your other Google accounts."),
               "The confirm says the other accounts' saved content goes too")
        picture("google-remove-others")
        press(By.res("google-sign-out-confirm"))
        if (!waitForGone(By.res(secondRow), 20_000)) fail("The second row stayed\n${dump()}")
        val left = googleState().getJSONArray("rows")
        assertEquals(listOf(who), (0 until left.length()).map { left.getJSONObject(it).getString("account") })
        assertTrue(wordsOf(account, "The first row still names its account").contains(who))

        signOut()
    }
}
