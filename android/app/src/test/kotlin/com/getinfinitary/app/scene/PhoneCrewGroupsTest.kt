package com.getinfinitary.app.scene

import com.getinfinitary.kit.bool
import com.getinfinitary.kit.get
import com.getinfinitary.kit.isNull
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Port the crew scene's painters and replay the desktop traces from generate-phone-scene.ts. The iPhone's own intent
 * (PhoneCrewGroupsTests): grouping the crew animation (docs/crew-orbits.md, "Grouping the crew") seats each crewmate in
 * the group the desktop's own rule picks (src/renderer/src/character/crew/crewGroups.ts), read for rosters across the
 * captain's answers on the middle ring, no grouping (INF-14053) and an away computer.
 */
class PhoneCrewGroupsTest {
    init { SceneFixtures.install() }

    @Test
    fun thePhonesGroupsMatchTheDesktopsForEachRoster() {
        val readings = SceneFixtures.readings("PhoneCrewGroups")
        val projects = readings["projects"].list.map { PhoneCrewGroups.Project(it["id"].text!!, it["name"].text!!, it["builtIn"].bool!!) }
        val rosters = readings["rosters"].list
        assertTrue(rosters.isNotEmpty())
        for (roster in rosters) {
            val name = roster["name"].text!!
            val projectOf = roster["crew"].list.mapNotNull { m -> m["project"].text?.let { m["id"].text!! to it } }.toMap()
            val crew = roster["crew"].list.map { PhoneCrewGroups.Crew(it["id"].text!!, it["computer"].text!!, it["away"].bool!!) }
            val plan = PhoneCrewGroups.plan(roster["grouping"].text!!, projects, { projectOf[it] }, roster["focus"].text, crew)
            val desktop = roster["plan"].takeUnless { it.isNull }
            assertEquals(name, desktop?.get("none")?.bool, plan?.none)
            assertEquals(name, desktop?.get("middle")?.text, plan?.middle)
            assertEquals(name, desktop?.get("groups")?.list?.map { it["id"].text }, plan?.groups?.map { it.id })
            assertEquals(name, desktop?.get("groups")?.list?.map { it["name"].text }, plan?.groups?.map { it.name })
            val groups = roster["groups"].takeUnless { it.isNull }
            if (plan == null || groups == null) {
                assertNull(name, plan); assertNull(name, groups); continue
            }
            for (member in crew) {
                assertEquals("$name, ${member.id}", groups[member.id].text, PhoneCrewGroups.group(plan, projects, { projectOf[it] }, member))
            }
        }
    }

    /**
     * The approved plan for the cloud sandbox providers' groups (INF-24136): by computer each crewmate in a sandbox sits in
     * its provider's group, named for it, after every computer; by project or with no grouping its seat never depends on
     * the sandbox once its project is named; and one at a provider this app does not know sits with the first mate. Read
     * from whole boards the desktop's stage grouped, with every set of providers (generate-phone-scene.ts). Without the
     * first mate's computer in reach, a provider's group dims with that computer's own crew.
     */
    @Test
    fun eachProvidersCrewSitWhereTheDesktopSeatsThem() {
        val boards = SceneFixtures.readings("PhoneCrewGroups")["boards"].list
        assertTrue(boards.isNotEmpty())
        val projects = listOf(
            mapOf("id" to "scratch", "name" to "Scratch"),
            mapOf("id" to "workspace", "name" to "Workspace", "repo" to mapOf("name" to "workspace", "kind" to "personal")),
            mapOf("id" to "website", "name" to "website", "repo" to mapOf("name" to "website", "kind" to "git")),
            mapOf("id" to "shop", "name" to "shop", "repo" to mapOf("name" to "shop", "kind" to "git")),
        )
        for (reading in boards) {
            val name = reading["name"].text!!
            val tasks = reading["crew"].list.map { member ->
                SceneBoards.task(member["id"].text!!, member["project"].text!!).apply {
                    member["device"].text?.let { put("executionDeviceId", it) }
                    member["provider"].text?.let { put("sandbox", mapOf("provider" to it)) }
                }
            }
            val board = SceneBoards.board(1, tasks, projects)
            fun roster(inReach: Boolean) =
                PhoneSceneRoster.Cache().read(board, SceneBoards.studio, "Mac", inReach, 1, 1, reading["grouping"].text!!, null)
            val shown = roster(true)
            for (task in shown.tasks) assertEquals("$name, ${task.id}", reading["groups"][task.id].text, shown.groupID(task))
            assertEquals(
                name,
                reading["others"].list.map { Triple(it["id"].text, it["name"].text, it["reachable"].bool) },
                shown.computers.drop(1).map { Triple(it.id, it.name, it.reachable) },
            )
            assertTrue(name, roster(false).computers.none { it.reachable })
        }
    }

    private fun task(id: String, project: String, parent: String? = null, program: Boolean = false) =
        SceneBoards.task(id, project).apply {
            parent?.let { put("parentId", it) }
            if (program) put("program", true)
        }

    private val piers = listOf(
        mapOf("id" to "north", "name" to "north-pier", "repo" to mapOf("name" to "north-pier", "kind" to "git")),
        mapOf("id" to "south", "name" to "south-pier", "repo" to mapOf("name" to "south-pier", "kind" to "git")),
    )

    /**
     * docs/crew-orbits.md, "Grouping the crew": a program draws once, where its live parts run, as the desktop's
     * routePrograms. The phone's focus moves north-pier's live part from its project's group to the first mate's ring, and
     * its program moves with it instead of keeping a copy in the group it left.
     */
    @Test
    fun aProgramDrawsOnceWhereItsLivePartsRunWhenTheFocusMovesThem() {
        val board = SceneBoards.board(
            1, listOf(task("survey", "north", program = true), task("north-part", "north", parent = "survey"), task("south-crew", "south")), piers,
        )
        val cache = PhoneSceneRoster.Cache()
        fun drawnAt(focus: String?) = cache.read(board, emptyList(), "Mac", true, 1, 1, "project", focus)
            .computers.filter { c -> c.programs.any { it.id == "survey" } }.map { it.id }
        assertEquals("Two projects' crew and no focus: north-pier keeps its own group", listOf("project:north"), drawnAt(null))
        assertEquals("Focused on north-pier, its program sits with the first mate alone", listOf("home"), drawnAt("north"))
        assertEquals("At All projects it goes back to north-pier's group alone", listOf("project:north"), drawnAt(null))
    }

    /**
     * docs/crew-orbits.md, "Crew in cloud sandboxes": a program between stages keeps its ring in a provider's group while
     * other crew hold it, and draws with the first mate once that group has gone. One program's boards in order, read
     * beside the groups the desktop's own stage draws its ring in (generate-phone-scene.ts).
     */
    @Test
    fun aProgramsRingStandsWhereTheDesktopDrawsItAsProvidersGroupsComeAndGo() {
        val stages = SceneFixtures.readings("PhoneCrewGroups")["stages"].list
        assertTrue(stages.isNotEmpty())
        val cache = PhoneSceneRoster.Cache()
        for ((index, stage) in stages.withIndex()) {
            val crew = stage["crew"].list.map { member ->
                val id = member["id"].text!!
                task(id, "website", parent = if (id.startsWith("part-")) "program" else null).apply {
                    member["provider"].text?.let { put("sandbox", mapOf("provider" to it)) }
                }
            }
            val board = SceneBoards.board(
                index + 1, listOf(task("program", "website", program = true), task("crew", "website")) + crew,
                listOf(mapOf("id" to "website", "name" to "website", "repo" to mapOf("name" to "website", "kind" to "git"))),
            )
            val roster = cache.read(board, emptyList(), "Mac", true, 1, index + 1)
            val rings = roster.computers.filter { c -> c.programs.any { it.id == "program" } }.map { it.id }
            assertEquals(stage["name"].text, stage["rings"].list.map { it.text }, rings.sorted())
        }
    }

    /**
     * docs/crew-orbits.md, "Grouping the crew", as the desktop lists only the plan's groups: a program between stages
     * keeps the group its parts last ran in, draws nothing while the focus makes that project the middle, and comes back to
     * the group at All projects, never drawn alone in a group the plan does not have.
     */
    @Test
    fun aProgramBetweenStagesDrawsNothingWhileItsGroupLeavesThePlan() {
        val cache = PhoneSceneRoster.Cache()
        val running = SceneBoards.board(
            1,
            listOf(task("survey", "north", program = true), task("north-part", "north", parent = "survey"), task("north-crew", "north"), task("south-crew", "south")),
            piers,
        )
        val between = SceneBoards.board(2, listOf(task("survey", "north", program = true), task("north-crew", "north"), task("south-crew", "south")), piers)
        fun read(board: SceneBoard, revision: Int, focus: String?): Pair<List<String>, List<String>> {
            val roster = cache.read(board, emptyList(), "Mac", true, 1, revision, "project", focus)
            return roster.computers.map { it.id } to roster.computers.filter { c -> c.programs.any { it.id == "survey" } }.map { it.id }
        }
        assertEquals(listOf("project:north"), read(running, 1, null).second)
        assertEquals("Between stages it keeps north-pier's group", listOf("project:north"), read(between, 2, null).second)
        val focused = read(between, 2, "north")
        assertEquals("Focused on north-pier, no group is left for north-pier alone", listOf("home", "project:south"), focused.first)
        assertEquals("Its group left the plan, so the program draws nothing, as on the desktop", emptyList<String>(), focused.second)
        assertEquals("At All projects it is back in north-pier's group", listOf("project:north"), read(between, 2, null).second)
    }
}
