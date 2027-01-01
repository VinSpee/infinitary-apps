import Foundation
import Testing
@testable import InfinitaryKit

/// INF-14053's plan, the captain's "make this setting per-device, so different devices can render different grouping":
/// this device keeps its own Group crew animation, and one that has not chosen draws the computer's choice.
@Suite struct PhoneCrewGroupingTests {
    @Test func savesEachChoiceOnThisDeviceOnly() {
        let suite = "PhoneCrewGroupingTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(PhoneCrewGrouping.saved(in: defaults) == nil)
        for grouping in ["none", "project", "computer"] {
            PhoneCrewGrouping.save(grouping, in: defaults)
            #expect(PhoneCrewGrouping.saved(in: defaults) == grouping)
        }
        // A value a later version saved and this one does not know reads as no choice yet.
        defaults.set("by-team", forKey: "phone-crew-grouping")
        #expect(PhoneCrewGrouping.saved(in: defaults) == nil)
    }

    /// The plan: a device with no saved choice takes the computer's choice once, and a later computer change never
    /// overrides the device's own.
    @Test func takesTheComputersChoiceOnceAndKeepsItsOwnAfter() {
        let suite = "PhoneCrewGroupingTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(PhoneCrewGrouping.seed(heard: nil, in: defaults) == nil)
        #expect(PhoneCrewGrouping.seed(heard: "by-team", in: defaults) == nil)
        #expect(PhoneCrewGrouping.saved(in: defaults) == nil)
        #expect(PhoneCrewGrouping.seed(heard: "project", in: defaults) == "project")
        #expect(PhoneCrewGrouping.saved(in: defaults) == "project")
        #expect(PhoneCrewGrouping.seed(heard: "none", in: defaults) == "project")
        PhoneCrewGrouping.save("computer", in: defaults)
        #expect(PhoneCrewGrouping.seed(heard: "project", in: defaults) == "computer")
        #expect(PhoneCrewGrouping.saved(in: defaults) == "computer")
    }

    @Test func drawsThisDevicesChoiceOverTheComputersAndByComputerWhereTheComputerCannotGroup() {
        #expect(PhoneCrewGrouping.drawn(saved: "none", heard: "project", homeGroupsCrew: true) == "none")
        #expect(PhoneCrewGrouping.drawn(saved: nil, heard: "project", homeGroupsCrew: true) == "project")
        #expect(PhoneCrewGrouping.drawn(saved: nil, heard: nil, homeGroupsCrew: true) == "computer")
        #expect(PhoneCrewGrouping.drawn(saved: "none", heard: nil, homeGroupsCrew: false) == "computer")
    }

    /// The approved plan for the cloud sandbox providers' groups (INF-24136): "Group crew animation also shows in Settings
    /// when cloud sandboxes are in use", for someone with one computer and one project. A provider this app does not know
    /// draws no group, so it offers no choice.
    @Test func offersTheChoiceOnceCrewWorkInACloudSandbox() throws {
        func offered(_ sandbox: [String: Any]?) throws -> Bool {
            var row: [String: Any] = ["id": "t-1", "key": "WEB-1", "projectId": "website", "kind": "work", "title": "Fix typos",
                                      "status": "active", "createdAt": 1_793_000_000_000, "blockedBy": [String]()]
            row["sandbox"] = sandbox
            let task = try JSONDecoder().decode(PhoneTask.self, from: JSONSerialization.data(withJSONObject: row))
            return PhoneCrewGrouping.offered(drawn: "computer", ownProjects: 1, otherComputers: false, tasks: [task])
        }
        #expect(try offered(["provider": "e2b"]))
        #expect(try offered(["provider": "boat", "stopped": true]))
        #expect(try !offered(["provider": "a-later-provider"]))
        #expect(try !offered(nil))
    }
}
