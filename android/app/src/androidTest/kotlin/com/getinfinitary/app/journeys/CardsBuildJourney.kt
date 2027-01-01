package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

/**
 * The `cards-build` part (scripts/android-test-plan.ts), what the iPhone's `testCardBuildMenu` checks: a ready plan's
 * approval files its builds with the settings picked on its menu, and with none picked as it always has.
 *
 * Data: the disposable test home's ready plans of two builds (tests/helpers/phoneBuildPlan.ts).
 * Completion: the computer's draft holds each pick, and the builds each approval filed hold exactly the picks.
 */
@RunWith(AndroidJUnit4::class)
class CardsBuildJourney : CardPagesJourney() {
    // One test: the join link works once, so both steps read the one home the first joined.
    @Test fun cardBuildMenu() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        plainPlanApproval()
        buildSettingsMenu()
    }

    /** The ask names what stays as it was: a plain press on a ready plan's approval files its builds with nothing set on them. */
    private fun plainPlanApproval() {
        showBuildPlan()
        reveal(BUILD_CHEVRON, "the approval's settings menu chevron")
        requireAbsent(BUILD_PICKS, "Nothing picked draws no line")
        picture("swipe-build-plan")
        tap(By.res("card-action-approve"))
        undoRunsOut()
        val filed = waitForFiledBuilds()
        assertTrue("A plain press carries no settings: $filed", filed.isNull("settings"))
        for (build in filed.builds()) {
            assertEquals("$build", 2, build.getInt("priority"))
            for (setting in listOf("model", "merging", "startAt")) assertTrue("$setting stays as usual: $build", build.isNull(setting))
        }
    }

    /**
     * The ask, "i would consider a dropdown menu on the approve and build button, like how we did on critique", for "other
     * things a user may want to override": the approval's menu opens from its chevron or by holding its words. A pick starts
     * nothing, stands in the line above the buttons and is kept in the card's draft on the computer; Usual settings clears
     * it; and the press files every build with exactly the picks.
     */
    private fun buildSettingsMenu() {
        val plan = showBuildPlan()
        val model = plan.getString("model")
        val modelKey = plan.getString("modelKey")
        val approve = By.res("card-action-approve")
        val words = reveal(approve, "the plan's approval").text

        openBuildMenu()
        CardNodes.awaitSettled()
        picture("swipe-build-menu")
        back()
        assertTrue("Back closes the menu", waitForGone(By.res("build-menu-usual")))
        requireAbsent(BUILD_PICKS, "Closing the menu picks nothing")

        pickBuildSetting("priority", "priority:high", picturing = "swipe-build-priority")
        waitForBuildPicks("High priority")
        waitForBuildDraft(JSONObject().put("priority", "high"))
        openStartTime()
        setStartTime()
        CardNodes.awaitSettled()
        picture("swipe-build-time")
        tap(By.res("build-start-cancel"))
        assertTrue("Cancel closes the time picker", waitForGone(By.res("build-start-set")))
        waitForBuildPicks("High priority")
        openBuildMenu()
        tap(By.res("build-menu-usual"))
        assertTrue("Usual settings clears the line\n${dump()}", waitForGone(BUILD_PICKS))
        waitForBuildDraft(null)

        pickBuildSetting("model", "model:$modelKey", holding = true)
        openStartTime()
        setStartTime()
        tap(By.res("build-start-set"))
        waitForBuildPicks("Starts at 9:30 PM and $model")
        pickBuildSetting("priority", "priority:high")
        pickBuildSetting("merging", "merging:own")
        waitForBuildPicks("Starts at 9:30 PM, $model, High priority and Merges on its own")
        eventually("Never happened: the line of picks leaving the approval whole on the card") {
            val card = CardNodes.bounds(instrumentation, "card-scroll")
            val button = CardNodes.layout(instrumentation, "card-action-approve")?.bounds
            card != null && button != null && button.top >= card.top && button.bottom <= card.bottom
        }
        assertEquals("A pick leaves the button's words as they are", words, reveal(approve, "the plan's approval").text)
        val start = JSONObject().put("time", "21:30").put("zone", ZoneId.systemDefault().id)
        val kept = waitForBuildDraft(JSONObject().put("model", modelKey).put("priority", "high").put("merging", "own").put("start", start))
        assertTrue("A pick starts nothing: $kept", kept.builds().isEmpty())
        assertTrue("A pick answers nothing: $kept", kept.isNull("chosen"))
        CardNodes.reveal(device) { CardNodes.layout(instrumentation, "card-action-approve")?.bounds }
        picture("swipe-build-picked")

        tap(approve)
        undoRunsOut()
        for (build in waitForFiledBuilds().builds()) {
            assertEquals("$build", modelKey, build.getString("model"))
            assertEquals("$build", 1, build.getInt("priority"))
            assertTrue("$build", build.getBoolean("merging"))
            val at = Instant.ofEpochMilli(build.getLong("startAt"))
            assertTrue("A build waits for the next 9:30 PM: $build", at.isAfter(Instant.now()))
            assertEquals("$build", LocalTime.of(21, 30), at.atZone(ZoneId.systemDefault()).toLocalTime())
        }
    }

    /** Puts a new plan of two builds up on the computer, and shows its card. */
    private fun showBuildPlan(): JSONObject {
        val plan = home("swipe-build-plan")
        showCard(plan.getString("title"))
        waitForShownBodyRevealed()
        return plan
    }

    /** Opens the approval's menu from its chevron or by holding its words, and waits for the rows read from the computer. */
    private fun openBuildMenu(holding: Boolean = false) {
        reveal(BUILD_CHEVRON, "the approval's settings menu chevron")
        val start = By.res("build-menu-row-start")
        if (holding) longPressUntil(By.res("card-action-approve"), "the approval's words", start, "the approval's settings") else tap(BUILD_CHEVRON)
        requireVisible(start, "the approval's settings")
    }

    private fun pickBuildSetting(row: String, choice: String, holding: Boolean = false, picturing: String? = null) {
        openBuildMenu(holding)
        tap(By.res("build-menu-row-$row"))
        requireVisible(By.res("build-menu-$choice"), "the choices of $row")
        picturing?.let { picture(it) }
        tap(By.res("build-menu-$choice"))
    }

    private fun openStartTime() {
        pickBuildSetting("start", "start:time")
        requireVisible(By.res("build-start-set"), "the system's time picker")
    }

    /** Turns the open time picker's clock to 9:30 PM: the hour, which brings up the minutes, then the half of the day. */
    private fun setStartTime() {
        tap(By.desc("9 o'clock"))
        tap(By.desc("30 minutes"))
        tap(By.text("PM"))
    }

    /** Waits until the line above the buttons reads exactly this. The system may write a no-break space before PM. */
    private fun waitForBuildPicks(line: String) =
        eventually("Never happened: the line above the buttons reading \"$line\"") { device.findObject(BUILD_PICKS)?.text?.replace('\u202F', ' ') == line }

    /** Waits until the computer keeps exactly these picks on the card's draft, none for null, and answers what it holds. */
    private fun waitForBuildDraft(settings: JSONObject?): JSONObject {
        var state = JSONObject()
        eventually("Never happened: the computer's draft holding $settings") {
            state = home("swipe-build-state", method = "GET")
            state.optJSONObject("draft")?.getJSONObject("settings").fields() == settings.fields()
        }
        return state
    }

    /** Waits until the approval filed the plan's two builds, and answers what they hold. */
    private fun waitForFiledBuilds(): JSONObject {
        var state = JSONObject()
        eventually("Never happened: the approval filing both builds") { home("swipe-build-state", method = "GET").also { state = it }.builds().size == 2 }
        assertEquals("$state", "approve", state.getString("chosen"))
        return state
    }

    private fun JSONObject.builds(): List<JSONObject> = getJSONArray("builds").let { array -> List(array.length(), array::getJSONObject) }

    private fun JSONObject?.fields(): Map<String, Any>? = this?.keys()?.asSequence()?.associateWith { key -> get(key).let { (it as? JSONObject)?.fields() ?: it } }

    private companion object {
        val BUILD_CHEVRON: BySelector = By.res("build-menu-approve")
        val BUILD_PICKS: BySelector = By.res("card-build-picks")
    }
}
