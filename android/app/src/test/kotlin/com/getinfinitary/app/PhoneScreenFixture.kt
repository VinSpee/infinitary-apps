package com.getinfinitary.app

import android.app.Application
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.kit.JoinedMac
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneWords
import com.getinfinitary.kit.StandInComputer
import com.github.takahirom.roborazzi.captureRoboImage
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonElement
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.robolectric.shadows.ShadowLooper

abstract class PhoneScreenFixture {
    @get:Rule val compose = createComposeRule()

    protected val context: Application = ApplicationProvider.getApplicationContext()
    protected val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val pictures = File("build/outputs/roborazzi")
    protected val mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio")

    @Before fun words() { PhoneWords.source = ResourceWords(context.resources, context.packageName) }

    @After fun end() = scope.cancel()

    /**
     * Waits for `condition` while moving the main looper's clock: the session's waits run on Robolectric's paused main
     * looper, whose clock stands still unless a test moves it.
     */
    protected fun until(condition: () -> Boolean) = compose.waitUntil(5_000) {
        ShadowLooper.idleMainLooper(50, TimeUnit.MILLISECONDS)
        condition()
    }

    protected fun picture(name: String) = compose.onRoot().captureRoboImage(File(pictures, "$name.png").path)

    /**
     * A session joined to the stand-in, in reach with the fixture's cards once every first read is answered. With
     * `measures`, the window measures Home only while it holds (`MeasuredWhile`).
     */
    protected fun inReach(
        computer: StandInComputer,
        dark: Boolean = false,
        cards: JsonElement = StandInComputer.home,
        appearance: PhoneAppearance? = null,
        now: () -> Long = { System.nanoTime() / 1_000_000 },
        scene: ((PhoneSession) -> CrewSceneHost)? = null,
        changes: List<String> = emptyList(),
        decoding: CoroutineDispatcher = Dispatchers.Default,
        restoration: StateRestorationTester? = null,
        measures: (() -> Boolean)? = null,
        windows: () -> Int = { 0 },
    ): PhoneSession {
        val session = PhoneSession(mac, { computer }, scope, "1.0.0", now = now, decoding = decoding)
        val host = scene?.invoke(session)
        val workspace = @Composable {
            PhoneLook(dark = dark, appearance = appearance) {
                val home = PhoneHome(context, scope, "1.0.0")
                if (host == null) PhoneWorkspace(home, session, appearance) else PhoneWorkspace(home, session, appearance, host)
            }
        }
        // Another number is another window over the same session, with nothing the last one saved.
        val content = @Composable { key(windows()) { if (measures == null) workspace() else MeasuredWhile(measures, workspace) } }
        // Home is on screen first: the test's main looper runs the session only while Compose has content to idle.
        if (restoration == null) compose.setContent(content) else restoration.setContent(content)
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload", changes = changes)
        // The stand-in answers each first read as it arrives; the reach waits on all of them.
        until { computer.answer(cards); session.reach.value == PhoneReach.InReach }
        return session
    }

    /**
     * A hardware key takes a phone out of touch mode, which lets buttons take focus; a window Robolectric builds never
     * leaves it on a dispatched key, so a test leaves it as the system would.
     */
    protected fun leaveTouchMode(window: android.view.View) {
        val attachInfo = android.view.View::class.java.getDeclaredField("mAttachInfo").apply { isAccessible = true }.get(window)
        attachInfo.javaClass.getDeclaredField("mInTouchMode").apply { isAccessible = true }.setBoolean(attachInfo, false)
        android.view.ViewTreeObserver::class.java.getDeclaredMethod("dispatchOnTouchModeChanged", Boolean::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(window.viewTreeObserver, false)
        compose.waitForIdle()
    }

    /** One hardware key pressed and let go in `window`, the way the system hands it to the focused window. */
    protected fun press(window: android.view.View, code: Int) {
        for (action in listOf(android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.ACTION_UP))
            window.dispatchKeyEvent(android.view.KeyEvent(action, code))
        compose.waitForIdle()
    }
}

// A tablet held sideways, as the pictures' own Wide look (pictures/PictureVariant.kt) draws it.
internal const val WIDE = "w1280dp-h800dp-xhdpi"
