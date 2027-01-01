import { expect, it, vi } from "vitest";
import { METER_ORIGIN, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { AT, change, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { practiceAt } from "../../../tests/helpers/practiceAt";
import { type CombineInput, combine, pushAhead, pushBatch, pushRef } from "./combine";

// Intent: the ask this file came with. On a busy Mac a fetch of a real pass ran below the UI and
// was held back past its 30-second limit with a second of work done, so the pass lost its work.
// So a real pass reaches the project's place at a program's usual priority, and so does a practice
// run while a batch that came due waits for its tries. INF-24958's ask adds one: "A change's first
// try runs its Git work at normal priority, not the app's low priority; repeat tries keep today's
// priority." Any other practice run stays below the UI, as does all other git with no time limit.

/**
 * Each git the app started: its arguments, and whether below the UI. A fetch answers the commit it
 * read and writes no ref, so the ref that commit is then kept at is added to its arguments.
 */
const { started, BELOW } = vi.hoisted(() => ({
  started: [] as { belowUi: boolean; args: string; read?: string }[],
  BELOW: "/usr/bin/env",
}));

// Marks what the product runs below the UI on any system, and runs it at this run's own priority.
vi.mock("../utilityQos", () => ({
  atUtilityQos: (file: string, args: readonly string[]) => ({ file: BELOW, args: [file, ...args] }),
}));
vi.mock("../workspace/gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("../workspace/gitProcess")>();
  return {
    ...real,
    runGitProcess: (...call: Parameters<typeof real.runGitProcess>) => {
      const git: (typeof started)[number] = {
        belowUi: call[0] === BELOW,
        args: call[1].join(" "),
      };
      const [, ref, commit = ""] = / update-ref (\S+) (\w{40})$/.exec(git.args) ?? [];
      const fetch = started.findLast(({ read }) => commit && read?.includes(commit));
      if (fetch) Object.assign(fetch, { args: `${fetch.args}:${ref}`, read: undefined });
      started.push(git);
      const ran = real.runGitProcess(...call);
      if (git.args.includes(" fetch "))
        void ran.then(
          (answer) => Object.assign(git, { read: answer }),
          () => undefined,
        );
      return ran;
    },
  };
});

// Integration budget (docs/test-cohorts/pass-priority.md): batches on real git against a bare host.
vi.setConfig({ testTimeout: 30_000 });

const REMOTE = / (fetch|ls-remote|push) /;

/** Whether each started git matching `which` ran below the UI, each answer once. */
const belowUi = (which: RegExp) => [
  ...new Set(started.filter(({ args }) => which.test(args)).map((git) => git.belowUi)),
];

const gauge = (at: Host, n: number) =>
  change(at, {
    taskId: `task-part${n}`,
    title: `feat(meter): read gauge ${n}`,
    files: { [`src/gauge${n}.ts`]: `export const gauge = ${n};\n` },
    approvedAt: 1_000 + n,
  });

it("fetches for a batch and for a first try at the usual priority, and writes the batch's commits below the UI", async () => {
  const at = host();
  run(at.home, "config", `url.${at.bare}.insteadOf`, METER_ORIGIN);
  const home = setup(undefined, {
    path: at.home,
    rebuilding: true,
    practice: true,
    // The stand-in's clock starts in 1970, which git reads as no date.
    combine: (input) => combine({ ...input, at: AT + input.at }),
  });
  home.host.branches.set("main", run(at.bare, "rev-parse", "main"));
  started.length = 0;
  await home.approve(gauge(at, 0));
  await vi.waitFor(() => expect(home.members()).toEqual(["task-part0"]), { timeout: 20_000 });
  // The commits it writes have no time limit, so nothing cuts them for running late.
  expect(belowUi(/ (merge-tree|commit-tree) /)).toEqual([true]);
  await home.approve(gauge(at, 1));
  await vi.waitFor(
    () => expect(belowUi(/ fetch .*task-part1:refs\/infinitary\/practice\//)).toEqual([false]),
    { timeout: 20_000 },
  );
  await home.pass();
  // What the practice run sends ahead ends here, or its git would count in the next test.
  await home.batches.fitted(REPO);

  expect(belowUi(/ fetch .*task-part0:refs\/infinitary\/batch\//)).toEqual([false]);
  expect(belowUi(/ fetch .*:refs\/infinitary\/batch\//)).toEqual([false]);
  expect(belowUi(/ fetch .*task-part1:refs\/infinitary\/practice\//)).toEqual([false]);
  expect(belowUi(/ commit-tree .*read gauge 1/)).toEqual([false]);
});

it("runs a change's first try at the usual priority, and its later tries only while a due batch waits for them", async () => {
  const at = host();
  const line = [0, 1, 2, 3].map((n) => gauge(at, n));
  const checking = gauge(at, 4);
  const none = undefined;
  const home = practiceAt(
    at,
    { line },
    [],
    none,
    none,
    none,
    none,
    none,
    none,
    (taskId) => taskId === checking.taskId,
  );
  /** How the run's gits went, for the branch of change `n` as for the rest. */
  const practiced = async (n: number) => {
    started.length = 0;
    await home.run();
    return {
      base: belowUi(/ fetch .*main:refs\/infinitary\/practice\//),
      branch: belowUi(new RegExp(` fetch .*task-part${n}:refs/infinitary/practice/`)),
      noLimit: belowUi(/ (merge-tree|commit-tree) /),
    };
  };
  /** The default branch gains work that clashes with change `n`, so those behind it are tried again. */
  const lands = (n: number) => {
    run(at.work, "checkout", "--quiet", "-B", "landed", "origin/main");
    write(at.work, `src/gauge${n}.ts`, "export const gauge = 'landed';\n");
    run(at.work, "add", "-A");
    run(at.work, "commit", "--quiet", "-m", `feat(meter): land gauge ${n}`);
    run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    run(at.work, "fetch", "--quiet", "origin");
  };
  const below = { base: [true], branch: [true], noLimit: [true] };
  expect(await practiced(3)).toEqual({ base: [false], branch: [false], noLimit: [false] });

  lands(0);
  expect(await practiced(3)).toEqual(below);

  lands(2);
  expect(await home.form(true)).toBeUndefined();
  expect(await practiced(3)).toEqual({ base: [false], branch: [false], noLimit: [true] });

  // One whose own checks still run is tried after the line, and no batch waits for it.
  await home.tryEarly(checking);
  expect(belowUi(/ fetch .*task-part4:refs\/infinitary\/practice\//)).toEqual([true]);

  const formed = await home.form(true);
  expect(formed?.members.map(({ taskId }) => taskId)).toEqual(["task-part1", "task-part3"]);
  lands(1);
  expect(await practiced(3)).toEqual(below);
});

it("reads a missing branch's listing at the priority of the combine that asks", async () => {
  const at = host();
  const gone = { ...gauge(at, 0), branch: "fm/gone" };
  const input: CombineInput = {
    repoDir: at.home,
    defaultBranch: "main",
    changes: [gone],
    at: AT,
  };
  for (const [practice, below] of [
    [{}, false],
    [{ scratch: "refs/infinitary/practice/", belowUi: true }, true],
  ] as const) {
    started.length = 0;
    const { leftOut } = await combine({ ...input, ...practice });
    expect(leftOut.map(({ change: left }) => left.taskId)).toEqual(["task-part0"]);
    expect(belowUi(/ ls-remote .*fm\/gone/)).toEqual([below]);
    expect(belowUi(REMOTE)).toEqual([below]);
  }
});

it("pushes a batch and a version to rebuild on at the usual priority, and what is sent ahead below the UI", async () => {
  const at = host();
  const head = run(at.home, "rev-parse", "HEAD");
  started.length = 0;
  await pushAhead({ repoDir: at.home, ref: "refs/infinitary/practice/ahead", commit: head });
  expect(belowUi(REMOTE)).toEqual([true]);
  started.length = 0;
  await pushBatch({ repoDir: at.home, branch: "infinitary-batch/one", head, expected: null });
  expect(belowUi(REMOTE)).toEqual([false]);
  started.length = 0;
  await pushRef({ repoDir: at.home, ref: "refs/infinitary/practice/told", head });
  expect(belowUi(REMOTE)).toEqual([false]);
  expect(run(at.bare, "rev-parse", "infinitary-batch/one")).toBe(head);
});
