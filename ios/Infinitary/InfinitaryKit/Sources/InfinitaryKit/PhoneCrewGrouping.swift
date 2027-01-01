import Foundation

/// INF-14053's plan: Group crew animation on this device, under Settings → Appearance beside its Theme, saved here and
/// never sent to the computer (docs/ios.md, "Grouping the crew"). Nothing saved means this device has not chosen yet,
/// so it starts from the computer's own choice, once.
public enum PhoneCrewGrouping {
    static let key = "phone-crew-grouping"
    /// Each choice in the order Settings lists them, as the computer names them.
    public static let choices = ["computer", "project", "none"]

    /// This device's choice, or nil while it has none; a value this version does not know is none.
    public static func saved(in defaults: UserDefaults = .standard) -> String? {
        defaults.string(forKey: key).flatMap { choices.contains($0) ? $0 : nil }
    }

    public static func save(_ grouping: String, in defaults: UserDefaults = .standard) {
        guard choices.contains(grouping) else { return }
        defaults.set(grouping, forKey: key)
    }

    /// The choice this device keeps once it hears the computer's: its own saved choice stays whatever it hears, and with
    /// none, a choice this version knows becomes this device's own, saved. Nil while neither is known.
    public static func seed(heard: String?, in defaults: UserDefaults = .standard) -> String? {
        if let own = saved(in: defaults) { return own }
        guard let heard, choices.contains(heard) else { return nil }
        save(heard, in: defaults)
        return heard
    }

    /// What the crew scene draws: this device's choice, else the computer's as heard, else by computer. A computer
    /// without `crew-grouping` offers no choice, so its crew sit by computer.
    public static func drawn(saved: String?, heard: String?, homeGroupsCrew: Bool) -> String {
        guard homeGroupsCrew else { return "computer" }
        return saved ?? heard ?? "computer"
    }

    /// Whether Settings offers the choice, as the desktop's `useCrewGroupingShown`: grouping matters to someone with two
    /// projects of their own, a second computer that runs work or crew in cloud sandboxes, and any other choice than By
    /// computer stays shown so it can be undone.
    public static func offered(drawn: String, ownProjects: Int, otherComputers: Bool, tasks: [PhoneTask]) -> Bool {
        drawn != "computer" || ownProjects >= 2 || otherComputers || tasks.contains { $0.sandbox?.name != nil }
    }
}
