import Foundation

/// The settings picked on a ready plan card's approval menu (docs/task-graph.md, "Settings picked at approval"), which
/// its press carries and every build it files takes. A setting left out stays as an approval with nothing picked.
public struct PhoneBuildPicks: Hashable, Sendable {
    public enum Priority: String, CaseIterable, Sendable { case urgent, high, low }
    public enum Merging: String, CaseIterable, Sendable { case own, asks }
    /// A 24-hour clock reading and the time zone it was picked in.
    public struct Start: Hashable, Sendable {
        public let time: String
        public let zone: String
        public init(time: String, zone: String) { self.time = time; self.zone = zone }
    }

    /// One pick on the menu; a nil value takes that setting back to usual, and `usual` takes back every one.
    public enum Change: Equatable, Sendable {
        case usual
        case computer(id: String?, name: String? = nil)
        case start(Start?)
        case model(key: String?, name: String? = nil)
        case priority(Priority?)
        case merging(Merging?)
    }

    /// The button the picks are for.
    public let actionID: String
    public private(set) var computer: String?
    public private(set) var start: Start?
    public private(set) var model: String?
    public private(set) var priority: Priority?
    public private(set) var merging: Merging?
    /// The names the line above the buttons shows, as they read when picked.
    private var computerName: String?
    private var modelName: String?

    private init(actionID: String) { self.actionID = actionID }

    /// The picks as the card's draft keeps them (`storedBuildSettingsSchema`); nil where nothing is picked.
    public init?(_ stored: PhoneJSON) {
        guard let actionID = stored["actionId"].text else { return nil }
        self.init(actionID: actionID)
        let settings = stored["settings"]
        computer = settings["computer"].text
        if let time = settings["start"]["time"].text, let zone = settings["start"]["zone"].text { start = Start(time: time, zone: zone) }
        model = settings["model"].text
        priority = settings["priority"].text.flatMap(Priority.init)
        merging = settings["merging"].text.flatMap(Merging.init)
        computerName = stored["names"]["computer"].text
        modelName = stored["names"]["model"].text
        if isEmpty { return nil }
    }

    private var isEmpty: Bool { computer == nil && start == nil && model == nil && priority == nil && merging == nil }

    /// The picks with one more pick on them; nil once none is left.
    public static func changed(_ held: PhoneBuildPicks?, actionID: String, _ change: Change) -> PhoneBuildPicks? {
        var picks = held ?? PhoneBuildPicks(actionID: actionID)
        switch change {
        case .usual: return nil
        case .computer(let id, let name): picks.computer = id; picks.computerName = id == nil ? nil : name
        case .start(let start): picks.start = start
        case .model(let key, let name): picks.model = key; picks.modelName = key == nil ? nil : name
        case .priority(let priority): picks.priority = priority
        case .merging(let merging): picks.merging = merging
        }
        return picks.isEmpty ? nil : picks
    }

    /// What the press carries as its `buildSettings`.
    public var sent: PhoneJSON {
        var fields: [String: PhoneJSON] = [:]
        if let computer { fields["computer"] = .string(computer) }
        if let start { fields["start"] = .object(["time": .string(start.time), "zone": .string(start.zone)]) }
        if let model { fields["model"] = .string(model) }
        if let priority { fields["priority"] = .string(priority.rawValue) }
        if let merging { fields["merging"] = .string(merging.rawValue) }
        return .object(fields)
    }

    public var stored: PhoneJSON {
        var names: [String: PhoneJSON] = [:]
        if let computerName { names["computer"] = .string(computerName) }
        if let modelName { names["model"] = .string(modelName) }
        var fields: [String: PhoneJSON] = ["actionId": .string(actionID), "settings": sent]
        if !names.isEmpty { fields["names"] = .object(names) }
        return .object(fields)
    }

    /// The picks as the line above the buttons names them, in the rows' order, each whole on its own.
    public var words: [String] {
        [computerShown, startShown.map { PhoneMessages.buildMenuStartsAt(time: $0) }, modelShown,
         priority.map(PhoneBuildMenu.lineWords), merging.map(PhoneBuildMenu.words)].compactMap { $0 }
    }

    var computerShown: String? { computer.map { PhoneBuildMenu.computerWords($0, computerName) } }
    var modelShown: String? { model.map { modelName ?? $0 } }
    var startShown: String? { start.map { PhoneFormats.clockReading($0.time) ?? $0.time } }
}

/// The settings menu on a ready plan card's approval as every phone view reads it: which button has one, the picks a
/// press carries, and the menu's rows from what the computer listed (`inf:cards:build-menu`), as the Mac's
/// `BuildSplit.tsx` builds them.
public enum PhoneBuildMenu {
    /// The time the Start row's picker opens at before one is picked.
    public static let firstTime = "03:00"

    /// Only the approval the computer marked (`hasBuildMenu`, src/shared/buildMenu.ts).
    public static func offers(_ action: PhoneJSON) -> Bool { action["builds"].flag }

    /// The picks the line shows and the button's press carries: those kept for that button, on a computer that reads them.
    public static func picks(_ kept: PhoneJSON?, for action: PhoneJSON, homeTakes: Bool) -> PhoneBuildPicks? {
        guard homeTakes, offers(action), let picks = kept.flatMap(PhoneBuildPicks.init), picks.actionID == action["id"].text else { return nil }
        return picks
    }

    /// A press's value with its picks.
    public static func carry(_ value: PhoneJSON, _ picks: PhoneBuildPicks?) -> PhoneJSON {
        guard let picks, case .object(var fields) = value else { return value }
        fields["buildSettings"] = picks.sent
        return .object(fields)
    }

    /// One thing a row can be set to.
    public struct Choice: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        /// A model's level, or the time picked.
        public var side: String?
        /// What the choice does, or why it cannot be picked.
        public var detail: String?
        public let chosen: Bool
        public var enabled = true
        public let does: Does
        public enum Does: Equatable, Sendable {
            case picks(PhoneBuildPicks.Change)
            /// Opens the system's time picker at a clock reading.
            case asksTime(String)
        }
    }

    /// A setting with its value now; its first choice is what an approval with nothing picked does.
    public struct Row: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        public let value: String
        public let picked: Bool
        public let choices: [Choice]
    }

    public enum Listing: Equatable, Sendable {
        case rows([Row])
        /// Nothing can be listed, and why.
        case unread(String)
    }

    /// A row with nothing to choose, such as Computer on the only one, is left out unless something is picked there.
    public static func listing(_ answer: PhoneJSON, picks: PhoneBuildPicks?) -> Listing {
        guard answer["ok"].flag else { return .unread(PhoneMessages.buildMenuNone()) }
        let computers = answer["computers"].list.compactMap { listed -> Choice? in
            guard let id = listed["id"].text else { return nil }
            let name = PhoneBuildMenu.computerWords(id, listed["name"].text)
            return Choice(id: "computer:\(id)", title: name, chosen: picks?.computer == id, does: .picks(.computer(id: id, name: name)))
        }
        let models = answer["models"].list.compactMap { listed -> Choice? in
            guard let key = listed["key"].text else { return nil }
            let name = listed["name"].text ?? key
            return Choice(id: "model:\(key)", title: name, side: listed["level"].text.flatMap(PhoneReviewModels.levelWords),
                          detail: listed["miss"].text.flatMap(PhoneReviewModels.missWords), chosen: picks?.model == key,
                          enabled: listed["miss"] == .null, does: .picks(.model(key: key, name: name)))
        }
        let time = Choice(id: "start:time", title: PhoneMessages.buildMenuStartTime(), side: picks?.startShown,
                          chosen: picks?.start != nil, does: .asksTime(picks?.start?.time ?? firstTime))
        var rows: [Row] = []
        if !computers.isEmpty || picks?.computer != nil {
            rows.append(row("computer", PhoneMessages.buildMenuComputer(), usually: PhoneMessages.buildMenuAutomatic(),
                            value: picks?.computerShown, back: .computer(id: nil), computers))
        }
        rows.append(row("start", PhoneMessages.buildMenuStart(), usually: PhoneMessages.buildMenuAsSoonAsItCan(),
                        value: picks?.startShown, back: .start(nil), [time]))
        rows.append(row("model", PhoneMessages.uiTaskFactsModel(), usually: PhoneMessages.buildMenuAutomatic(),
                        value: picks?.modelShown, back: .model(key: nil), models))
        rows.append(row("priority", PhoneMessages.uiTaskFactsPriority(), usually: PhoneMessages.uiTaskPriorityNormal(),
                        value: picks?.priority.map(words), back: .priority(nil), PhoneBuildPicks.Priority.allCases.map {
                            Choice(id: "priority:\($0.rawValue)", title: words($0), chosen: picks?.priority == $0, does: .picks(.priority($0)))
                        }))
        if answer["merging"].flag || picks?.merging != nil {
            rows.append(row("merging", PhoneMessages.buildMenuMerging(), usually: PhoneMessages.buildMenuAsProject(),
                            value: picks?.merging.map(words), back: .merging(nil), PhoneBuildPicks.Merging.allCases.map {
                                Choice(id: "merging:\($0.rawValue)", title: words($0), detail: detail($0),
                                       chosen: picks?.merging == $0, does: .picks(.merging($0)))
                            }))
        }
        return .rows(rows)
    }

    private static func row(_ id: String, _ title: String, usually: String, value: String?, back: PhoneBuildPicks.Change,
                            _ choices: [Choice]) -> Row {
        Row(id: id, title: title, value: value ?? usually, picked: value != nil,
            choices: [Choice(id: "\(id):usual", title: usually, chosen: value == nil, does: .picks(back))] + choices)
    }

    /// A place the Computer row lists, in the phone's language where the app itself names it: the computer sends Cloud sandbox
    /// (`CLOUD`, src/shared/runsIn.ts) in its own language, and a draft keeps the name another screen wrote.
    static func computerWords(_ id: String, _ name: String?) -> String {
        id == "cloud" ? PhoneMessages.recordRunsOnCloud() : name ?? id
    }

    private static func words(_ priority: PhoneBuildPicks.Priority) -> String {
        switch priority {
        case .urgent: PhoneMessages.uiTaskPriorityUrgent()
        case .high: PhoneMessages.uiTaskPriorityHigh()
        case .low: PhoneMessages.uiTaskPriorityLow()
        }
    }

    /// The line names the setting too, where the row's own title does in the menu.
    static func lineWords(_ priority: PhoneBuildPicks.Priority) -> String {
        switch priority {
        case .urgent: PhoneMessages.uiTaskPriorityUrgent()
        case .high: PhoneMessages.buildMenuHighPriority()
        case .low: PhoneMessages.buildMenuLowPriority()
        }
    }

    static func words(_ merging: PhoneBuildPicks.Merging) -> String {
        switch merging {
        case .own: PhoneMessages.recordMergingOnItsOwn()
        case .asks: PhoneMessages.recordMergingAsksFirst()
        }
    }

    private static func detail(_ merging: PhoneBuildPicks.Merging) -> String {
        switch merging {
        case .own: PhoneMessages.buildMenuMergesOnItsOwnDetail()
        case .asks: PhoneMessages.buildMenuAsksFirstDetail()
        }
    }
}
