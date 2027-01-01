import type { BatchChange, BatchRecord } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { AT, change, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { practiceAt } from "../../../tests/helpers/practiceAt";
import { type BatchBranchVersion, recordedVersions, withBatchVersions } from "./branchVersions";
import { type Combined, LEFT_OUT_WORDS } from "./combine";
import { changeCountFrom } from "./countFrom";
import { pruned } from "./line";
import { departedBeyond } from "./versionsUnder";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/batch-shown-versions.md): each test runs one
// outcome on one route, in every case, on real git against a bare host.
vi.setConfig({ testTimeout: 60_000 });

// Intent: a bug being fixed: a batch's commit for one change also held the work of other waiting
// changes, because the change was built on a version of the waiting batch the clone showed and the
// record never named. As one rule: a batch's commit for a change holds only that change's own
// difference from the version it was built on, whichever version was shown or told and whatever
// its other changes did since; otherwise the change is left out with a reason (docs/forge.md, "The
// waiting batch's tip").

const SHOWN = "refs/infinitary/practice/head";

const page = (at: Host, name: string, approvedAt: number, from?: string, says = name) =>
  change(at, {
    taskId: `task-${name}`,
    title: `feat(${name}): a ${name} page`,
    files: { [`src/${name}.ts`]: `export const ${name} = "${says}";\n` },
    approvedAt,
    ...(from ? { from } : {}),
  });

/** A crewmate starts its branch on the version the clone's own ref shows. */
function shown(at: Host): string {
  run(at.work, "fetch", "--quiet", "--force", at.home, `${SHOWN}:refs/test/shown`);
  return run(at.home, "rev-parse", SHOWN);
}

const without = (line: readonly BatchChange[], name: string) =>
  line.filter((each) => each.taskId !== `task-${name}`);
const versionAt = (record: BatchRecord, head: string): BatchBranchVersion | undefined =>
  recordedVersions(record).find((version) => version.head === head);
const names = (version: BatchBranchVersion | undefined) =>
  version?.members.map(({ taskId }) => taskId.slice("task-".length));

/** What the batch's commit for the split change wrote, the tree it formed and why it was left out. */
function read(at: Host, formed: Combined | undefined) {
  const member = formed?.members.find(({ taskId }) => taskId === "task-split");
  return {
    commit:
      member &&
      run(at.home, "show", "--first-parent", "--name-only", "--format=", member.commit).split("\n"),
    others: formed?.members.map(({ taskId }) => taskId).filter((id) => id !== "task-split"),
    tree: formed && run(at.home, "ls-tree", "-r", "--name-only", formed.head).split("\n"),
    left: formed?.leftOut.map(({ change: { taskId }, reason }) => [taskId, reason]),
  };
}

/** What the changes beside the one approved did after it was built on the version. */
const SINCE = [
  ...["stayed", "left", "moved", "all left"],
  // A project merges a batch as commits of its own, and its work moves on from there.
  ...["merged", "merged, then dropped", "merged, then edited"],
  // The change's branch takes in the default branch as it then reads.
  ...["merged, dropped, then taken in", "merged, edited, taken in, then edited again"],
];
const FIXED = {
  merged: 'export const fix = "fix";',
  "merged, then dropped": undefined,
  "merged, then edited": 'export const fix = "edited since";',
  "merged, dropped, then taken in": undefined,
  "merged, edited, taken in, then edited again": 'export const fix = "edited again";',
} as const;
type Merged = keyof typeof FIXED;
/** What the record says of the version the change was built on. */
const SAYS = ["its changes", "its name"] as const;

const OLDER = "an older tip another change has joined since";
const ROUTES = {
  "the newest tip, over one that showed before": async (
    at: Host,
    home: ReturnType<typeof practiceAt>,
  ) => {
    const { line } = home.record();
    home.set({ line: without(line, "fix") });
    await home.run();
    for (const fix of line.filter(({ taskId }) => taskId === "task-fix")) await home.joins(fix);
    return shown(at);
  },
  [OLDER]: async (at: Host, home: ReturnType<typeof practiceAt>) => {
    await home.run();
    const on = shown(at);
    await home.joins(page(at, "later", 500));
    return on;
  },
  "a tip made again without a change that left": async (
    at: Host,
    home: ReturnType<typeof practiceAt>,
  ) => {
    home.set({ line: [page(at, "gone", 50), ...home.record().line] });
    await home.run();
    home.set({ line: without(home.record().line, "gone") });
    await home.run();
    return shown(at);
  },
};

/**
 * The batch at `through`, which carried all that the version the change was built on did, merges as
 * one new commit, its branch gone, and the default branch moves on.
 * `split` as its branch then stands.
 */
function merges(
  at: Host,
  home: ReturnType<typeof practiceAt>,
  through: string,
  since: Merged,
  split: BatchChange,
): BatchChange {
  const before = home.record();
  const members = versionAt(before, through)?.members ?? [];
  const carried = (taskId: string) => members.some((member) => member.taskId === taskId);
  run(at.work, "fetch", "--quiet", "origin");
  const landed = run(
    at.work,
    "commit-tree",
    `${through}^{tree}`,
    "-p",
    "origin/main",
    "-m",
    "a batch",
  );
  run(at.work, "checkout", "--quiet", "-B", "moves-on", landed);
  const moveOn = (fix: string | undefined) => {
    if (fix === undefined) run(at.work, "rm", "--quiet", "src/fix.ts");
    else write(at.work, "src/fix.ts", `${fix}\n`);
    run(at.work, "commit", "--quiet", "-am", "refactor: move on");
  };
  let { head } = split;
  if (since.includes("taken in")) {
    moveOn(FIXED[since] && 'export const fix = "edited since";');
    run(at.work, "checkout", "--quiet", split.branch);
    run(at.work, "merge", "--quiet", "--no-edit", "-X", "theirs", "moves-on");
    head = run(at.work, "rev-parse", "HEAD");
    run(at.work, "push", "--quiet", "origin", `HEAD:refs/heads/${split.branch}`);
    run(at.work, "checkout", "--quiet", "moves-on");
    if (FIXED[since]) moveOn(FIXED[since]);
  } else if (since !== "merged") moveOn(FIXED[since]);
  run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  const batch = before.line.filter(({ taskId }) => carried(taskId));
  const open = {
    ...{ branch: "infinitary-batch/1", base: landed, head: through, since: AT, number: 1, url: "" },
    members: batch.map((change) => ({ ...change, commit: through })),
  };
  const receipts = batch.map(({ taskId, head }) => ({
    taskId,
    head,
    sha: landed,
    at: AT,
    number: 1,
  }));
  const line = before.line.filter(({ taskId }) => !carried(taskId));
  const merged = withBatchVersions({ ...before, open }, { ...before, line, receipts }, AT);
  // Each merged change's task closes, and the next pass drops what only closed tasks hold.
  home.set(
    withBatchVersions(
      merged,
      pruned(merged, (taskId) => !carried(taskId)),
      AT,
    ),
  );
  return { ...split, head };
}

const isMerged = (since: string): since is Merged => since in FIXED;
/** A tip a newer one replaced merges at itself, or through that newer one. */
const CASES = Object.keys(ROUTES).flatMap((route) =>
  SINCE.flatMap((since) =>
    (isMerged(since) && route === OLDER ? ["", ", through a newer tip"] : [""]).map((through) => ({
      route: route as keyof typeof ROUTES,
      since,
      through,
    })),
  ),
);

describe("a change built on a version of the waiting batch goes in alone, or is left out with a reason", () => {
  for (const { route, since, through } of CASES)
    it(`built on ${route}, whose changes since: ${since}${through}`, async () => {
      // A restart changes nothing of what a version only named says.
      for (const says of SAYS)
        for (const restarted of says === "its name" ? [false] : [false, true]) {
          const named = `${since}, the record says ${says}${restarted ? ", after a restart" : ""}`;
          const at = host();
          let home = practiceAt(at, { line: [page(at, "legend", 100), page(at, "fix", 300)] });
          const on = await ROUTES[route](at, home);
          let split = page(at, "split", 900, on);
          if (isMerged(since)) {
            const newest = shown(at);
            split = merges(at, home, through ? newest : on, since, split);
          } else if (since !== "stayed")
            home.set({
              line: without(home.record().line, "fix").filter(() => since !== "all left"),
            });
          if (says === "its name")
            home.set({
              shownVersions: home.record().shownVersions?.map((version) => ({
                ...version,
                members: [],
              })),
            });
          if (restarted) home = practiceAt(at, home.record());
          if (since === "moved") await home.joins(page(at, "fix", 800, undefined, "fix again"));
          await home.joins(split);
          // Of a tip merged through a newer one, its name alone cannot say so.
          const landed = isMerged(since) && !(through && says === "its name");
          // The merge card counts from the version the combine reads the change from.
          if (landed)
            expect(changeCountFrom(home.record(), "task-split", split.head).bases, named).toContain(
              on,
            );
          const formed = await home.form();
          const { commit, others, tree, left } = read(at, formed);
          if (landed) {
            expect(commit, `${named}: ${JSON.stringify(left)}`).toEqual(["src/split.ts"]);
            const fix = tree?.includes("src/fix.ts")
              ? run(at.home, "show", `${formed?.head}:src/fix.ts`)
              : undefined;
            expect(fix, named).toBe(FIXED[since]);
          } else if (says === "its name") {
            expect(commit, named).toBeUndefined();
            // With nothing else in line no batch forms, and the panel's reading says why.
            if (others?.length || !(since === "all left" || isMerged(since)))
              expect(left, named).toContainEqual(["task-split", LEFT_OUT_WORDS.unknownWork(on)]);
            expect(
              home.snapshot()?.entries.find(({ taskId }) => taskId === "task-split")?.state,
              named,
            ).not.toBe("fits");
          } else {
            expect(commit, named).toEqual(["src/split.ts"]);
            for (const name of ["legend", "fix", "later", "gone"])
              expect(tree?.includes(`src/${name}.ts`), `${named}: ${name}`).toBe(
                others?.includes(`task-${name}`),
              );
            if (since === "left" || since === "all left")
              expect(others, named).not.toContain("task-fix");
          }
        }
    });
});

describe("the version the clone shows", () => {
  const early = (taskId: string) => taskId === "task-fix";
  const trying = (at: Host) =>
    practiceAt(
      at,
      { line: [page(at, "legend", 100)] },
      [],
      ...[undefined, undefined, undefined, undefined, undefined, undefined],
      early,
    );

  it("does not move for a change tried while its own checks run", async () => {
    const at = host();
    const home = trying(at);
    await home.run();
    // `practice/change` beside these is the change's own branch as fetched.
    const refs = () =>
      run(
        at.home,
        "for-each-ref",
        ...["head", "tip", "writing"].map((ref) => `refs/infinitary/practice/${ref}`),
      );
    const before = refs();
    await home.tryEarly(page(at, "fix", 300));
    expect(refs()).toBe(before);
    await home.joins(page(at, "split", 400, shown(at)));
    const { commit, tree } = read(at, await home.form());
    expect(commit).toEqual(["src/split.ts"]);
    expect(tree).not.toContain("src/fix.ts");
  });

  it("is named with its changes before it shows", async () => {
    const at = host();
    const home = practiceAt(at, { line: [page(at, "legend", 100)] });
    const seen: { head: string; names: string[] | undefined; early: boolean }[] = [];
    home.onSave((record) => {
      const head = record.shownVersions?.find((version) => version.shown)?.head;
      if (!head || head === seen.at(-1)?.head) return;
      const early = run(at.home, "for-each-ref", "--format=%(objectname)", SHOWN) === head;
      seen.push({ head, names: names(versionAt(record, head)), early });
    });
    await home.run();
    await home.joins(page(at, "fix", 300));
    await home.joins(page(at, "rows", 400));
    expect(seen.map(({ names, early }) => ({ names, early }))).toEqual([
      { names: ["legend"], early: false },
      { names: ["legend", "fix"], early: false },
      { names: ["legend", "fix", "rows"], early: false },
    ]);
    expect(shown(at)).toBe(seen.at(-1)?.head);
  });

  it("is named when the app first reads one an earlier build kept", async () => {
    const at = host();
    const line = [page(at, "legend", 100), page(at, "fix", 300)];
    const old = practiceAt(at, { line });
    await old.run();
    const on = shown(at);
    const { shownVersions: _unnamed, ...record } = old.record();
    const home = practiceAt(at, { ...record, line: without(line, "fix") });
    await home.joins(page(at, "split", 400, on));
    expect(names(versionAt(home.record(), on))).toEqual(["legend", "fix"]);
    const { commit, tree } = read(at, await home.form());
    expect(commit).toEqual(["src/split.ts"]);
    expect(tree).not.toContain("src/fix.ts");
  });

  it("is only named where an earlier build moved it for a try nobody can account for", async () => {
    const at = host();
    const home = practiceAt(at, { line: [page(at, "legend", 100)] });
    await home.run();
    const fix = page(at, "fix", 300, shown(at));
    run(at.home, "fetch", "--quiet", "origin");
    run(at.home, "update-ref", SHOWN, fix.head);
    const after = practiceAt(at, home.record());
    await after.joins(page(at, "split", 400, fix.head));
    const { commit, left } = read(at, await after.form());
    expect(commit).toBeUndefined();
    expect(left).toContainEqual(["task-split", LEFT_OUT_WORDS.unknownWork(fix.head)]);
  });
});

describe("a version the record only names, beside one that accounts for it", () => {
  it("brings no work back with a newer version whose changes all stand or merged", async () => {
    const at = host();
    const home = practiceAt(at, { line: [page(at, "legend", 100)] });
    await home.run();
    const under = shown(at);
    await home.joins(page(at, "fix", 300));
    const newer = shown(at);
    const start = page(at, "start", 400).head;
    run(at.work, "merge", "--quiet", "--no-edit", newer);
    const head = run(at.work, "rev-parse", "HEAD");
    const said = versionAt(home.record(), newer) as BatchBranchVersion;
    const beyond = (versions: BatchBranchVersion[]) =>
      departedBeyond(
        { repoDir: at.work, taskId: "task-split", head, versions, without: [], stands: () => true },
        start,
      );
    expect(await beyond([said, { head: under, members: [] }])).toBeUndefined();
    expect(await beyond([{ head: under, members: [] }])).toMatchObject({ head: under });
    // The project's record of a batch that merged whole may only name its version.
    const merged: BatchBranchVersion = { head: newer, members: [], landed: true };
    expect(await beyond([merged, { head: under, members: [] }])).toBeUndefined();
  });

  it("still leaves a change out where it is the newer of the two", async () => {
    const at = host();
    const home = practiceAt(at, { line: [page(at, "legend", 100)] });
    await home.run();
    const under = shown(at);
    await home.joins(page(at, "fix", 300));
    const newer = shown(at);
    home.set({
      shownVersions: home
        .record()
        .shownVersions?.map((each) => (each.head === newer ? { ...each, members: [] } : each)),
    });
    expect(names(versionAt(home.record(), under))).toEqual(["legend"]);
    await home.joins(page(at, "split", 400, newer));
    const { commit, left } = read(at, await home.form());
    expect(commit).toBeUndefined();
    expect(left).toContainEqual(["task-split", LEFT_OUT_WORDS.unknownWork(newer)]);
  });
});
