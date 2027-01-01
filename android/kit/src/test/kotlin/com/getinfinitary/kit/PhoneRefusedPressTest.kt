package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Outside issue #2901: a choice pressed on a question that is gone is refused, and what the press carried comes back with
 * the words saying why. The computer sends its newest cards before the refusal, so the list that retires the press reaches
 * the phone first. The iPhone's `PhoneRefusedPressTests` holds the same.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneRefusedPressTest {
    @Before fun words() = EnglishWords.use()

    private val chart = StandInComputer.home.list.single { it["id"].text == "c-chart" } as JsonObject
    private val others = StandInComputer.home.list.filter { it["id"].text != "c-chart" }
    private val press = PhoneIntent.Kind.Choose("c-chart", "life-chart-1", "offer-chart-1")
    private val refusal = "This card closed before your answer arrived, so the answer was not used."

    private fun opened(lifecycle: String, offer: String): JsonElement =
        JsonObject(chart + mapOf("lifecycleId" to JsonPrimitive(lifecycle), "offerId" to JsonPrimitive(offer)))

    private fun TestScope.joined(computer: StandInComputer): PhoneSession {
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"), dialer = { computer }, scope = backgroundScope,
            appVersion = "1.0.0", now = { testScheduler.currentTime }, wall = { testScheduler.currentTime },
            random = { 1.0 }, decoding = StandardTestDispatcher(testScheduler),
        )
        session.start(); runCurrent()
        computer.welcome(0, "reload"); runCurrent()
        computer.answer(); runCurrent()
        return session
    }

    /**
     * The chart's Publish, then `cards` as the computer's newest list, then its refusal. Answers whether the question
     * stood as each restorer ran, and where the notice was read.
     */
    private suspend fun TestScope.refusedAfter(cards: List<JsonElement>, moving: Boolean = false): Pair<List<Boolean>, String?> {
        val computer = StandInComputer()
        val session = joined(computer)
        val stood = mutableListOf<Boolean>()
        val tap = backgroundScope.async {
            runCatching { session.change(press, PhoneCardRequest.`act`, listOf(JsonPrimitive("c-chart"), JsonPrimitive("publish")), restore = { stood += session.stands(press) }) }
        }
        runCurrent()
        val sent = computer.invokes.last()
        assertEquals(PhoneCardRequest.`act`.raw, sent["channel"].text)
        session.cardsMove(moving)
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:cards", "payload" to JsonArray(cards))
        computer.frame("t" to "result", "id" to sent["id"].whole, "ok" to true, "value" to mapOf("refusal" to refusal))
        runCurrent()
        assertTrue(tap.await().isFailure)
        advanceTimeBy(PhonePushHold.AT_MOST_MS + 1); runCurrent()
        assertEquals("The computer's cards show once nothing moves", cards.map { it["id"].text }, session.cards.value.map { it.id })
        return stood to session.changeNotice.value?.words
    }

    @Test fun aRefusalAfterTheListThatTookTheCardGivesBackWhatThePressCarried() = runTest {
        assertEquals(listOf(false) to refusal, refusedAfter(others))
    }

    @Test fun aRefusalAfterTheCardAskedSomethingNewGivesItBackAwayFromThatQuestion() = runTest {
        assertEquals(listOf(false) to refusal, refusedAfter(listOf(opened("life-chart-2", "offer-chart-2")) + others))
    }

    @Test fun aRefusalOnARevisionOfTheSameQuestionGivesItBackToThatQuestion() = runTest {
        assertEquals(listOf(true) to refusal, refusedAfter(listOf(opened("life-chart-1", "offer-chart-2")) + others))
    }

    /** An answer never waits for a moving card, so it can come before the list that took the question shows. */
    @Test fun aRefusalReadsTheListThatWaitsForAMovingCard() = runTest {
        assertEquals(listOf(false) to refusal, refusedAfter(others, moving = true))
    }

    @Test fun whatItCarriedReadsAsTheMacWritesIt() {
        for (example in iosFixture("RefusedPress.json").list) {
            val press = example["press"]
            assertEquals(example["name"].text, example["reads"].text,
                PhoneRefusedPress.message(press["answers"].list, press["questions"].list, press["notes"].list, press["words"].text.orEmpty()))
        }
    }
}
