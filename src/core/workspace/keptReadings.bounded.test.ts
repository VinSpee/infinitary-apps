import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { KeptReadings, READING_KEPT_MS } from "./keptReadings";
import type { ApprovedVersion } from "./stackedBase";
import { WorkspaceService } from "./workspaceService";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** What befalls the reading of one clone: `strike` runs before its git number `at`. */
type Fault = { at: number; strike: () => Promise<void> };
const gits = vi.hoisted(() => ({
  faults: new Map<string, { at: number; strike: () => Promise<void> }>(),
  asked: new Map<string, number>(),
}));
vi.mock("./gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gitProcess")>();
  return {
    ...real,
    runGitProcess: async (...asked: Parameters<typeof real.runGitProcess>) => {
      const words = JSON.stringify(asked[1]);
      for (const [clone, fault] of gits.faults)
        if (words.includes(JSON.stringify(clone).slice(1, -1))) {
          const place = (gits.asked.get(clone) ?? 0) + 1;
          gits.asked.set(clone, place);
          if (place === fault.at) await fault.strike();
        }
      return real.runGitProcess(...asked);
    },
  };
});

// The slowest case chains real git for 15 s at its fastest (docs/test-cohorts/own-change-lines.md).
vi.setConfig({ testTimeout: 60_000 });

/**
 * Formal verification, bounded check (INF-25658: counting again only what
 * moved, while what a merge card shows stays the same): a change's count, and
 * the commits under it, are always what counting them anew would give,
 * whatever moved, arrived or failed since the last reading.
 *
 * One history holds everything a count depends on, each with lines of its own
 * in powers of two, so a count says what it left out.
 */
const LINES = { other: 1, earlier: 2, first: 4, second: 8, own: 16 } as const;

const fresh = () => new WorkspaceService(appPathsFor(scratchDir("infinitary-kept-readings-")));

type Counted = {
  main: string;
  versions: readonly ApprovedVersion[];
  batch: "no batch" | "a batch" | "a batch with the change's own earlier version";
};

/**
 * Main, then a batch version of another change and the change's own earlier
 * version, then two versions of others' work, then the change. The second of
 * those was replayed there by a rebase, and the version it was replayed from
 * is in the project but not in this clone until `arrive`.
 */
async function project() {
  const root = scratchDir("infinitary-kept-readings-");
  const origin = join(root, "origin.git");
  const dir = join(root, "clone");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const when = {
    GIT_AUTHOR_DATE: "2026-12-01T09:00:00Z",
    GIT_COMMITTER_DATE: "2026-12-01T09:00:00Z",
  };
  const by = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
  /** The commit `on` with one more file, of `LINES[name]` lines. */
  const commit = async (name: keyof typeof LINES, on: string) => {
    const blob = await git(origin, ["hash-object", "-w", "--stdin"], {
      input: `${name},total\n`.repeat(LINES[name]),
    });
    const files = await git(origin, ["ls-tree", on]);
    const tree = await git(origin, ["mktree"], {
      input: `${files ? `${files}\n` : ""}100644 blob ${blob}\t${name}.csv\n`,
    });
    return git(
      origin,
      [...by, "commit-tree", tree, "-p", on, "-m", `feat(${name}): add its totals`],
      {
        env: when,
      },
    );
  };
  const empty = await git(origin, ["mktree"], { input: "" });
  const main = await git(origin, [...by, "commit-tree", empty, "-m", "chore: start"], {
    env: when,
  });
  const other = await commit("other", main);
  const batch = await commit("earlier", other);
  const first = await commit("first", batch);
  const second = await commit("second", first);
  const head = await commit("own", second);
  const elsewhere = await commit("second", main);
  await git(origin, ["update-ref", "refs/heads/main", main]);
  await git(origin, ["update-ref", "refs/heads/inf/own", head]);
  // Not as a local clone, which takes every object along, those no ref names included.
  await git(root, ["clone", "--quiet", "--no-local", origin, dir]);
  await git(origin, ["update-ref", "refs/heads/inf/elsewhere", elsewhere]);
  const arrive = (clone = dir) => git(clone, ["fetch", "--quiet", "origin", "inf/elsewhere"]);
  const moveMain = (to: string, clone = dir) =>
    git(clone, ["update-ref", "refs/remotes/origin/main", to]);
  const count = (workspace: WorkspaceService, { versions, batch: on }: Counted, clone = dir) =>
    workspace.changeLines(
      clone,
      head,
      versions,
      undefined,
      on === "no batch" ? [] : [batch],
      on === "a batch with the change's own earlier version"
        ? [{ version: batch, changes: 2, places: [1] }]
        : [],
    );
  return { dir, main, other, first, second, elsewhere, head, arrive, moveMain, count };
}

it("gives the count a fresh one gives in every state, read after every other state", async () => {
  const { dir, main, other, first, second, elsewhere, head, arrive, moveMain, count } =
    await project();
  const states = [main, other].map((at) =>
    (["no batch", "a batch", "a batch with the change's own earlier version"] as const).flatMap(
      (batch) =>
        [
          [],
          [{ head: first }],
          [{ head: second }],
          [{ head: first }, { head: second }],
          // Merged as a commit the change holds: main has it, so it stays in the count.
          [{ head: first, landed: other }],
          [{ head: elsewhere }],
        ].map((versions): Counted => ({ main: at, versions, batch })),
    ),
  );
  const long = fresh();
  const answers = new Set<string>();
  const visits: { at: string; here: Counted[]; expected: unknown[]; under: string[] }[] = [];
  /** Reads every state where main stands at `at`, and compares each with a service that kept nothing. */
  const visit = async (here: Counted[]) => {
    const at = here[0]?.main as string;
    await moveMain(at);
    const expected = await Promise.all(here.map((state) => count(fresh(), state)));
    for (const answer of expected) answers.add(`${answer?.added}`);
    expect(await Promise.all(here.map((state) => count(long, state)))).toEqual(expected);
    const under = await fresh().commitsUnder(dir, head);
    expect(await long.commitsUnder(dir, head)).toEqual(under);
    visits.push({ at, here, expected, under });
  };
  for (const here of states) await visit(here);
  expect(await long.changeLines(dir, elsewhere)).toBeNull();
  await arrive();
  visits.length = 0;
  for (const here of states) await visit(here);
  // Once more, each after all the others were kept.
  for (const { at, here, expected, under } of [...visits].reverse()) {
    await moveMain(at);
    expect(await long.commitsUnder(dir, head)).toEqual(under);
    for (const [place, state] of [...here.entries()].reverse())
      expect(await count(long, state)).toEqual(expected[place]);
  }
  // Many states count apart, so a count kept for too few reasons would show as another state's.
  expect(answers.size).toBe(10);
});

it("counts again after a reading in which any one git failed, or main moved before it", async () => {
  const { dir, main, other, first, elsewhere, arrive, moveMain, count } = await project();
  await arrive();
  const state: Counted = {
    main,
    versions: [{ head: first }, { head: elsewhere }],
    batch: "a batch with the change's own earlier version",
  };
  const failing = (code: string | number) => async () => {
    throw Object.assign(new Error("git could not read"), { code, stdout: "", stderr: "" });
  };
  const faults: Record<string, (clone: string) => Fault["strike"]> = {
    "git could not read an object": () => failing(128),
    "git never started": () => failing("EAGAIN"),
    "main moved": (clone) => () => moveMain(other, clone).then(() => undefined),
  };
  const expected = { [main]: await count(fresh(), state), [other]: undefined as unknown };
  await moveMain(other);
  expected[other] = await count(fresh(), state);
  expect(expected[other]).not.toEqual(expected[main]);
  /** Strikes every third git of a reading from `first` on, each in a reading of its own, until one ran out of gits. */
  const strikes = async (name: string, first: number) => {
    const clone = `${dir} ${name} ${first}`;
    cpSync(dir, clone, { recursive: true });
    for (let at = first; ; at += 3) {
      await moveMain(main, clone);
      const workspace = fresh();
      gits.asked.set(clone, 0);
      gits.faults.set(clone, { at, strike: faults[name]?.(clone) as Fault["strike"] });
      await count(workspace, state, clone);
      gits.faults.delete(clone);
      if ((gits.asked.get(clone) ?? 0) < at) return at;
      expect(await count(workspace, state, clone), `${name}, git ${at}`).toEqual(
        expected[name === "main moved" ? other : main],
      );
    }
  };
  const reached = await Promise.all(
    Object.keys(faults).flatMap((name) => [1, 2, 3].map((first) => strikes(name, first))),
  );
  for (const at of reached) expect(at).toBeGreaterThan(20);
});

it("reads again what it kept for an hour, and keeps nothing under a name that can move", async () => {
  let now = 0;
  const kept = new KeptReadings(() => now);
  const read = vi.fn(async () => "counted");
  const commit = "1".repeat(40);
  await kept.take("clone", commit, {}, read);
  now = READING_KEPT_MS - 1;
  await kept.take("clone", commit, {}, read);
  expect(read).toHaveBeenCalledTimes(1);
  now = READING_KEPT_MS;
  await kept.take("clone", commit, {}, read);
  expect(read).toHaveBeenCalledTimes(2);
  await kept.take("clone", "inf/own", {}, read);
  await kept.take("clone", "inf/own", {}, read);
  expect(read).toHaveBeenCalledTimes(4);
});
