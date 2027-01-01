import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { destination, move, oldHome, sh } from "../../../tests/helpers/homeMoveHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { recordUnpushedUnwatched } from "../orchestrator/checkedOutHead";
import { branchGone } from "../orchestrator/missingFolder";
import { openDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { TaskWriter } from "../tasks/taskWriter";
import { STANDBY_COPY, STANDBY_DIR } from "./keeper";
import { neverSentLines } from "./stepDown";
import { readTakeOverAnswer, TakeOverHere, writeTakeOverAsk } from "./takeOver";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 30_000 });

type OldHome = ReturnType<typeof oldHome>;
type Destination = ReturnType<typeof destination>;

/** Takes over at `to` from the copy it kept of `old`, and gives the answer to the ask. */
async function takesOver(
  old: OldHome,
  to: Destination,
  projects = () => [{ id: "r1", path: old.project }],
  name = "MacBook Pro",
) {
  // The copy that computer kept: the record, and no working copy.
  const workDir = scratchDir("infinitary-take-over-work-");
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  mkdirSync(copy, { recursive: true });
  for (const each of ["firstmate.db", "crewmates", "devices"])
    cpSync(join(old.userData, each), join(copy, each), { recursive: true });
  const { outgoing } = move(old, to, { projects, ownName: async () => name });
  const where = { stream: randomUUID(), seq: 3, at: Date.now() };
  writeFileSync(join(workDir, STANDBY_DIR, "state.json"), JSON.stringify({ version: 1, ...where }));
  writeFileSync(
    join(workDir, STANDBY_DIR, "home.json"),
    JSON.stringify({ ...(await outgoing.takeOverFacts()), ...where, copies: [] }),
  );

  const here = new TakeOverHere({
    workDir,
    own: async () => ({ deviceId: "mini", name: "Mac mini" }),
    homeNumber: () => 1,
    inReach: () => false,
    firstMateHere: () => to.incoming.firstMateRunning(),
    filesOf: (id) => to.incoming.filesOf(id),
    arrive: (order) => to.incoming.takeOver(order),
    started: () => {},
    log: () => {},
  });
  onTestFinished(() => here.dispose());
  writeTakeOverAsk(workDir, { version: 1, id: randomUUID(), at: Date.now() });
  here.start();
  await vi.waitFor(
    () => expect(["started", "refused"]).toContain(readTakeOverAnswer(workDir)?.state),
    { timeout: 25_000 },
  );
  return readTakeOverAnswer(workDir);
}

/** A home whose started task pushed one commit and made two more only there. */
function partlyPushed() {
  const old = oldHome();
  const lives = join(scratchDir("infinitary-take-over-lives-"), "website.git");
  const worktreeDir = join(old.userData, "worktrees", "task-1");
  sh(old.project, "worktree", "add", "-q", worktreeDir, "fm/task-1");
  const commit = (message: string) => {
    sh(worktreeDir, "commit", "-q", "--allow-empty", "-m", message);
    return sh(worktreeDir, "rev-parse", "HEAD");
  };
  const pushed = commit("feat: draw the footer");
  sh(old.project, "clone", "-q", "--bare", old.project, lives);
  sh(old.project, "remote", "set-url", "origin", lives);
  const commits = [commit("fix: align the links"), commit("fix: the narrow width")];
  const before = openDatabase(old.userData);
  new TaskWriter({ db: before }).patch("task-1", {
    repoDir: old.project,
    worktreeDir,
    branch: "fm/task-1",
  });
  new TaskService({ db: before }).delivery.recordChangeEvidence("task-1", {
    headSha: pushed,
    unpushed: { pushed, head: commits[1] as string, commits },
  });
  before.close();
  return { old, pushed, commits };
}

/**
 * Intent: #2613. A takeover brought the record over and not the started
 * work: the task had no folder and no branch, and nobody was told. The whole
 * takeover from a kept copy, from the ask to its answer.
 */
it("a takeover brings a started task back at what it pushed, and its answer names the commits only the old computer has", async () => {
  const { old, pushed, commits } = partlyPushed();
  const to = destination();
  const answer = await takesOver(old, to);
  expect(answer?.state).toBe("started");
  expect(answer?.text).toContain(
    `Some work is only on MacBook Pro: ${old.key} "Fix the footer" (2 unpushed commits).`,
  );
  const landed = openDatabase(to.homeData);
  const record = new TaskService({ db: landed }).get("task-1");
  landed.close();
  expect(record?.worktreeDir).toBe(join(to.homeData, "worktrees", "task-1"));
  expect(sh(record?.worktreeDir as string, "rev-parse", "HEAD")).toBe(pushed);
  // Merge stays held on the last reading the old home made.
  expect(record?.delivery?.unpushed?.commits).toEqual(commits);
});

/**
 * Intent: #2613. A crewmate that pushed its branch and had opened no pull
 * request was brought back with nothing said of the commits it made since:
 * unpushed commits were read only past a pull request's version.
 */
it("a takeover names the commits past a pushed branch that has no pull request yet", async () => {
  const { old, pushed } = partlyPushed();
  const before = openDatabase(old.userData);
  const tasks = new TaskService({ db: before });
  tasks.delivery.recordChangeEvidence("task-1", { headSha: undefined, unpushed: undefined });
  sh(old.project, "fetch", "-q", "origin");
  sh(old.project, "update-ref", "refs/remotes/origin/fm/task-1", pushed);
  await recordUnpushedUnwatched(tasks, "task-1", () => false);
  before.close();
  const answer = await takesOver(old, destination());
  expect(answer?.text).toContain(
    `Some work is only on MacBook Pro: ${old.key} "Fix the footer" (2 unpushed commits).`,
  );
});

/**
 * Intent: #2613. A project that could not take its own folder's name landed
 * beside it, and its tasks were matched to the folder it did not take: none
 * was brought back, each told that no pushed branch of it was found. Two
 * projects of one name land here, with an earlier stay's folder there or not.
 */
it.each([
  { there: "an earlier stay's folder", taken: true },
  { there: "nothing", taken: false },
])(
  "each task comes back in its own project when two share a folder name and $there stands there",
  async ({ taken }) => {
    const old = oldHome();
    const second = join(old.userData, "fleet", "website");
    mkdirSync(join(old.userData, "fleet"));
    sh(old.userData, "clone", "-q", old.project, second);
    const root = scratchDir("infinitary-take-over-lives-");
    const before = openDatabase(old.userData);
    // A record opens with a started task that has no folder put back as never started.
    new TaskWriter({ db: before }).patch("task-1", {
      worktreeDir: join(old.userData, "worktrees", "task-1"),
    });
    const tasks = new TaskService({ db: before });
    seedTask(tasks, { id: "task-2", title: "Fix the header", status: "idle" });
    const pushed = new Map<string, string>();
    for (const [id, project] of [
      ["task-1", old.project],
      ["task-2", second],
    ] as const) {
      const branch = `inf/of-${id}`;
      const worktreeDir = join(old.userData, "worktrees", id);
      sh(project, "worktree", "add", "-q", "-b", branch, worktreeDir);
      sh(
        worktreeDir,
        ...["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"],
        ...["commit", "-q", "--allow-empty", "-m", `feat: of ${id}`],
      );
      pushed.set(id, sh(worktreeDir, "rev-parse", "HEAD"));
      const lives = join(root, `${id}.git`);
      sh(project, "clone", "-q", "--bare", project, lives);
      sh(project, "remote", "set-url", "origin", lives);
      new TaskWriter({ db: before }).patch(id, { repoDir: project, worktreeDir, branch });
    }
    before.close();
    const to = destination();
    const plain = join(to.homeData, "fleet", "website");
    if (taken) {
      mkdirSync(plain, { recursive: true });
      writeFileSync(join(plain, "earlier.txt"), "an earlier stay's own\n");
    }

    const answer = await takesOver(old, to, () => [
      { id: "r1", path: old.project },
      { id: "r2", path: second },
    ]);

    expect(answer?.text).not.toContain("Some work is only on");
    const landed = openDatabase(to.homeData);
    const records = new TaskService({ db: landed });
    for (const id of ["task-1", "task-2"]) {
      const record = records.get(id);
      expect(sh(record?.worktreeDir as string, "rev-parse", "HEAD"), id).toBe(pushed.get(id));
      expect(sh(record?.repoDir as string, "remote", "get-url", "origin"), id).toBe(
        join(root, `${id}.git`),
      );
    }
    landed.close();
    if (taken) expect(readdirSync(plain)).toEqual(["earlier.txt"]);
  },
);

/**
 * Intent: #2613. Work that never came to the second computer was named as
 * only there once a third took over, and the first computer, taking the first
 * mate back, no longer opened its tasks in the folders that still held them.
 */
it("after a second takeover the work is still named where it is, and the first computer goes on in its own folders", async () => {
  const { old, commits } = partlyPushed();
  const never = join(old.userData, "worktrees", "task-2");
  sh(old.project, "worktree", "add", "-q", "-b", "inf/never-pushed", never, "main");
  sh(never, "commit", "-q", "--allow-empty", "-m", "feat: draw the header");
  writeFileSync(join(never, "draft.txt"), "never committed\n");
  const before = openDatabase(old.userData);
  const key = seedTask(new TaskService({ db: before }), {
    id: "task-2",
    title: "Fix the header",
    status: "idle",
    repoDir: old.project,
    worktreeDir: never,
    branch: "inf/never-pushed",
  }).key;
  before.close();
  const onlyThere =
    `Some work is only on MacBook Pro: ${old.key} "Fix the footer" (2 unpushed commits) ` +
    `and ${key} "Fix the header" (no pushed branch of it was found).`;

  const second = destination();
  expect((await takesOver(old, second))?.text).toContain(onlyThere);
  const there = openDatabase(second.homeData);
  const project = new TaskService({ db: there }).get("task-1")?.repoDir as string;
  // What it would say was only in its folders, had it come back to a third.
  const neverSent = neverSentLines(there, Date.now());
  there.close();
  expect(neverSent).toEqual([]);

  const from = { ...old, userData: second.homeData, homeDir: second.homeDir, project };
  const third = destination();
  // The first computer's folders are no more on this one's disk than its record is.
  renameSync(old.userData, `${old.userData}-away`);
  const atThird = await takesOver(from, third, undefined, "Mac mini");
  renameSync(`${old.userData}-away`, old.userData);
  expect(atThird?.text).toContain(onlyThere);
  expect(atThird?.text).not.toContain("only on Mac mini");
  const landed = openDatabase(third.homeData);
  const told = new TaskService({ db: landed }).timeline("task-2").at(-1)?.text;
  landed.close();
  expect(told).toContain(`Its work is on MacBook Pro, in ${never}.`);

  const again = destination(undefined, undefined, undefined, undefined, undefined, undefined, old);
  const atFirst = await takesOver(from, again, undefined, "Mac mini");
  expect(atFirst?.state).toBe("started");
  expect(atFirst?.text).not.toContain("Some work is only on");
  const home = openDatabase(old.userData);
  const records = new TaskService({ db: home });
  const [footer, header] = [records.get("task-1"), records.get("task-2")];
  const clicks = [footer, header].map((record) => record && branchGone(record));
  home.close();
  expect(footer?.worktreeDir).toBe(join(old.userData, "worktrees", "task-1"));
  expect(sh(footer?.worktreeDir as string, "rev-parse", "HEAD")).toBe(commits[1]);
  expect(header?.worktreeDir).toBe(never);
  expect(readFileSync(join(never, "draft.txt"), "utf8")).toBe("never committed\n");
  // The project was cloned again apart from its older folder, which has their branches: a local Merge keeps its card.
  expect(footer?.repoDir).toBe(join(old.userData, "fleet", "website"));
  expect(clicks).toEqual([true, true]);
});
