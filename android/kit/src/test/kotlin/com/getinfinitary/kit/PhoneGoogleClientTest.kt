package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Issue #1071: "one Google sign-in covers Chat too". A sign-in without Chat keeps the rest, and the row says so quietly,
 * as the iPhone's `PhoneGoogleClientTests` reads the same row.
 */
class PhoneGoogleClientTest {
    @Before fun words() = EnglishWords.use()

    private fun state(client: String): PhoneGoogleClientState =
        checkNotNull(PhoneGoogleClientState.of(PhoneIntegrations.Client.read(PhoneJson.parse(client)), health = "ok", computer = "Studio"))

    @Test fun aSignInWithoutGoogleChatSaysSoQuietlyWithSignInAgain() {
        val state = state("""{"kept":true,"withoutChat":true}""")
        assertEquals("Google Chat not added", state.words)
        assertTrue(state.detail, state.detail.startsWith("Your Google sign-in on Studio leaves out Google Chat."))
        assertEquals(PhoneGoogleClientState.Tone.Quiet, state.tone)
        assertEquals(PhoneGoogleClientState.Next.SignInAgain, state.next)
    }

    @Test fun googleChatWorksBesideAServiceSwitchedOffUnlessTheSignInLeavesItOut() {
        val mcp = """"mcp":{"refused":"service","off":["sheets"],"link":"https://console.cloud.google.com/flows/enableapi"}"""
        assertTrue(state("""{"kept":true,$mcp}""").detail.startsWith("Gmail, Calendar, Drive, Docs and Google Chat work. Sheets is"))
        assertTrue(state("""{"kept":true,"withoutChat":true,$mcp}""").detail.startsWith("Gmail, Calendar, Drive and Docs work. Sheets is"))
    }
}
