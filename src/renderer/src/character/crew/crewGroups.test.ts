import type { CloudProvider } from "@shared/cloudSandboxes";
import type { DeviceView } from "@shared/devices";
import type { FmEvent } from "@shared/events";
import { describe, expect, it } from "vitest";
import { pickFrom, seededRandom } from "../../../../../tests/helpers/seededRandom";
import { ComputerOrbits, HOME_COMPUTER } from "./computers";
import {
  builtInProject,
  type CrewGroupingInput,
  type GroupProject,
  groupOf,
  groupPlanOf,
} from "./crewGroups";
import { applyCrewEvent } from "./crewSignal";
import { lightFrame, OUT_OF_FOCUS_LIGHT, restedLight } from "./focusLight";
import type { OrbitFrame } from "./orbit";

// Grouping the crew animation (docs/crew-orbits.md, "Grouping the crew"), as
// the captain approved it on INF-6955: the middle ring holds the only project
// of their own with crew, else the focused one; "the default built-in
// projects should always stay with first mate"; an away computer's crew keep
// its frozen group. INF-14053 adds "no grouping (everything grouped under the
// default first mate cluster)", where an away computer's crew keep their own
// dimmed group (the captain's answer A on its plan).

const PROJECTS: GroupProject[] = [
  { id: "scratch", name: "Scratch", builtIn: true },
  { id: "workspace", name: "Workspace", builtIn: true },
  { id: "website", name: "website", builtIn: false },
  { id: "shop", name: "shop", builtIn: false },
];
const PROJECT_OF: Record<string, string> = {
  "web-home": "website",
  "web-studio": "website",
  "shop-home": "shop",
  "shop-studio": "shop",
  "scratch-studio": "scratch",
  "workspace-home": "workspace",
  "web-away": "website",
};
const input = (focus: string | null = null): CrewGroupingInput => ({
  grouping: "project",
  projects: PROJECTS,
  projectOf: (id) => PROJECT_OF[id],
  focus,
});
const crewAt = (id: string) => ({
  id,
  computer: id.endsWith("-home") ? HOME_COMPUTER : id.endsWith("-studio") ? "studio" : "away-mac",
  away: id.endsWith("-away"),
});
const groupsOf = (focus: string | null, ids: string[]) => {
  const crew = ids.map(crewAt);
  const plan = groupPlanOf(input(focus), crew);
  if (!plan) throw new Error("Expected a plan");
  return {
    plan,
    groups: Object.fromEntries(crew.map((cm) => [cm.id, groupOf(plan, input(focus), cm)])),
  };
};

describe("the group rule", () => {
  it("names Scratch and the app's own workspace built in, as the project pill does", () => {
    expect(builtInProject({ repo: null })).toBe(true);
    expect(builtInProject({ repo: { kind: "personal" } })).toBe(true);
    expect(builtInProject({ repo: { kind: "project" } })).toBe(false);
    expect(builtInProject({ repo: {} })).toBe(false);
  });

  it("groups by computer while the switch is off", () => {
    expect(groupPlanOf({ ...input(), grouping: "computer" }, [crewAt("web-home")])).toBeNull();
  });

  it("seats the only project of the person's own with crew, and the built-in ones, with the first mate", () => {
    const { plan, groups } = groupsOf(null, [
      "web-home",
      "web-studio",
      "scratch-studio",
      "workspace-home",
    ]);
    expect(plan).toEqual({ none: false, middle: "website", groups: [] });
    expect(new Set(Object.values(groups))).toEqual(new Set([HOME_COMPUTER]));
  });

  it("gives each of two projects a group in the board's order, with nothing focused", () => {
    const { plan, groups } = groupsOf(null, ["shop-home", "web-studio", "scratch-studio"]);
    expect(plan).toEqual({
      none: false,
      middle: null,
      groups: [
        { id: "project:website", name: "website" },
        { id: "project:shop", name: "shop" },
      ],
    });
    expect(groups).toEqual({
      "shop-home": "project:shop",
      "web-studio": "project:website",
      "scratch-studio": HOME_COMPUTER,
    });
  });

  it("seats the focused project with the first mate, but never a built-in one", () => {
    expect(groupsOf("shop", ["web-home", "shop-studio"]).groups).toEqual({
      "web-home": "project:website",
      "shop-studio": HOME_COMPUTER,
    });
    expect(groupsOf("scratch", ["web-home", "shop-studio"]).plan.middle).toBeNull();
  });

  it("keeps an away computer's crew in that computer's group", () => {
    const { groups } = groupsOf(null, ["web-home", "shop-studio", "web-away"]);
    expect(groups["web-away"]).toBe("away-mac");
  });

  // A crewmate's spawn reaches the stage before its board row, so a start
  // must not regroup everyone else.
  it("keeps a crewmate whose project the board does not name yet in its computer's group, and the others in theirs", () => {
    const starting = {
      ...input(),
      projectOf: (id: string) => (id === "shop-studio" ? undefined : PROJECT_OF[id]),
    };
    const crew = [crewAt("web-home"), crewAt("shop-home"), crewAt("shop-studio")];
    const plan = groupPlanOf(starting, crew);
    if (!plan) throw new Error("Expected a plan");
    expect(crew.map((cm) => groupOf(plan, starting, cm))).toEqual([
      "project:website",
      "project:shop",
      "studio",
    ]);
  });

  it("groups by computer while the board names no projects", () => {
    expect(groupPlanOf({ ...input(), projects: [] }, [crewAt("web-home")])).toBeNull();
  });

  it("seats every crewmate in reach with the first mate under No grouping, whatever its project or computer", () => {
    const none = { ...input("shop"), grouping: "none" as const };
    const crew = ["web-home", "web-studio", "shop-studio", "scratch-studio", "unnamed-studio"].map(
      crewAt,
    );
    const plan = groupPlanOf(none, crew);
    expect(plan).toEqual({ none: true, middle: null, groups: [] });
    if (!plan) throw new Error("Expected a plan");
    expect(crew.map((cm) => groupOf(plan, none, cm))).toEqual([
      "home",
      "home",
      "home",
      "home",
      "home",
    ]);
  });

  it("settles No grouping before the board names any project", () => {
    expect(
      groupPlanOf({ ...input(), grouping: "none", projects: [] }, [crewAt("web-studio")]),
    ).toEqual({ none: true, middle: null, groups: [] });
  });

  it("keeps an away computer's crew in that computer's group under No grouping", () => {
    const none = { ...input(), grouping: "none" as const };
    const plan = groupPlanOf(none, [crewAt("web-home"), crewAt("web-away")]);
    if (!plan) throw new Error("Expected a plan");
    expect(groupOf(plan, none, crewAt("web-away"))).toBe("away-mac");
  });
});

const device = (id: string, patch: Partial<DeviceView> = {}): DeviceView => ({
  id,
  kind: "work",
  name: `Computer ${id}`,
  pairedAt: id === "studio" ? 1 : 2,
  inReach: true,
  ...patch,
});
function stage(ids: string[], focus: string | null = null, grouping = input(focus)) {
  const model = new ComputerOrbits(0);
  model.configure([device("studio"), device("away-mac", { inReach: false })]);
  for (const id of ids) {
    const at = crewAt(id).computer;
    model.setPlacement(id, at === HOME_COMPUTER ? null : at);
    model.spawn(id, "working", 0, true, "high");
  }
  model.settleBootRoster(0);
  model.setGrouping(grouping);
  return model;
}
// A stage on one ring draws its frame unclustered, naming no computer for
// anyone, which is the first mate's ring; a crewmate missing from the frame
// reads "not drawn", never that ring.
const drawnIn = (frame: OrbitFrame, id: string) => {
  const crewmate = frame.crew.find((c) => c.id === id);
  return crewmate ? (crewmate.computerId ?? HOME_COMPUTER) : "not drawn";
};
const clusterOf = (model: ComputerOrbits, id: string) => drawnIn(model.update(0, true), id);

describe("the stage grouped by project", () => {
  it("draws one project's crew from two computers in one group named for the project", () => {
    const model = stage(["web-home", "web-studio", "shop-home"]);
    expect(clusterOf(model, "web-home")).toBe("project:website");
    expect(clusterOf(model, "web-studio")).toBe("project:website");
    expect(clusterOf(model, "shop-home")).toBe("project:shop");
    expect(model.clusters().map((c) => [c.id, c.name])).toEqual([
      [HOME_COMPUTER, ""],
      ["project:website", "website"],
      ["project:shop", "shop"],
    ]);
  });

  // The captain's answer on the review of INF-6955's build: the first mate's
  // ring is named for the project sitting there, else it has no name.
  it("names the first mate's ring for the middle project sitting there, and leaves it unnamed with none", () => {
    const labels = (model: ComputerOrbits) => {
      model.update(0, true);
      return model.labeled().map((c) => [c.id, c.name]);
    };
    const focused = stage(["web-home", "shop-studio", "scratch-studio"], "shop");
    expect(labels(focused)).toEqual([
      [HOME_COMPUTER, "shop"],
      ["project:website", "website"],
    ]);
    const none = stage(["web-home", "shop-studio", "scratch-studio"]);
    expect(labels(none)).toEqual([
      ["project:website", "website"],
      ["project:shop", "shop"],
    ]);
    const empty = stage(["web-home", "scratch-studio"], "shop");
    expect(labels(empty)).toEqual([]);
    // The focused project is the middle one while two others have crew, but
    // none of its own crew are on the stage, so nothing of it sits in the ring.
    const docs = { id: "docs", name: "docs", builtIn: false };
    const unseated = stage(["web-home", "shop-studio", "scratch-studio"], null, {
      ...input("docs"),
      projects: [...PROJECTS, docs],
    });
    expect(labels(unseated)).toEqual([
      ["project:website", "website"],
      ["project:shop", "shop"],
    ]);
  });

  it("keeps an away computer's frozen group beside the project groups", () => {
    const model = stage(["web-home", "shop-studio", "web-away"]);
    const away = model.clusters().find((c) => c.id === "away-mac");
    expect(away).toMatchObject({ name: "Computer away-mac", reachable: false });
    expect(clusterOf(model, "web-away")).toBe("away-mac");
  });

  it("keeps a starting crewmate on its computer's group until the board names its project", () => {
    const starting = {
      ...input(),
      projectOf: (id: string) => (id === "shop-studio" ? undefined : PROJECT_OF[id]),
    };
    const model = stage(["web-home", "shop-home", "shop-studio"], null, starting);
    expect(clusterOf(model, "web-home")).toBe("project:website");
    expect(clusterOf(model, "shop-studio")).toBe("studio");
    expect(model.clusters().map((c) => c.id)).toEqual([
      HOME_COMPUTER,
      "project:website",
      "project:shop",
      "studio",
    ]);
    model.setGrouping(input());
    expect(clusterOf(model, "shop-studio")).toBe("project:shop");
  });

  // The captain's report (INF-7762): grouped by project, a new crewmate
  // seemed to start for a split second and vanish, shifting the whole stage.
  // Its start's change reaches the stage before the board names its project.
  it.each([
    {
      roster: ["web-home", "shop-home"],
      seat: "project:website",
      groups: ["project:website", "project:shop"],
    },
    { roster: ["web-home"], seat: HOME_COMPUTER, groups: [] },
  ])(
    "seats a starting crewmate in its project's group from its start's change, before the board names it ($seat)",
    ({ roster, seat, groups }) => {
      const model = stage(roster, null, {
        ...input(),
        projectOf: (id) => (id === "web-studio" ? undefined : PROJECT_OF[id]),
      });
      model.update(0, true);
      const start: FmEvent = {
        type: "task_changed",
        taskId: "web-studio",
        key: "WEB-2",
        kind: "work",
        status: "active",
        from: null,
        activity: "starting",
        tier: null,
        reviewOf: null,
        executionDeviceId: "studio",
        projectId: "website",
        closedReason: null,
        seq: 2,
      };
      applyCrewEvent(model, start, 16);
      for (let now = 16; now < 400; now += 16) {
        expect(model.update(now).crew.some((c) => c.id === "web-studio")).toBe(true);
        expect(model.groupOf("web-studio")).toBe(seat);
        expect(model.clusters().map((c) => c.id)).toEqual(
          groups.length ? [HOME_COMPUTER, ...groups] : [],
        );
      }
    },
  );

  it("draws one project's crew on the first mate's own ring alone, as a stage of one computer", () => {
    const model = stage(["web-home", "web-studio"]);
    expect(model.multiple).toBe(false);
    expect(model.clusters()).toEqual([]);
    expect(model.groupOf("web-studio")).toBe(HOME_COMPUTER);
  });

  it("draws a program whose parts run on two computers once, in its project's group", () => {
    const model = stage(["web-home", "web-studio", "shop-home"]);
    const parts = ["web-home", "web-studio"].map((id) => ({ id, state: "live" as const }));
    model.setPrograms([{ id: "program", state: "live", parts }], 0);
    expect(model.update(0, true).programs.filter((p) => p.id === "program")).toHaveLength(1);
    model.setGrouping(null);
    expect(model.update(0, true).programs.filter((p) => p.id === "program")).toHaveLength(2);
  });

  // The approved plan keeps the fall home's path and trip, so the cue must
  // reach the first mate once it lands.
  it("keeps a project group on the stage until its last crewmate's fall home lands", () => {
    const model = stage(["web-home", "shop-home", "shop-studio"]);
    model.update(0);
    model.takeCues();
    model.leave("web-home", "home", 16);
    expect(model.clusters().some((c) => c.id === "project:website")).toBe(true);
    const cues = [];
    for (let now = 32; now < 2000; now += 16) {
      model.update(now);
      cues.push(...model.takeCues());
    }
    expect(model.has("web-home")).toBe(false);
    expect(cues).toContainEqual({ kind: "receive" });
  });

  // The approved plan: "The spark and the fall home keep the remote path and
  // trip". A closing task's board row goes before its leave arrives.
  it("keeps a crewmate in its project group when the board stops naming it, so it falls home from there", () => {
    const model = stage(["web-home", "shop-home", "shop-studio"]);
    model.update(0);
    model.takeCues();
    model.setGrouping({
      ...input(),
      projectOf: (id) => (id === "web-home" ? undefined : PROJECT_OF[id]),
    });
    expect(clusterOf(model, "web-home")).toBe("project:website");
    model.leave("web-home", "home", 16);
    expect(model.clusters().some((c) => c.id === "project:website")).toBe(true);
    const cues = [];
    for (let now = 32; now < 2000; now += 16) {
      model.update(now);
      cues.push(...model.takeCues());
    }
    expect(model.has("web-home")).toBe(false);
    expect(cues).toContainEqual({ kind: "receive" });
  });

  // A start's spawn can reach the stage before its placement and its board
  // row: a crewmate the board never named follows its placement to its
  // computer's group.
  it("moves a crewmate the board has not named yet to its computer's group when its placement arrives", () => {
    const model = stage(["web-home", "shop-home"]);
    model.setGrouping({
      ...input(),
      projectOf: (id) => (id === "web-studio" ? undefined : PROJECT_OF[id]),
    });
    model.spawn("web-studio", "working", 0, false, "high");
    expect(model.isHome("web-studio")).toBe(true);
    model.setPlacement("web-studio", "studio");
    expect(clusterOf(model, "web-studio")).toBe("studio");
  });

  // The same plan sentence for the first mate's ring: a built-in project's
  // crewmate and the focused middle project's, both on another computer.
  it.each(["scratch-studio", "web-studio"])(
    "keeps %s on the first mate's ring when the board stops naming it, so it falls home from there",
    (closing) => {
      const model = stage(["scratch-studio", "web-studio", "web-home", "shop-home"], "website");
      model.update(0);
      model.takeCues();
      expect(clusterOf(model, closing)).toBe(HOME_COMPUTER);
      model.setGrouping({
        ...input("website"),
        projectOf: (id) => (id === closing ? undefined : PROJECT_OF[id]),
      });
      expect(clusterOf(model, closing)).toBe(HOME_COMPUTER);
      model.leave(closing, "home", 16);
      expect(model.clusters().some((c) => c.id === "studio")).toBe(false);
      const cues = [];
      for (let now = 32; now < 2000; now += 16) {
        model.update(now);
        cues.push(...model.takeCues());
      }
      expect(model.has(closing)).toBe(false);
      expect(cues).toContainEqual({ kind: "receive" });
    },
  );

  // The captain's report on INF-7599: after picking a project, crew waiting on
  // checks or the batch glowed as working until each task next changed.
  it("keeps each moved crewmate's wait when picking a project moves it to the first mate's ring", () => {
    const model = stage(["web-home", "web-studio", "shop-home"]);
    model.setWait("web-home", "checks");
    model.setWait("web-studio", "batch");
    const look = (id: string) => {
      const c = model.update(0, true).crew.find((each) => each.id === id);
      return { group: c?.computerId, work: c?.work, wait: c?.wait, batch: c?.batch === true };
    };
    expect(look("web-home")).toEqual({ group: "project:website", work: 0, wait: 1, batch: false });
    expect(look("web-studio")).toEqual({ group: "project:website", work: 0, wait: 1, batch: true });
    model.setGrouping(input("website"));
    expect(look("web-home")).toEqual({ group: HOME_COMPUTER, work: 0, wait: 1, batch: false });
    expect(look("web-studio")).toEqual({ group: HOME_COMPUTER, work: 0, wait: 1, batch: true });
  });

  it("goes back to each computer's group when the switch turns off", () => {
    const model = stage(["web-home", "web-studio", "shop-home"]);
    model.setGrouping(null);
    expect(clusterOf(model, "web-studio")).toBe("studio");
    expect(clusterOf(model, "web-home")).toBe(HOME_COMPUTER);
  });

  it("lights the rested crewmate's computer's crew across every group", () => {
    const model = stage(["web-home", "shop-home", "web-studio"]);
    const frame = model.update(0, true);
    const lit = lightFrame(
      frame,
      restedLight({ project: null, projectOf: (id) => PROJECT_OF[id] }, "web-studio", (id) =>
        model.computerOf(id),
      ),
      new Map(),
      0,
      0,
    );
    const alpha = (f: typeof frame, id: string) =>
      f.crew.find((c) => c.id === id)?.alpha ?? Number.NaN;
    expect(alpha(lit, "web-studio")).toBe(alpha(frame, "web-studio"));
    expect(alpha(lit, "web-home")).toBeCloseTo(alpha(frame, "web-home") * OUT_OF_FOCUS_LIGHT);
    expect(alpha(lit, "shop-home")).toBeCloseTo(alpha(frame, "shop-home") * OUT_OF_FOCUS_LIGHT);
  });
});

describe("the stage with No grouping", () => {
  const none = (focus: string | null = null) => ({ ...input(focus), grouping: "none" as const });

  it("draws every in-reach crewmate on the first mate's one unnamed ring", () => {
    const model = stage(
      ["web-home", "web-studio", "shop-studio", "scratch-studio"],
      "shop",
      none("shop"),
    );
    for (const id of ["web-home", "web-studio", "shop-studio", "scratch-studio"])
      expect(clusterOf(model, id)).toBe(HOME_COMPUTER);
    expect(model.byProject).toBe(false);
    expect(model.multiple).toBe(false);
    expect(model.clusters()).toEqual([]);
  });

  it("keeps an away computer's crew in its own dimmed group beside the first mate's ring", () => {
    const model = stage(["web-home", "shop-studio", "web-away"], null, none());
    expect(clusterOf(model, "shop-studio")).toBe(HOME_COMPUTER);
    expect(clusterOf(model, "web-away")).toBe("away-mac");
    expect(model.clusters().map((c) => [c.id, c.name, c.reachable])).toEqual([
      [HOME_COMPUTER, "", true],
      ["away-mac", "Computer away-mac", false],
    ]);
  });

  it("goes back to each computer's group when By computer is picked again", () => {
    const model = stage(["web-home", "web-studio"], null, none());
    expect(clusterOf(model, "web-studio")).toBe(HOME_COMPUTER);
    model.setGrouping(null);
    expect(clusterOf(model, "web-studio")).toBe("studio");
  });
});

// Formal verification of the captain's rule on INF-14053, "no grouping
// (everything grouped under the default first mate cluster)", with their
// answer A for away computers: under No grouping, every crewmate whose
// computer is in reach sits on the first mate's ring and every crewmate of an
// away computer sits in that computer's group, whatever the roster, projects,
// focus or computers. Each case runs on the real stage; the expected group is
// read from the case's own devices, never from the rule under test.
describe("No grouping's rule over generated rosters", () => {
  const SEED = 14053;
  const CASES = 400;
  const COMPUTERS = [HOME_COMPUTER, "studio", "lab", "attic", "gone"];

  it(`seats each crewmate as the rule says in ${CASES} generated cases (seed ${SEED})`, () => {
    const next = seededRandom(SEED);
    for (let n = 0; n < CASES; n += 1) {
      // Each case varies which computers are paired and in reach, whether one
      // was removed, how many crew there are and where each runs, the board's
      // projects (built in, the person's own, or unnamed) and the focus.
      const paired = ["studio", "lab", "attic"].filter(() => next() < 0.8);
      const devices = paired.map((id) => device(id, { inReach: next() < 0.6 }));
      const reach = new Map(devices.map((d) => [d.id, d.inReach === true]));
      const projects = PROJECTS.filter(() => next() < 0.7);
      const size = Math.floor(next() * 9);
      const roster = Array.from({ length: size }, (_, i) => ({
        id: `crew-${n}-${i}`,
        computer: pickFrom(next, COMPUTERS),
        project: pickFrom(next, [...PROJECTS.map((p) => p.id), "unnamed"]),
      }));
      const focus = next() < 0.5 ? null : pickFrom(next, PROJECTS).id;
      const grouping: CrewGroupingInput = {
        grouping: "none",
        projects,
        projectOf: (id) => roster.find((cm) => cm.id === id)?.project,
        focus,
      };
      const model = new ComputerOrbits(0);
      model.configure(devices);
      for (const cm of roster) {
        model.setPlacement(cm.id, cm.computer === HOME_COMPUTER ? null : cm.computer);
        model.spawn(cm.id, "working", 0, true, "high");
      }
      model.settleBootRoster(0);
      model.setGrouping(grouping);
      const frame = model.update(0, true);
      for (const cm of roster) {
        const inReach = cm.computer === HOME_COMPUTER || reach.get(cm.computer) === true;
        const expected = inReach ? HOME_COMPUTER : cm.computer;
        const context = { case: n, crewmate: cm, devices, projects, focus };
        expect({ ...context, group: model.groupOf(cm.id) }).toEqual({
          ...context,
          group: expected,
        });
        expect({ ...context, drawn: drawnIn(frame, cm.id) }).toEqual({
          ...context,
          drawn: expected,
        });
      }
      expect(model.byProject).toBe(false);
    }
  });
});

/** The accounts a person may add, two of them at one provider, and the group each provider's crew sits in. */
const ACCOUNTS: Record<string, { provider: CloudProvider; group: string }> = {
  e2b: { provider: "e2b", group: "cloud:e2b" },
  "e2b-2": { provider: "e2b", group: "cloud:e2b" },
  boat: { provider: "boat", group: "cloud:boat" },
  agent37: { provider: "agent37", group: "cloud:agent37" },
};
/** The names the captain asked the groups to carry, in the order Settings lists the providers. */
const PROVIDER_NAMES = [
  ["cloud:e2b", "E2B"],
  ["cloud:boat", "boat.dev"],
  ["cloud:agent37", "Agent37"],
] as const;

type Placed = { id: string; computer: string; account: string | null; project: string };
const deviceIdOf = (computer: string) => (computer === HOME_COMPUTER ? null : computer);
/** A crewmate's own change, as the first mate's computer sends it when its place is set or moves. */
const placedEvent = ({ id, computer, account }: Placed): FmEvent => ({
  type: "task_changed",
  taskId: id,
  key: id.toUpperCase(),
  kind: "work",
  status: "active",
  from: "active",
  activity: "running",
  tier: null,
  reviewOf: null,
  executionDeviceId: deviceIdOf(computer),
  sandbox: account ? { provider: ACCOUNTS[account]?.provider ?? "" } : null,
  closedReason: null,
  seq: 1,
});
const stageOf = (roster: Placed[], devices: DeviceView[], grouping: CrewGroupingInput) => {
  const model = new ComputerOrbits(0);
  model.configure(devices);
  for (const cm of roster) {
    applyCrewEvent(model, placedEvent(cm), 0);
    model.spawn(cm.id, "working", 0, true, "high");
  }
  model.settleBootRoster(0);
  model.setGrouping(grouping);
  return model;
};

// Formal verification of the captain's words on INF-24136, "it should name
// the sandbox provider, and group by the provider when there are multiple":
// by computer, a crewmate sits in a provider's group exactly when its task
// runs in a sandbox at that provider; and, from the same approved plan, by
// project or with no grouping its seat never depends on the sandbox once its
// project is named. The expected seats are read from each case's own roster.
describe("the cloud sandbox providers' rules over generated rosters", () => {
  const SEED = 24153;
  const CASES = 400;
  const COMPUTERS = [HOME_COMPUTER, "studio", "lab"];

  it(`seats each crewmate as the rules say, before and after moves, in ${CASES} generated cases (seed ${SEED})`, () => {
    const next = seededRandom(SEED);
    const providersSeen = new Set<number>();
    for (let n = 0; n < CASES; n += 1) {
      // Each case varies the accounts in use (one to three providers, two
      // accounts at one), the computers in reach, how many crew there are, where
      // each runs and which move, the projects named, and the focus.
      const accounts = Object.keys(ACCOUNTS).filter(() => next() < 0.6);
      const devices = ["studio", "lab"].map((id) => device(id, { inReach: next() < 0.7 }));
      const reach = new Map(devices.map((d) => [d.id, d.inReach === true]));
      const placeOf = () => {
        const account = accounts.length > 0 && next() < 0.6 ? pickFrom(next, accounts) : null;
        return { account, computer: account ? HOME_COMPUTER : pickFrom(next, COMPUTERS) };
      };
      const roster: Placed[] = Array.from({ length: Math.floor(next() * 9) }, (_, i) => ({
        id: `crew-${n}-${i}`,
        project: pickFrom(next, [...PROJECTS.map((p) => p.id), "unnamed"]),
        ...placeOf(),
      }));
      const moved = roster.map((cm) => (next() < 0.4 ? { ...cm, ...placeOf() } : cm));
      const focus = next() < 0.5 ? null : pickFrom(next, PROJECTS).id;
      const by = (grouping: CrewGroupingInput["grouping"]): CrewGroupingInput => ({
        grouping,
        projects: PROJECTS,
        projectOf: (id) => {
          const project = roster.find((cm) => cm.id === id)?.project;
          return project === "unnamed" ? undefined : project;
        },
        focus,
      });

      const computer = stageOf(roster, devices, by("computer"));
      for (const crew of [roster, moved]) {
        for (const cm of crew) applyCrewEvent(computer, placedEvent(cm), 0);
        const frame = computer.update(0, true);
        for (const cm of crew) {
          const expected = cm.account ? ACCOUNTS[cm.account]?.group : cm.computer;
          const context = { case: n, crewmate: cm, crew };
          expect({ ...context, group: computer.groupOf(cm.id) }).toEqual({
            ...context,
            group: expected,
          });
          expect({ ...context, drawn: drawnIn(frame, cm.id) }).toEqual({
            ...context,
            drawn: expected,
          });
        }
        const crewed = PROVIDER_NAMES.filter(([group]) =>
          crew.some((cm) => cm.account && ACCOUNTS[cm.account]?.group === group),
        );
        providersSeen.add(crewed.length);
        // After every computer, in the providers' order, and only with crew.
        expect(
          computer
            .clusters()
            .filter((c) => c.id.startsWith("cloud:"))
            .map((c) => [c.id, c.name, c.reachable]),
        ).toEqual(crewed.map(([id, name]) => [id, name, true]));
        const ids = computer.clusters().map((c) => c.id);
        expect(ids.slice(ids.length - crewed.length)).toEqual(crewed.map(([id]) => id));
      }

      for (const grouping of ["project", "none"] as const) {
        const cloud = stageOf(roster, devices, by(grouping));
        const local = stageOf(
          roster.map((cm) => ({ ...cm, account: null })),
          devices,
          by(grouping),
        );
        for (const cm of roster) {
          const context = { case: n, grouping, crewmate: cm, focus };
          const unnamed = grouping === "project" && cm.project === "unnamed";
          const away = cm.computer !== HOME_COMPUTER && !reach.get(cm.computer);
          const expected =
            unnamed && cm.account && !away ? ACCOUNTS[cm.account]?.group : local.groupOf(cm.id);
          expect({ ...context, group: cloud.groupOf(cm.id) }).toEqual({
            ...context,
            group: expected,
          });
        }
      }
    }
    expect([...providersSeen].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe("a cloud sandbox provider's group", () => {
  const at = (id: string, account: string | null, computer = HOME_COMPUTER): Placed => ({
    id,
    account,
    computer,
    project: PROJECT_OF[id] ?? "shop",
  });
  const byComputer = { ...input(), grouping: "computer" as const };

  // The approved plan: "a crewmate whose task leaves its sandbox changes group
  // in the same update", so no frame in between seats it anywhere else.
  it("takes a crewmate that changes provider, or leaves for a computer, in one move", () => {
    const model = stageOf(
      [at("web-home", "e2b"), at("shop-home", null)],
      [device("studio")],
      byComputer,
    );
    expect(clusterOf(model, "web-home")).toBe("cloud:e2b");
    applyCrewEvent(model, placedEvent(at("web-home", "boat")), 16);
    expect(clusterOf(model, "web-home")).toBe("cloud:boat");
    applyCrewEvent(model, placedEvent(at("web-home", null, "studio")), 32);
    expect(clusterOf(model, "web-home")).toBe("studio");
    applyCrewEvent(model, placedEvent(at("web-home", null)), 48);
    expect(clusterOf(model, "web-home")).toBe(HOME_COMPUTER);
    expect(model.clusters().map((c) => c.id)).toEqual([HOME_COMPUTER]);
  });

  // The plan: provider groups "come and go with their crew", and a finished
  // crewmate falls home from the group it sat in, as from a computer's.
  it("stays until its last crewmate's fall home lands", () => {
    const model = stageOf([at("web-home", "e2b"), at("shop-home", null)], [], byComputer);
    model.update(0);
    model.takeCues();
    applyCrewEvent(
      model,
      {
        ...placedEvent(at("web-home", null)),
        status: "done",
        closedReason: "landed",
      } as FmEvent,
      16,
    );
    expect(model.clusters().some((c) => c.id === "cloud:e2b")).toBe(true);
    const cues = [];
    for (let now = 32; now < 2000; now += 16) {
      model.update(now);
      cues.push(...model.takeCues());
    }
    expect(model.has("web-home")).toBe(false);
    expect(cues).toContainEqual({ kind: "receive" });
    expect(model.multiple).toBe(false);
  });

  // The plan: "an app that reads a provider it does not know draws the
  // crewmate with the first mate's computer", as it does for an older one's silence.
  it("is not drawn for a provider only a newer app knows, nor for a home that names none", () => {
    const model = stageOf([at("web-home", null)], [device("studio")], byComputer);
    applyCrewEvent(
      model,
      { ...placedEvent(at("web-home", null)), sandbox: { provider: "a-later-one" } } as FmEvent,
      16,
    );
    expect(clusterOf(model, "web-home")).toBe(HOME_COMPUTER);
    const { sandbox: _, ...silent } = placedEvent(at("web-home", null)) as Extract<
      FmEvent,
      { type: "task_changed" }
    >;
    applyCrewEvent(model, silent, 32);
    expect(clusterOf(model, "web-home")).toBe(HOME_COMPUTER);
  });

  // The plan: each provider's group with crew "counts toward the five other
  // groups on a page", after every computer, and one without counts for nothing.
  it("takes the free seats after every computer, and a page of its own past five", () => {
    const four = ["a", "b", "c", "d"].map((id, i) => device(id, { pairedAt: i + 1 }));
    const crew = [...four.map((d) => at(`on-${d.id}`, null, d.id)), at("first", "boat")];
    const model = stageOf(crew, four, byComputer);
    model.update(0, true);
    expect(model.pages).toBe(1);
    applyCrewEvent(model, placedEvent(at("second", "e2b")), 16);
    model.spawn("second", "working", 16, true, "high");
    model.update(16, true);
    expect(model.clusters().map((c) => c.id)).toEqual([
      HOME_COMPUTER,
      "a",
      "b",
      "c",
      "d",
      "cloud:e2b",
    ]);
    expect(model.pages).toBe(2);
    model.setPage(1);
    model.update(20, true);
    expect(model.clusters().map((c) => c.id)).toEqual([HOME_COMPUTER, "cloud:boat"]);
    applyCrewEvent(model, placedEvent(at("first", "e2b")), 32);
    model.update(32, true);
    expect([model.pages, model.page]).toEqual([1, 0]);
  });

  // The plan: by project, resting on a crewmate in a sandbox "lights every
  // crewmate at that provider and dims the rest", the first mate's computer's crew included.
  it("lights its whole crew across the projects' groups when one is rested on", () => {
    const model = stageOf(
      [at("web-home", "e2b"), at("shop-studio", "e2b-2"), at("shop-home", null)],
      [],
      input(),
    );
    const frame = model.update(0, true);
    const lit = lightFrame(
      frame,
      restedLight({ project: null, projectOf: (id) => PROJECT_OF[id] }, "web-home", (id) =>
        model.computerOf(id),
      ),
      new Map(),
      0,
      0,
    );
    const share = (id: string) =>
      (lit.crew.find((c) => c.id === id)?.alpha ?? Number.NaN) /
      (frame.crew.find((c) => c.id === id)?.alpha ?? Number.NaN);
    expect(share("web-home")).toBe(1);
    expect(share("shop-studio")).toBe(1);
    expect(share("shop-home")).toBeCloseTo(OUT_OF_FOCUS_LIGHT);
  });
});
