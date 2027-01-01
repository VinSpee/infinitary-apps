package com.getinfinitary.app

import android.app.Application
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeWithVelocity
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Where a card's words rest while the full-screen edges move (`docs/android/reading-nearly-full-screen.md`). The captain:
 * "if i scroll really hard and let the momentum scroll the rest of the card, i would expect it to land at the very bottom in
 * the end. however it would end up at this awkward position".
 *
 * Data: a 412x915 emulator's card in dp, its 56 dp bar and 80 dp row, moved by the app's own rule and animations. The bars
 * take 420 ms to leave, so words long enough for one swipe still move, or have just come to rest, as they go.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], qualifiers = "w412dp-h915dp-mdpi")
class CardScrollRestTest {
    @get:Rule val compose = createComposeRule()
    private val chrome = HomeChrome().apply { beside = true; topLift = BAR; rowHeight = ROW }
    private var words by mutableIntStateOf(0)
    private lateinit var scroll: ScrollState

    @Composable private fun Stage() {
        val bar by chromeAside(chrome.barHidden, "top-bar")
        SideEffect { chrome.readingBar(PhoneTab.Home, chrome.barHidden, bar, BAR) }
        val row = chromeAside(chrome.hidden && chrome.inRow, "home-row")
        SideEffect { chrome.rowAside = row }
        key(words) {
            scroll = remember { ScrollState(0) }
            TellsChromeScroll(chrome, "card-$words", true, scroll, LocalDensity.current.density)
            Column(Modifier.fillMaxWidth().height((ROOM + BAR * bar + ROW * row.value).dp).testTag("card").verticalScroll(scroll)) {
                Spacer(Modifier.height(words.dp))
                Spacer(Modifier.height((chrome.endZone * ROW).dp))
            }
        }
    }

    /** One swipe up a card of [length] dp, and where it rests: how many dp short of the end, and whether the edges are aside. */
    private fun swipe(length: Int, speed: Float): Pair<Int, Boolean> {
        compose.runOnUiThread { chrome.change { cardChanged() }; words = length }
        compose.waitForIdle()
        compose.onNodeWithTag("card").performTouchInput {
            swipeWithVelocity(center.copy(y = height * 0.8f), center.copy(y = height * 0.2f), speed, durationMillis = 120)
        }
        compose.waitForIdle()
        return compose.runOnIdle { scroll.maxValue - scroll.value to chrome.hidden }
    }

    @Test fun aSwipeRestsAtTheEndOrWellBeforeIt() {
        compose.setContent { Stage() }
        val rests = SPEEDS.flatMap { speed -> LENGTHS.map { Triple(speed, it, swipe(it, speed)) } }
        val short = rests.filter { (_, _, rest) -> if (rest.second) rest.first <= ROW else rest.first > 1 }
        assertTrue("No swipe reached the end", rests.any { it.third == 0 to false })
        assertTrue("No swipe rested in the middle of the words", rests.any { it.third.second })
        assertEquals("Rests short of the end, as speed, length and (dp short, edges aside)", emptyList<Any>(), short)
    }

    private companion object {
        const val BAR = 56f
        const val ROW = 80f
        const val ROOM = 640f
        val LENGTHS = 900..2100 step 60
        val SPEEDS = listOf(1500f, 3000f, 6000f)
    }
}
