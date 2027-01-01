import SwiftUI
import XCTest
@testable import Infinitary
@testable import InfinitaryKit

/// Grouping the crew animation (docs/crew-orbits.md, "Grouping the crew"): the phone seats each crewmate in the group
/// the desktop's own rule picks (src/renderer/src/character/crew/crewGroups.ts), read for rosters across the captain's
/// answers on the middle ring, no grouping (INF-14053) and an away computer (scripts/generate-phone-scene.ts).
final class PhoneCrewGroupsTests: XCTestCase {
    func testThePhonesGroupsMatchTheDesktopsForEachRoster() throws {
        struct Project: Decodable { let id: String; let name: String; let builtIn: Bool }
        struct Member: Decodable { let id: String; let computer: String; let away: Bool; let project: String? }
        struct Group: Decodable { let id: String; let name: String }
        struct Plan: Decodable { let none: Bool; let middle: String?; let groups: [Group] }
        struct Roster: Decodable {
            let name: String; let grouping: String; let focus: String?
            let crew: [Member]; let plan: Plan?; let groups: [String: String]?
        }
        struct Readings: Decodable { let projects: [Project]; let rosters: [Roster] }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "PhoneCrewGroups.generated", withExtension: "json"))
        let readings = try JSONDecoder().decode(Readings.self, from: Data(contentsOf: url))
        let projects = readings.projects.map { PhoneCrewGroups.Project(id: $0.id, name: $0.name, builtIn: $0.builtIn) }
        for roster in readings.rosters {
            let projectOf = Dictionary(uniqueKeysWithValues: roster.crew.compactMap { m in m.project.map { (m.id, $0) } })
            let crew = roster.crew.map { PhoneCrewGroups.Crew(id: $0.id, computer: $0.computer, away: $0.away) }
            let plan = PhoneCrewGroups.plan(grouping: roster.grouping, projects: projects, projectOf: { projectOf[$0] },
                                            focus: roster.focus, crew: crew)
            XCTAssertEqual(plan?.none, roster.plan?.none, roster.name)
            XCTAssertEqual(plan?.middle, roster.plan?.middle, roster.name)
            XCTAssertEqual(plan?.groups.map(\.id), roster.plan?.groups.map(\.id), roster.name)
            XCTAssertEqual(plan?.groups.map(\.name), roster.plan?.groups.map(\.name), roster.name)
            guard let plan, let groups = roster.groups else {
                XCTAssertNil(plan, roster.name); XCTAssertNil(roster.groups, roster.name); continue
            }
            for member in crew {
                XCTAssertEqual(PhoneCrewGroups.group(plan, projects: projects, projectOf: { projectOf[$0] }, member),
                               groups[member.id], "\(roster.name), \(member.id)")
            }
        }
    }

    /// The approved plan for the cloud sandbox providers' groups (INF-24136): by computer each crewmate in a sandbox sits
    /// in its provider's group, named for it, after every computer; by project or with no grouping its seat never depends
    /// on the sandbox once its project is named; and one at a provider this app does not know sits with the first mate.
    /// Read from whole boards the desktop's stage grouped, with every set of providers (scripts/generate-phone-scene.ts).
    /// Without the first mate's computer in reach, a provider's group dims with that computer's own crew.
    @MainActor func testEachProvidersCrewSitWhereTheDesktopSeatsThem() throws {
        struct Member: Decodable { let id: String; let project: String; let device: String?; let provider: String? }
        struct Other: Decodable, Equatable { let id: String; let name: String; let reachable: Bool }
        struct Board: Decodable { let name: String; let grouping: String; let crew: [Member]; let groups: [String: String]; let others: [Other] }
        struct Readings: Decodable { let boards: [Board] }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "PhoneCrewGroups.generated", withExtension: "json"))
        let boards = try JSONDecoder().decode(Readings.self, from: Data(contentsOf: url)).boards
        XCTAssertFalse(boards.isEmpty)
        let presence = try JSONDecoder().decode([PhoneComputerPresence].self, from: Data(#"[{"id":"studio","name":"Studio","inReach":true}]"#.utf8))
        for reading in boards {
            let tasks = reading.crew.map { member -> [String: Any] in
                var task: [String: Any] = ["id": member.id, "key": member.id, "projectId": member.project, "kind": "work", "title": member.id,
                                           "status": "active", "createdAt": 0.0, "blockedBy": [String](), "activity": "running"]
                if let device = member.device { task["executionDeviceId"] = device }
                if let provider = member.provider { task["sandbox"] = ["provider": provider] }
                return task
            }
            let json: [String: Any] = [
                "seq": 1, "links": [[String: Any]](), "tasks": tasks,
                "projects": [["id": "scratch", "name": "Scratch"], ["id": "workspace", "name": "Workspace", "repo": ["name": "workspace", "kind": "personal"]],
                             ["id": "website", "name": "website", "repo": ["name": "website", "kind": "git"]],
                             ["id": "shop", "name": "shop", "repo": ["name": "shop", "kind": "git"]]],
            ]
            let board = try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
            func roster(inReach: Bool) -> PhoneSceneRoster {
                PhoneSceneRoster(board: board, presence: presence, homeName: "Mac", inReach: inReach, generation: 1, grouping: reading.grouping)
            }
            let shown = roster(inReach: true)
            for task in shown.tasks { XCTAssertEqual(shown.groupID(task), reading.groups[task.id], "\(reading.name), \(task.id)") }
            XCTAssertEqual(shown.computers.dropFirst().map { Other(id: $0.id, name: $0.name, reachable: $0.reachable) }, reading.others, reading.name)
            XCTAssertTrue(roster(inReach: false).computers.allSatisfy { !$0.reachable }, reading.name)
        }
    }

    /// The same plan, as this device draws it: each provider's crew circle in its named group beside the first mate's own,
    /// and freeze with them once the phone loses the computer. The summary says "in a sandbox at E2B", then stopped. An
    /// older computer names no provider, so the same crew all sit with the first mate. Pictures of both are kept.
    @MainActor func testProvidersCrewAreDrawnInTheirNamedGroups() throws {
        func board(named: Bool) throws -> PhoneBoard {
            let crew: [(String, String, String?)] = [
                ("web-home", "website", nil), ("shop-home", "shop", nil), ("web-e2b", "website", "e2b"),
                ("shop-e2b", "shop", "e2b"), ("web-boat", "website", "boat"), ("shop-boat", "shop", "boat"),
            ]
            let tasks = crew.map { id, project, provider -> [String: Any] in
                var task: [String: Any] = ["id": id, "key": id, "projectId": project, "kind": "work", "title": "Work \(id)",
                                           "status": "active", "createdAt": 0.0, "blockedBy": [String](), "activity": "running"]
                if named, let provider {
                    task["sandbox"] = id == "shop-boat" ? ["provider": provider, "stopped": true] : ["provider": provider]
                }
                return task
            }
            let json: [String: Any] = ["seq": 1, "links": [[String: Any]](), "tasks": tasks,
                                       "projects": [["id": "website", "name": "website", "repo": ["name": "website", "kind": "git"]],
                                                    ["id": "shop", "name": "shop", "repo": ["name": "shop", "kind": "git"]]]]
            return try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
        }
        func roster(_ board: PhoneBoard, inReach: Bool = true) -> PhoneSceneRoster {
            PhoneSceneRoster(board: board, presence: [], homeName: "Studio Mac", inReach: inReach, generation: 1, grouping: "computer")
        }
        let published = try board(named: true), older = try board(named: false)
        XCTAssertEqual(roster(published).computers.map(\.name), ["Studio Mac", "E2B", "boat.dev"])
        XCTAssertEqual(roster(older).computers.map(\.id), ["home"])

        let motion = PhoneSceneMotion()
        XCTAssertFalse(motion.frame(roster: roster(published), now: 0, settled: false).glyphs.contains(where: \.unknown))
        let lost = roster(published, inReach: false)
        let frozen = motion.frame(roster: lost, now: 1, settled: false), later = motion.frame(roster: lost, now: 2, settled: false)
        XCTAssertEqual(frozen.glyphs.count, 6)
        XCTAssertTrue(frozen.glyphs.allSatisfy(\.unknown))
        XCTAssertEqual(frozen.glyphs.map(\.point), later.glyphs.map(\.point))

        for (name, board) in [("published", published), ("older-computer", older)] {
            for theme in [ColorScheme.dark, .light] {
                let shown = roster(board), size = CGSize(width: shown.width, height: shown.height)
                let still = PhoneSceneMotion(), frame = still.frame(roster: shown, now: 0, settled: true), cache = CharacterPainter.Cache()
                try keep("cloud-groups-\(name)-\(theme == .dark ? "dark" : "light")", size: size, theme: theme, ZStack {
                    Canvas { context, _ in
                        PhoneCrewPainter.draw(frame, roster: shown, now: 0, still: true, in: &context, palette: cache.palette(context.environment))
                        var center = context; center.translateBy(x: shown.homeX - 140, y: shown.height / 2 - 140)
                        CharacterPainter.draw(.still(.idle, at: 0), in: &center, size: CGSize(width: 280, height: 280), cache: cache)
                    }
                    PhoneSceneControls(roster: shown, crew: still, state: .idle, observed: true, offset: .zero, scale: 1,
                                       preview: .constant(nil), computerPreview: .constant(nil), previewComputer: .constant(nil))
                })
            }
        }
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: "cloud-groups", deviceID: "cloud-groups", name: "Studio Mac"),
                                      phone: try PhoneIdentity.loadOrCreate())
        for (name, board, id, words) in [("e2b", published, "web-e2b", "in a sandbox at E2B"),
                                         ("boat-stopped", published, "shop-boat", "in a sandbox at boat.dev, stopped"),
                                         ("e2b-older-computer", older, "web-e2b", nil)] as [(String, PhoneBoard, String, String?)] {
            let task = try XCTUnwrap(board.tasks.first { $0.id == id })
            XCTAssertEqual(task.whereWords, words)
            for theme in [ColorScheme.dark, .light] {
                try keep("cloud-summary-\(name)-\(theme == .dark ? "dark" : "light")", size: CGSize(width: PhoneCrewSummary.hoverWidth, height: 260), theme: theme,
                         PhoneCrewSummary(session: session, task: task, tasks: board.tasks, preview: true).font(PhoneFont.body))
            }
        }
    }

    /// Keeps a picture of `content` as a window of its own shows it, controls and drawing together.
    @MainActor private func keep(_ name: String, size: CGSize, theme: ColorScheme, _ content: some View) throws {
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = theme == .dark ? .dark : .light
        window.rootViewController = UIHostingController(rootView: content.frame(width: size.width, height: size.height)
            .background(PhoneTheme.background).ignoresSafeArea().environment(\.colorScheme, theme))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        let picture = XCTAttachment(image: window.picture().image)
        picture.name = name; picture.lifetime = .keepAlways; add(picture)
    }

    /// docs/crew-orbits.md, "Grouping the crew": a program draws once, where its live parts run, as the desktop's
    /// routePrograms. The phone's focus moves north-pier's live part from its project's group to the first mate's ring,
    /// and its program moves with it instead of keeping a copy in the group it left.
    @MainActor func testAProgramDrawsOnceWhereItsLivePartsRunWhenTheFocusMovesThem() throws {
        func task(_ id: String, _ project: String, parent: String? = nil, program: Bool = false) -> [String: Any] {
            var task: [String: Any] = ["id": id, "key": id, "projectId": project, "kind": "work", "title": id, "status": "active",
                                       "createdAt": 0.0, "blockedBy": [String](), "activity": "running"]
            if let parent { task["parentId"] = parent }
            if program { task["program"] = true }
            return task
        }
        let json: [String: Any] = [
            "seq": 1, "links": [[String: Any]](),
            "projects": [["id": "north", "name": "north-pier", "repo": ["name": "north-pier", "kind": "git"]],
                         ["id": "south", "name": "south-pier", "repo": ["name": "south-pier", "kind": "git"]]],
            "tasks": [task("survey", "north", program: true), task("north-part", "north", parent: "survey"), task("south-crew", "south")],
        ]
        let board = try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
        let cache = PhoneSceneRoster.Cache()
        func drawnAt(focus: String?) -> [String] {
            cache.read(board: board, presence: [], homeName: "Mac", inReach: true, generation: 1, revision: 1, grouping: "project", focus: focus)
                .computers.filter { $0.programs.contains { $0.id == "survey" } }.map(\.id)
        }
        XCTAssertEqual(drawnAt(focus: nil), ["project:north"], "Two projects' crew and no focus: north-pier keeps its own group")
        XCTAssertEqual(drawnAt(focus: "north"), ["home"], "Focused on north-pier, its program sits with the first mate alone")
        XCTAssertEqual(drawnAt(focus: nil), ["project:north"], "At All projects it goes back to north-pier's group alone")
    }

    /// docs/crew-orbits.md, "Crew in cloud sandboxes": a program between stages keeps its ring in a provider's group while
    /// other crew hold it, and draws with the first mate once that group has gone. One program's boards in order, read
    /// beside the groups the desktop's own stage draws its ring in (scripts/generate-phone-scene.ts).
    @MainActor func testAProgramsRingStandsWhereTheDesktopDrawsItAsProvidersGroupsComeAndGo() throws {
        struct Member: Decodable { let id: String; let provider: String? }
        struct Stage: Decodable { let name: String; let crew: [Member]; let rings: [String] }
        struct Readings: Decodable { let stages: [Stage] }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "PhoneCrewGroups.generated", withExtension: "json"))
        let stages = try JSONDecoder().decode(Readings.self, from: Data(contentsOf: url)).stages
        XCTAssertFalse(stages.isEmpty)
        func task(_ id: String, provider: String? = nil, program: Bool = false) -> [String: Any] {
            var task: [String: Any] = ["id": id, "key": id, "projectId": "website", "kind": "work", "title": id, "status": "active",
                                       "createdAt": 0.0, "blockedBy": [String](), "activity": "running"]
            if id.hasPrefix("part-") { task["parentId"] = "program" }
            if let provider { task["sandbox"] = ["provider": provider] }
            if program { task["program"] = true }
            return task
        }
        let cache = PhoneSceneRoster.Cache()
        for (index, stage) in stages.enumerated() {
            let json: [String: Any] = [
                "seq": index + 1, "links": [[String: Any]](),
                "projects": [["id": "website", "name": "website", "repo": ["name": "website", "kind": "git"]]],
                "tasks": [task("program", program: true), task("crew")] + stage.crew.map { task($0.id, provider: $0.provider) },
            ]
            let board = try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
            let roster = cache.read(board: board, presence: [], homeName: "Mac", inReach: true, generation: 1, revision: index + 1)
            let rings = roster.computers.filter { $0.programs.contains { $0.id == "program" } }.map(\.id)
            XCTAssertEqual(rings.sorted(), stage.rings, stage.name)
        }
    }

    /// docs/crew-orbits.md, "Grouping the crew", as the desktop lists only the plan's groups: a program between stages
    /// keeps the group its parts last ran in, draws nothing while the focus makes that project the middle, and comes
    /// back to the group at All projects, never drawn alone in a group the plan does not have.
    @MainActor func testAProgramBetweenStagesDrawsNothingWhileItsGroupLeavesThePlan() throws {
        func task(_ id: String, _ project: String, parent: String? = nil, program: Bool = false) -> [String: Any] {
            var task: [String: Any] = ["id": id, "key": id, "projectId": project, "kind": "work", "title": id, "status": "active",
                                       "createdAt": 0.0, "blockedBy": [String](), "activity": "running"]
            if let parent { task["parentId"] = parent }
            if program { task["program"] = true }
            return task
        }
        func board(_ tasks: [[String: Any]], seq: Int) throws -> PhoneBoard {
            let json: [String: Any] = [
                "seq": seq, "links": [[String: Any]](), "tasks": tasks,
                "projects": [["id": "north", "name": "north-pier", "repo": ["name": "north-pier", "kind": "git"]],
                             ["id": "south", "name": "south-pier", "repo": ["name": "south-pier", "kind": "git"]]],
            ]
            return try JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let cache = PhoneSceneRoster.Cache()
        let running = try board([task("survey", "north", program: true), task("north-part", "north", parent: "survey"),
                                 task("north-crew", "north"), task("south-crew", "south")], seq: 1)
        let between = try board([task("survey", "north", program: true), task("north-crew", "north"), task("south-crew", "south")], seq: 2)
        func read(_ board: PhoneBoard, revision: Int, focus: String?) -> (groups: [String], program: [String]) {
            let roster = cache.read(board: board, presence: [], homeName: "Mac", inReach: true, generation: 1, revision: revision,
                                    grouping: "project", focus: focus)
            return (roster.computers.map(\.id), roster.computers.filter { $0.programs.contains { $0.id == "survey" } }.map(\.id))
        }
        XCTAssertEqual(read(running, revision: 1, focus: nil).program, ["project:north"])
        XCTAssertEqual(read(between, revision: 2, focus: nil).program, ["project:north"], "Between stages it keeps north-pier's group")
        let focused = read(between, revision: 2, focus: "north")
        XCTAssertEqual(focused.groups, ["home", "project:south"], "Focused on north-pier, no group is left for north-pier alone")
        XCTAssertEqual(focused.program, [], "Its group left the plan, so the program draws nothing, as on the desktop")
        XCTAssertEqual(read(between, revision: 2, focus: nil).program, ["project:north"], "At All projects it is back in north-pier's group")
    }
}
