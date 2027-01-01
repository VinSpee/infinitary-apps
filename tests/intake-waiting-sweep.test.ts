import { describe, expect, it } from "vitest";
import type { RoundRow } from "../scripts/intake/in-flight.mjs";
import type { Work } from "../scripts/intake/outside-issue.mjs";
import type { ShippedIn } from "../scripts/intake/public-release.mjs";
import { sweep } from "../scripts/intake/waiting-sweep.mjs";
import { openInMemoryDatabase } from "../src/core/storage/db";
import { seedTask } from "../src/core/tasks/seedTask";
import { TaskService } from "../src/core/tasks/taskService";

/**
 * What the day's first round asks for (docs/outside-intake.md, "Thanked on GitHub"), from the
 * approved plan: it "answers what GitHub could not, such as a merged fix with no line, and asks the
 * first mate to drop waiting tasks whose item is labeled released"; and from the report it covers, a
 * waiting task filed with no tag to wait for must not wait for good.
 *
 * INF-24431 found 11 of the 13 tasks a sweep named had been looked at the day before with nothing
 * moved, so one a round looked at is named again only once something moved on its issue or on what
 * it waits for.
 */

const NOW = Date.parse("2026-12-27T20:00:00Z");
const repo = "infinitary-labs/infinitary-apps";
type Line = Pick<Work["lines"][number], "commit" | "app">;
const GO = "Waiting for the first mate’s go · since Dec 27, 10:46 AM";
const task = (key: string, title: string, waiting = GO, status = "open") => ({
  key,
  status,
  title,
  waiting,
});
const work = (over: Partial<Work["lines"][number]>[], broken = false): Work => ({
  lines: over.map((each) => ({
    part: null,
    of: null,
    app: null,
    commit: "a".repeat(40),
    committedAt: "2026-12-27T08:00:00Z",
    ...each,
  })),
  broken,
});
const asks = (
  tasks: ReturnType<typeof task>[],
  {
    closed = [] as number[],
    open = [] as number[],
    lines = new Map<number, Work>(),
    appOf = (line: Line): ShippedIn => line.app ?? "desktop",
  } = {},
) =>
  sweep(
    {
      "sweep-waiting-1": { tasks },
      "sweep-released-1": {
        items: [
          ...closed.map((number) => ({ number, state: "closed" })),
          ...open.map((number) => ({ number, state: "open" })),
        ],
      },
    },
    { repo, now: NOW, work: lines, appOf },
  );

describe("the day's first round", () => {
  it("drops the waiting task of a thanked item, and never one that also holds another", () => {
    const tasks = [
      task("INF-1", "Wait on issue #2134 and reply when its work ends"),
      task(
        "INF-2",
        "Reply on pull request #1897 when its release ships",
        "Waiting for a tag holding INF-9",
      ),
      task("INF-3", "Wait on issue #2134 and issue #2135", "Waiting for INF-9"),
      task("INF-4", "Wait on issue #2136 and reply when its work ends", "Waiting for INF-9"),
      task("INF-5", "Wait on issue #1897 and reply when its work ends", GO, "running"),
    ];
    // #2136 was thanked and reopened since, so its work goes on.
    expect(asks(tasks, { closed: [2134, 1897], open: [2136] })).toEqual({
      drop: ["INF-1", "INF-2"],
      rounds: [],
      rested: [],
      unnamed: [],
    });
  });

  it("asks for a round on each finished one GitHub does not answer, and leaves it the rest", () => {
    const tasks = [
      task("INF-1", "Wait on issue #1 and reply when its work ends"),
      task("INF-2", "Wait on issue #2 and reply when its work ends"),
      task("INF-3", "Wait on issue #3 and reply when its work ends"),
      task("INF-4", "Wait on issue #4 and reply when its work ends"),
      task("INF-5", "Wait on issue #5 and reply when its work ends"),
      task("INF-6", "Wait on issue #6 and reply when its work ends"),
      task(
        "INF-7",
        "Wait on issue #7 and reply when its work ends",
        "Waiting for INF-20614 (not started)",
      ),
      task("INF-8", "Tell the reporter how their request ended"),
    ];
    const lines = new Map([
      [2, work([{}])],
      [3, work([{ part: 1, of: 2 }])],
      [4, work([{ committedAt: "2026-12-20T08:00:00Z" }])],
      [5, work([{}], true)],
      // The App Store can take weeks to offer the version that holds it.
      [6, work([{ app: "iPhone", committedAt: "2026-12-01T08:00:00Z" }])],
    ]);
    expect(asks(tasks, { lines })).toEqual({
      drop: [],
      rounds: [["INF-1", "INF-3", "INF-4", "INF-5", "INF-8"]],
      rested: [],
      unnamed: ["INF-8"],
    });
  });

  it("takes Android work itself, and leaves iPhone work to GitHub though its line names no app", () => {
    const old = "2026-12-01T08:00:00Z";
    const ios = "b".repeat(40);
    const lines = new Map([
      [1, work([{ app: "Android" }])],
      [
        2,
        work([
          { part: 1, of: 2, app: "iPhone" },
          { part: 2, of: 2, app: "Android" },
        ]),
      ],
      [3, work([{ commit: ios, committedAt: old }])],
      [4, work([{ committedAt: old }])],
    ]);
    const tasks = [1, 2, 3, 4].map((n) => task(`INF-${n}`, `Wait on issue #${n}`));
    const appOf = (line: Line): ShippedIn =>
      line.app ?? (line.commit === ios ? "iPhone" : "desktop");
    expect(asks(tasks, { lines, appOf }).rounds).toEqual([["INF-1", "INF-2", "INF-4"]]);
  });

  it("passes over a task the search found by some of the words alone", () => {
    const found = (key: string, title: string, snippet: string) => ({
      ...task(key, title),
      match: { in: "goal", snippet },
    });
    const tasks = [
      found("INF-1", "Wait on issue #1", 'docs/outside-intake.md, "When the work ends", says.'),
      found("INF-2", "Fix issue #2 before its release ends", "when a run ends, the work goes on"),
      found("INF-3", "Fix issue #3 before its release ends", "when a run ends, the work goes on"),
    ];
    expect(asks(tasks, { closed: [2] })).toEqual({
      drop: [],
      rounds: [["INF-1"]],
      rested: [],
      unnamed: [],
    });
  });

  it("splits a backlog into rounds of 20", () => {
    const tasks = Array.from({ length: 41 }, (_, i) =>
      task(`INF-${i + 1}`, `Wait on issue #${i + 1}`),
    );
    expect(asks(tasks).rounds?.map((keys) => keys.length)).toEqual([20, 20, 1]);
  });

  it("asks for each page before it answers, and refuses a refused or missing list", () => {
    const first = { tasks: [], next: "eyJza2lwIjo0OH0" };
    const at = (answers: Parameters<typeof sweep>[0]) =>
      sweep(answers, { repo, now: NOW, work: new Map() }).reads?.map(({ file, command }) => [
        file,
        command,
      ]);
    expect(at({ "sweep-waiting-1": first })).toEqual([
      ["sweep-waiting-2", "infinitary-task-axi tasks --next eyJza2lwIjo0OH0 --limit 100"],
    ]);
    const page = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, state: "closed" }));
    expect(at({ "sweep-waiting-1": { tasks: [] }, "sweep-released-1": { items: page } })).toEqual([
      [
        "sweep-released-2",
        "infinitary-forge-axi read --path '/repos/infinitary-labs/infinitary-apps/issues?labels=released&state=closed&since=2026-11-27T00:00:00Z&per_page=100&page=2' --fields number --fields state",
      ],
    ]);
    expect(() => at({ "sweep-waiting-1": { result: "Read again." } })).toThrow("read it again");
  });
});

/** When the last round looked at the waiting task, and an hour to either side of it. */
const LOOKED = Date.parse("2026-12-26T20:00:00Z");
const HOUR = 3_600_000;
const BEFORE = LOOKED - HOUR;
const AFTER = LOOKED + HOUR;
const iso = (time: number) => new Date(time).toISOString();
const round = (keys: string, status = "done"): RoundRow => ({
  step: "round",
  status,
  at: LOOKED,
  key: "INF-900",
  goal: `Run "A round for waiting tasks" in docs/outside-intake.md on ${keys}.`,
});

/**
 * What the sweep asks of INF-1, which waits on INF-5 and, by its goal, on pull request #20. Each
 * time is when that happened, or null for not yet: the newest change on its issue, the close of its
 * wait and of #20, and the first and a later release to hold INF-5's merged work.
 */
const again = ({
  issue = BEFORE,
  wait = BEFORE as number | null,
  item = null as number | null,
  first = BEFORE as number | null,
  later = null as number | null,
  rounds = [round("INF-1, INF-3")],
}) => {
  const releases = { "v0.8.24-alpha.300": first, "v0.8.24-alpha.301": later };
  const answers: Parameters<typeof sweep>[0] = {
    "sweep-waiting-1": { tasks: [task("INF-1", "Wait on issue #1 and reply when its work ends")] },
    "sweep-released-1": { items: [] },
    "sweep-waits-1": {
      rows: [
        { task: "INF-1", goal: "When the work ends, reply on #1. #20 carries part of it." },
        { task: "INF-1", wait: "INF-5", why: wait && "merged", closed_at: wait },
      ],
    },
    "sweep-releases-1": {
      items: Object.entries(releases).flatMap(([tag_name, at]) =>
        at === null ? [] : [{ tag_name, published_at: iso(at), draft: false, prerelease: true }],
      ),
    },
    "sweep-item-20": { body: { updated_at: iso(AFTER), closed_at: item && iso(item) } },
    "sweep-commit-INF-5": { value: "c".repeat(40) },
  };
  const { rounds: asked, rested } = sweep(answers, {
    repo,
    now: NOW,
    work: new Map(),
    appOf: () => "desktop",
    rounds,
    open: [{ number: 1, updated_at: iso(issue) }],
    holding: () => Object.keys(releases),
  });
  return { asked: asked?.flat(), rested };
};

describe("a waiting task a round looked at", () => {
  const ASKED = { asked: ["INF-1"], rested: [] };
  const RESTS = { asked: [], rested: ["INF-1"] };

  it.each([
    ["rests while nothing moved", {}, RESTS],
    ["rests through a later release of work one already held", { later: AFTER }, RESTS],
    ["comes back on a new comment", { issue: AFTER }, ASKED],
    ["comes back on a new release", { first: AFTER }, ASKED],
    ["comes back on a closed wait", { wait: AFTER }, ASKED],
    ["comes back when the item its goal names closes", { item: AFTER }, ASKED],
    [
      "is asked about while the round that names it is open",
      { rounds: [round("INF-1", "running")] },
      ASKED,
    ],
    ["is asked about when a round named only another", { rounds: [round("INF-11")] }, ASKED],
  ])("%s", (_case, moves, expected) => {
    expect(again(moves)).toEqual(expected);
  });

  // Rule, from the task's words: a waiting task a round looked at is named again exactly when, since
  // that round began, its issue changed, something it waits for closed, or a release came to hold
  // its work. Every mix of those moves before, after and not at all is run on the real code.
  it("is named again when, and only when, something moved, in every mix of moves", () => {
    const times = [null, BEFORE, AFTER];
    let mixes = 0;
    for (const issue of [BEFORE, AFTER])
      for (const wait of times)
        for (const item of times)
          for (const first of wait === null ? [null] : times)
            for (const later of first === null ? [null] : [null, AFTER + HOUR]) {
              const moved = [issue, wait, item, first].includes(AFTER);
              const mix = { issue, wait, item, first, later };
              expect(again(mix), JSON.stringify(mix)).toEqual(moved ? ASKED : RESTS);
              mixes++;
            }
    expect(mixes).toBe(66);
  });

  it("asks the record what each waits for, then reads those items and releases, and asks about it when the record refuses", () => {
    let now = LOOKED;
    const db = openInMemoryDatabase();
    const tasks = new TaskService({
      db,
      repos: { get: () => undefined },
      now: () => now,
      strict: true,
    });
    const seed = (title: string, goal: string, blockedBy: string[] = []) =>
      seedTask(tasks, {
        id: `t-${title}`,
        title,
        goal,
        status: blockedBy.length ? "queued" : "running",
        blockedBy,
      });
    const fix = seed("Fix a stuck clone", "Outside request (#1): fix it.");
    const plan = seed("Plan a menu", "Outside request (#1): plan it.");
    const other = seed("Plan a sound", "Outside request (#2): plan it.");
    const waits = seed(
      "Wait on issue #1",
      `When the work ends, reply on #1. ${plan.key} plans the rest, and #20 and ${repo.replace("apps", "site")}#7 carry it. Not ${other.key}0.`,
      [fix.id],
    );
    now = LOOKED + HOUR;
    tasks.close(fix.id, { status: "done", reason: "merged", actor: "firstmate" });
    const answers: Parameters<typeof sweep>[0] = {
      "sweep-waiting-1": { tasks: [task(waits.key, "Wait on issue #1")] },
      "sweep-released-1": { items: [] },
    };
    const run = () =>
      sweep(answers, { repo, now: NOW, work: new Map(), rounds: [round(waits.key)] });

    const [record, releases] = run().reads!;
    expect(record).toMatchObject({ file: "sweep-waits-1", rows: "sweep-waits-1.jsonl" });
    expect(releases?.file).toBe("sweep-releases-1");
    const query = record!.command.match(/^infinitary-task-axi sql --query "([^"$`\\]+)"$/)?.[1];
    const rows = db.prepare(query!).all() as Record<string, unknown>[];
    expect(rows.filter((row) => row.wait)).toEqual([
      { task: waits.key, goal: null, wait: fix.key, why: "merged", closed_at: now },
      { task: waits.key, goal: null, wait: plan.key, why: null, closed_at: null },
    ]);
    answers["sweep-waits-1"] = { rows };
    answers["sweep-releases-1"] = { items: [] };
    expect(run().reads?.map(({ file }) => file)).toEqual([
      "sweep-item-1",
      "sweep-item-20",
      `sweep-commit-${fix.key}`,
    ]);
    answers["sweep-waits-1"] = { rows: null };
    expect(run()).toMatchObject({ rounds: [[waits.key]], rested: [] });
  });
});
