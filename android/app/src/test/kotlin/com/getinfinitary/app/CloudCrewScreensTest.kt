package com.getinfinitary.app

import android.app.Application
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.getinfinitary.app.scene.CrewSceneHost
import com.getinfinitary.app.scene.CrewStage
import com.getinfinitary.app.scene.SceneBoards
import com.getinfinitary.app.scene.ScenePen
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.StandInComputer
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The approved plan for the crew animation's cloud groups (INF-24136): grouped by computer, each crewmate in a cloud
 * sandbox circles in its provider's named group, and Group crew animation shows in Settings when cloud sandboxes are in
 * use. An older computer names no provider, so the same crew sit with the first mate.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CloudCrewScreensTest : PhoneScreenFixture() {
    @Test @Config(qualifiers = WIDE) fun aProvidersCrewCircleInItsNamedGroup() {
        val seats = stage(named = true, "crew-cloud-groups")
        assertEquals(
            mapOf("home" to setOf("web-home", "shop-home"), "cloud:e2b" to setOf("web-e2b", "shop-e2b"), "cloud:boat" to setOf("web-boat", "shop-boat")),
            seats,
        )
        compose.onNodeWithTag("crew-computer-cloud:e2b").assertTextEquals("E2B")
        compose.onNodeWithTag("crew-computer-cloud:boat").assertTextEquals("boat.dev")
    }

    @Test @Config(qualifiers = WIDE) fun anOlderComputersCrewSitWithTheFirstMate() {
        assertEquals(mapOf("home" to CREW.map { it.first }.toSet()), stage(named = false, "crew-cloud-groups-older-computer"))
    }

    @Test fun settingsOffersTheGroupingWithCrewInACloudSandbox() {
        appearance(named = true)
        compose.onNodeWithTag("phone-crew-grouping-computer").performScrollTo()
        picture("settings-crew-grouping-with-cloud")
    }

    @Test fun settingsLeavesTheGroupingOutWithNone() {
        appearance(named = false)
        compose.onNodeWithTag("phone-crew-grouping-computer").assertDoesNotExist()
        picture("settings-crew-grouping-without-cloud")
    }

    /** Settings' Appearance with one computer and one project. */
    private fun appearance(named: Boolean) {
        val board = board(named, CREW.filter { it.second == "website" })
        inReach(
            StandInComputer(mapOf(PhoneRequest.`board`.raw to board)),
            appearance = PhoneAppearance(PreferencesSaved(context)), changes = listOf(PhoneContract.crewGrouping),
        )
        compose.onNodeWithTag("settings-button").performClick()
        compose.onNodeWithTag("settings-side-phone").performClick()
        compose.onNodeWithTag("settings-appearance").performClick()
        compose.onNodeWithTag("phone-theme").assertExists()
    }

    /** The crew each group on the stage draws, once the stage's own painter has painted under the stage's own names. */
    private fun stage(named: Boolean, picture: String): Map<String, Set<String>> {
        val computer = StandInComputer(mapOf(PhoneRequest.`board`.raw to board(named, CREW)))
        val session = PhoneSession(mac, { computer }, scope, "1.0.0", decoding = Dispatchers.Main)
        val host = CrewSceneHost(context, session)
        var ready by mutableStateOf(false)
        compose.setContent {
            PhoneLook(dark = true) {
                Box(Modifier.fillMaxSize().background(LocalPalette.current.background)) {
                    // The phone paints on a surface of its own, which a picture here leaves blank.
                    Canvas(Modifier.fillMaxSize()) {
                        if (ready) drawIntoCanvas { host.painter.paint(ScenePen(it.nativeCanvas, density.toDouble()), 0.0, true, 0.0) }
                    }
                    CrewStage(session, host, null, Modifier.fillMaxSize())
                }
            }
        }
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload")
        until { computer.answer(); session.reach.value == PhoneReach.InReach }
        until { host.painter.input?.roster?.tasks?.size == CREW.size }
        compose.runOnIdle { ready = true }
        compose.waitForIdle()
        picture(picture)
        val seats = host.painter.crew.current.glyphs.groupBy({ it.group }, { it.taskId }).mapValues { it.value.toSet() }
        compose.runOnIdle { host.release() }
        return seats
    }

    private fun board(named: Boolean, crew: List<Triple<String, String, String?>>) = SceneBoards.json(
        mapOf(
            "seq" to 1, "links" to emptyList<Any>(),
            "tasks" to crew.map { (id, project, provider) ->
                SceneBoards.task(id, project).apply { if (named && provider != null) put("sandbox", mapOf("provider" to provider)) }
            },
            "projects" to crew.map { it.second }.distinct().map { mapOf("id" to it, "name" to it, "repo" to mapOf("name" to it, "kind" to "git")) },
        ),
    )

    private companion object {
        val CREW = listOf(
            Triple("web-home", "website", null), Triple("shop-home", "shop", null), Triple("web-e2b", "website", "e2b"),
            Triple("shop-e2b", "shop", "e2b"), Triple("web-boat", "website", "boat"), Triple("shop-boat", "shop", "boat"),
        )
    }
}
