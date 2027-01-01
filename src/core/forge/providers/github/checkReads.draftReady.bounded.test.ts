import { join } from "node:path";
import {
  checkSnapshotSummary,
  checksStillRunning,
  checksThatRan,
  startsOnReady,
} from "@shared/checkSnapshot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { WORKFLOWS_WAIT_MS } from "../../awaitedWorkflows";
import { DraftRuns } from "../../draftRuns";
import { FirstReads } from "../../firstReads";
import { ForgeError } from "../../forge";
import { GitHubChecks } from "./checkReads";

// Bounded check of when a draft marked ready may read passed (outside issue #3747; the rules are
// that issue's reproduction's "What a fix must hold", written before the code):
// 1. Once a draft is marked ready, by the app or where the project lives, its version does not
//    read passed until each workflow ready starts has a run the draft did not have, and that run
//    passed, or rule 2 lets the workflow go. A restart changes nothing.
// 2. The wait for a run ends ten minutes after the ready request, except where a run the draft had
//    by then skipped a check: that check never stands for ready's. One a draft's run skipped does
//    pass after the ten minutes where that run registered only after ready and ready's never came.
//    A project where nothing starts on ready waits for nothing.
//    One its own paths leave out, seen by the draft's other runs, is waited for only once the
//    version has a run of it, since a draft's run can register after ready.
// 3. On the draft, a workflow only ready starts holds nothing, and the checks still to come are
//    marked so.
// The shapes, times and names are the reproduction's lab's.

const HEAD = "8dfa51b3d36a02be894955b0a33b802474155655";
const EARLIER = "1a7d0c55e0a94f0c8b1b9d6a4c3e2f1009b8c7d6";
const MERGE = "3c9f2e77a2cb6b2eadadbf8c6e5a413226bdeaf9";
const NUMBER = 42;
const REPO = { id: 1464393445, full_name: "octo-labs/print-shop" };
const REPO_PATH = `/repos/${REPO.full_name}`;
const READY = Date.parse("2026-12-30T18:00:00Z");
const CI = { id: 501, name: "ci", path: ".github/workflows/ci.yml" };
const CHECKS = { id: 502, name: "checks", path: ".github/workflows/checks.yml" };

const EVERY = "[opened, synchronize, reopened, ready_for_review]";
const file = (name: string, types: string, jobs: string[]) =>
  `name: ${name}\non:\n  pull_request:\n    types: ${types}\njobs:\n${jobs
    .map((job) => `  ${job}:\n    runs-on: ubuntu-latest\n`)
    .join("")}`;

/** How long after ready a draft's run can register, where GitHub is slow to create it. */
const LATE = 2_000;
/**
 * Each repository: its workflow files, what `ci` reports on the draft (null: it has no run then),
 * how long after ready that run registers (absent: it was there), and what `ci` reports once
 * ready starts it.
 */
const SHAPES = {
  "some checks skipped on the draft": {
    files: { [CI.path]: file("ci", EVERY, ["label", "lint"]) },
    draft: { label: "success", lint: "skipped" },
    toCome: ["lint"],
  },
  "every check skipped on the draft": {
    files: { [CI.path]: file("ci", EVERY, ["label", "lint"]) },
    draft: { label: "skipped", lint: "skipped" },
    toCome: ["label", "lint"],
  },
  "a workflow only ready starts": {
    files: { [CI.path]: file("ci", "[ready_for_review]", ["label", "lint"]) },
    draft: null,
    toCome: ["label", "lint"],
  },
  "every check already ran on the draft": {
    files: { [CI.path]: file("ci", EVERY, ["label", "lint"]) },
    draft: { label: "success", lint: "success" },
    toCome: [],
  },
  "the draft's run registers after ready": {
    files: { [CI.path]: file("ci", EVERY, ["label", "lint"]) },
    draft: { label: "success", lint: "skipped" },
    late: LATE,
    toCome: [],
  },
  "a workflow its paths leave out": {
    files: { [CI.path]: file("ci", EVERY, ["label", "lint"]) },
    draft: null,
    leftOut: true,
    toCome: [],
  },
  "nothing starts on ready": {
    files: { [CI.path]: "name: ci\non: [push, pull_request]\njobs:\n  label: {}\n  lint: {}\n" },
    draft: { label: "success", lint: "success" },
    toCome: [],
  },
} satisfies Record<string, Repository>;
type Repository = {
  files: Record<string, string>;
  draft: Record<string, string> | null;
  late?: number;
  leftOut?: true;
  toCome: string[];
};
type Shape = keyof typeof SHAPES;
const repositoryOf = (c: Case): Repository => SHAPES[c.shape];

const BESIDE = ["nothing", "another workflow passed"] as const;
const REQUIRED = [false, true];
const BY = ["the app", "the app, read as a draft a while longer", "a person"] as const;
/** How long GitHub's reads of the pull request then trail the ready request. */
const TRAILS = 45_000;
const RESTART = [false, true];
/** How long after ready its run appears; Infinity: never. */
const DELAYS = [5_000, 90_000, WORKFLOWS_WAIT_MS - 1_000, Number.POSITIVE_INFINITY];
const OUTCOMES = ["success", "failure"] as const;
/** How long before ready the app first read the draft. */
const DRAFT_AGES = [20_000, 3 * 3_600_000];
const RUNS_FOR = 30_000;

type Case = {
  shape: Shape;
  beside: (typeof BESIDE)[number];
  required: boolean;
  by: (typeof BY)[number];
  restart: boolean;
  delay: number;
  outcome: (typeof OUTCOMES)[number];
  draftAge: number;
};

const startsNothing = (c: Case) => c.shape === "nothing starts on ready";
const appears = (c: Case) =>
  startsNothing(c) || repositoryOf(c).leftOut ? Number.POSITIVE_INFINITY : c.delay;
/** Whether `ci` has the run the draft started, which a slow GitHub registers late. */
const hasDraftRun = (c: Case, after: number) => {
  const { draft, late } = repositoryOf(c);
  return draft !== null && after >= (late ?? Number.NEGATIVE_INFINITY);
};

/** The rules above, `after` milliseconds past ready. */
function overallOnceReady(c: Case, after: number): "green" | "red" | "pending" {
  if (startsNothing(c)) return "green";
  if (after >= appears(c) + RUNS_FOR) return c.outcome === "success" ? "green" : "red";
  if (after >= appears(c)) return "pending";
  const { draft, toCome, late, leftOut } = repositoryOf(c);
  // Its other runs say `ci` was left out: only a young version still waits for its usual runs.
  if ((late !== undefined || leftOut) && !hasDraftRun(c, after)) {
    if (c.required || c.beside === "nothing") return "pending";
    return c.draftAge + after < WORKFLOWS_WAIT_MS ? "pending" : "green";
  }
  if (after < WORKFLOWS_WAIT_MS) return "pending";
  // Ready's run never came.
  if (late !== undefined) return "green";
  if (draft) return toCome.length > 0 ? "pending" : "green";
  return c.required || c.beside === "nothing" ? "pending" : "green";
}

type Run = { id: number; workflow: typeof CI; head: string; jobs: Record<string, string> | null };
const runJson = (run: Run) => ({
  id: run.id,
  name: run.workflow.name,
  path: run.workflow.path,
  check_suite_id: run.id * 10,
  workflow_id: run.workflow.id,
  event: "pull_request",
  run_number: run.id,
  run_attempt: 1,
  status: run.jobs ? "completed" : "in_progress",
  conclusion: run.jobs
    ? Object.values(run.jobs).includes("failure")
      ? "failure"
      : Object.values(run.jobs).includes("success")
        ? "success"
        : "skipped"
    : null,
  head_sha: run.head,
  head_repository: REPO,
  pull_requests: run.head === HEAD ? [{ number: NUMBER }] : [],
});

function githubOf(c: Case) {
  const { files, draft } = repositoryOf(c);
  const all: Record<string, string> = {
    ...files,
    ...(c.beside === "nothing" ? {} : { [CHECKS.path]: "name: checks\non: pull_request\n" }),
  };
  const trails = c.by === "the app, read as a draft a while longer" ? TRAILS : 0;
  const isReady = () => Date.now() >= READY + trails;
  const pull = () => ({
    number: NUMBER,
    draft: !isReady(),
    head: { sha: HEAD },
    merge_commit_sha: MERGE,
  });
  const runs = (): Run[] => {
    const after = Date.now() - READY;
    return [
      ...(after >= appears(c)
        ? [
            {
              id: 903,
              workflow: CI,
              head: HEAD,
              jobs: after >= appears(c) + RUNS_FOR ? { label: "success", lint: c.outcome } : null,
            },
          ]
        : []),
      ...(c.beside === "nothing"
        ? []
        : [{ id: 902, workflow: CHECKS, head: HEAD, jobs: { size: "success" } }]),
      ...(draft && hasDraftRun(c, after)
        ? [{ id: 901, workflow: CI, head: HEAD, jobs: draft }]
        : []),
    ];
  };
  const usual: Run = { id: 801, workflow: CI, head: EARLIER, jobs: { lint: "success" } };
  const read = async (path: string): Promise<unknown> => {
    if (path === `${REPO_PATH}/pulls/${NUMBER}`) return pull();
    if (path.includes(`/actions/runs?head_sha=${HEAD}`))
      return { total_count: runs().length, workflow_runs: runs().map(runJson) };
    if (path.includes("/actions/runs?event=pull_request"))
      return { workflow_runs: [...runs(), usual].map(runJson) };
    const [content, ref] = path.replace(`${REPO_PATH}/contents/`, "").split("?ref=");
    if (path.includes("/contents/") && (ref === undefined || ref === MERGE)) {
      if (content === ".github/workflows")
        return Object.keys(all).map((name) => ({
          type: "file",
          path: name,
          sha: `${c.shape} ${name}`,
        }));
      const text = all[content ?? ""];
      if (text !== undefined)
        return { encoding: "base64", content: Buffer.from(text).toString("base64") };
    }
    if (path === `${REPO_PATH}/branches/main`)
      return {
        name: "main",
        protection: { required_status_checks: { contexts: c.required ? ["lint"] : [] } },
      };
    throw new ForgeError("not-found", `GitHub answered 404 to GET ${path}: Not Found`);
  };
  const checkRuns = () =>
    runs().flatMap((run) =>
      Object.entries(run.jobs ?? {}).map(([name, conclusion], at) => ({
        id: run.id * 10 + at,
        name,
        status: "completed",
        conclusion,
        check_suite: { id: run.id * 10 },
        app: { slug: "github-actions" },
      })),
    );
  return { read, checkRuns, pull };
}

const changeAt = (draft: boolean) => ({
  url: null,
  headSha: HEAD,
  number: NUMBER,
  branch: "inf/print-sizes",
  base: "main",
  draft,
});

/** The app over what `github` holds, its files in `dir`: a second one is the app started again. */
function appOver(github: ReturnType<typeof githubOf>, dir: string) {
  const firstReads = new FirstReads(join(dir, "first-reads.json"));
  const draftRuns = new DraftRuns(join(dir, "draft-runs.json"));
  return new GitHubChecks({
    place: "GitHub",
    repoPath: REPO_PATH,
    source: REPO.full_name,
    firstRead: (version, now) => firstReads.of(version, now),
    draftRuns,
    read: (path) => github.read(path),
    pages: async (path, itemsOf) => ({
      items: itemsOf(path.endsWith("/check-runs") ? { check_runs: github.checkRuns() } : {}),
      complete: true,
    }),
  });
}

const summaryOf = (facts: Awaited<ReturnType<GitHubChecks["read"]>>) =>
  checkSnapshotSummary({ headSha: HEAD, absenceDeclared: false, ...facts });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const casesOf = (shape: Shape): Case[] =>
  BESIDE.flatMap((beside) =>
    REQUIRED.flatMap((required) =>
      BY.flatMap((by) =>
        RESTART.flatMap((restart) =>
          DELAYS.flatMap((delay) =>
            OUTCOMES.flatMap((outcome) =>
              DRAFT_AGES.map((draftAge) => ({
                shape,
                beside,
                required,
                by,
                restart,
                delay,
                outcome,
                draftAge,
              })),
            ),
          ),
        ),
      ),
    ),
  ).filter(
    // A run that never appears has no outcome, and one no case starts has no delay either.
    (c) =>
      (Number.isFinite(c.delay) || c.outcome === "success") &&
      (Number.isFinite(appears(c)) || !Number.isFinite(c.delay)),
  );

describe("a draft marked ready waits for the runs ready starts (bounded)", () => {
  it.each(Object.keys(SHAPES) as Shape[])("%s", async (shape) => {
    const root = scratchDir("fm-draft-ready-");
    const wrong: string[] = [];
    let held = 0;
    for (const [at, c] of casesOf(shape).entries()) {
      const told = (what: string, said: unknown) =>
        wrong.push(`${what}: ${JSON.stringify(said)} in ${JSON.stringify(c)}`);
      const dir = join(root, String(at));
      const github = githubOf(c);
      let app = appOver(github, dir);

      vi.setSystemTime(READY - c.draftAge);
      await app.read(changeAt(true));
      vi.setSystemTime(READY - 1_000);
      const drafted = await app.read(changeAt(true));
      const toCome = drafted.items.filter(startsOnReady).map((item) => item.name);
      const { late, leftOut } = repositoryOf(c);
      const noRunYet = late !== undefined || leftOut === true;
      // A required check that has not reported may be one ready's run of `ci` reports.
      const said = noRunYet && c.required ? ["lint"] : SHAPES[shape].toCome;
      if (toCome.sort().join() !== said.join()) told("to come", toCome);
      // A young draft waits for a workflow the project's other changes ran.
      const waits = noRunYet && c.draftAge < WORKFLOWS_WAIT_MS;
      if (checksStillRunning(drafted) && !waits) told("the draft reads running", drafted.items);
      if (summaryOf(drafted).overall === "red") told("the draft reads failed", drafted.items);

      vi.setSystemTime(READY);
      if (c.by !== "a person") await app.beforeReady(changeAt(true), NUMBER, github.pull());
      const times = [
        0,
        1_000,
        LATE,
        TRAILS - 1,
        TRAILS,
        60_000,
        90_000,
        WORKFLOWS_WAIT_MS - 1,
        WORKFLOWS_WAIT_MS,
      ];
      if (Number.isFinite(c.delay))
        times.push(c.delay - 1, c.delay, c.delay + RUNS_FOR - 1, c.delay + RUNS_FOR);
      for (const after of times.sort((a, b) => a - b)) {
        vi.setSystemTime(READY + after);
        if (c.restart) app = appOver(github, dir);
        const facts = await app.read(changeAt(github.pull().draft));
        const { overall } = summaryOf(facts);
        const right = overallOnceReady(c, after);
        if (overall !== right) told(`${after} ms after ready reads ${overall}`, facts.items);
        if (right === "pending" && after < appears(c)) held++;
        if (facts.items.some((item) => item.onReady)) told("still to come once ready", facts.items);
        if (checksThatRan(facts.items).some((item) => item.awaited)) told("ran", facts.items);
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    // Every case of a repository that starts something on ready was seen waiting for it.
    if (shape !== "nothing starts on ready" && shape !== "a workflow its paths leave out")
      expect(held).toBeGreaterThan(casesOf(shape).length);
    else if (shape === "nothing starts on ready") expect(held).toBe(0);
  });
});

describe("a draft marked ready", () => {
  const c: Case = {
    shape: "some checks skipped on the draft",
    beside: "another workflow passed",
    required: false,
    by: "the app",
    restart: false,
    delay: Number.POSITIVE_INFINITY,
    outcome: "success",
    draftAge: 3 * 3_600_000,
  };

  /** The app that read the draft, over a GitHub whose answers `instead` can change. */
  async function drafted(instead: (path: string) => unknown) {
    const github = githubOf(c);
    const { read } = github;
    github.read = async (path) => (await instead(path)) ?? read(path);
    const app = appOver(github, scratchDir("fm-draft-once-ready-"));
    vi.setSystemTime(READY - 1_000);
    await app.read(changeAt(true));
    vi.setSystemTime(READY);
    return { app, github };
  }

  // A read can trail the ready request; one a minute later means a person took it back.
  it("reads as a draft again once a person returned it to one", async () => {
    const draft = { number: NUMBER, draft: true, head: { sha: HEAD }, merge_commit_sha: MERGE };
    const { app, github } = await drafted((path) =>
      path.endsWith(`/pulls/${NUMBER}`) ? draft : undefined,
    );
    await app.beforeReady(changeAt(true), NUMBER, github.pull());
    vi.setSystemTime(READY + 59_999);
    expect((await app.read(changeAt(true))).items).toContainEqual(
      expect.objectContaining({ name: "ci (not started)", state: "pending" }),
    );
    vi.setSystemTime(READY + 60_000);
    const { items } = await app.read(changeAt(true));
    expect(items.filter(startsOnReady).map((item) => item.name)).toEqual(["lint"]);
    expect(items.map((item) => item.name)).not.toContain("ci (not started)");
  });

  // What starts on ready is unknown then, which is not that nothing does.
  it("never passes while GitHub refuses the workflow files, and waits once it gives them", async () => {
    let refuses = false;
    const { app } = await drafted((path) => {
      if (refuses && path.includes("/contents/"))
        throw new ForgeError("permission", "GitHub answered 403: Resource not accessible");
      return undefined;
    });
    refuses = true;
    const refused = await app.read(changeAt(false));
    expect(refused.complete).toBe(false);
    expect(refused.problem).toContain("workflow files");
    expect(summaryOf(refused).overall).toBe("pending");
    refuses = false;
    expect((await app.read(changeAt(false))).items).toContainEqual(
      expect.objectContaining({ name: "ci (not started)", state: "pending" }),
    );
  });
});
