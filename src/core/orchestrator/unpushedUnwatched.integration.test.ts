import { execFileSync } from "node:child_process";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type * as TaskClone from "../workspace/taskClone";
import type * as CheckedOutHead from "./checkedOutHead";
import { recordUnpushedUnwatched } from "./checkedOutHead";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("../workspace/gitProcess", async (importOriginal) =>
  (await import("../../../tests/helpers/trackedGit")).trackedGitProcess(importOriginal),
);
const bringing = vi.hoisted(() => ({ out: undefined as Promise<undefined> | undefined }));
vi.mock("../workspace/taskClone", async (importOriginal) => {
  const real = await importOriginal<typeof TaskClone>();
  return {
    ...real,
    syncTaskClone: (...args: Parameters<typeof real.syncTaskClone>) =>
      bringing.out ?? real.syncTaskClone(...args),
  };
});
vi.mock("./checkedOutHead", async (importOriginal) => {
  const real = await importOriginal<typeof CheckedOutHead>();
  return { ...real, recordUnpushedUnwatched: vi.fn(real.recordUnpushedUnwatched) };
});
vi.setConfig({ testTimeout: 15_000 });
fakeCrewTimersEachTest();

/** A started task that pushed its branch once, and what its crewmate does in its folder. */
async function pushedOnce() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { realWorkspace: true });
  const project = gitRepo("meter");
  const bare = scratchDir("infinitary-origin-");
  execFileSync("git", ["init", "--bare", "--quiet", bare]);
  execFileSync("git", ["-C", project.dir, "remote", "add", "origin", bare]);
  execFileSync("git", ["-C", project.dir, "push", "--quiet", "origin", "main"]);
  const { repo } = await h.repos.setup({ kind: "adopt", path: project.dir, name: "meter" });
  const { taskId, started } = await h.supervisor.intake.commission({
    title: "Ship the meter",
    intent: intentOf("Ship the meter fix"),
    repoId: repo.id,
  });
  await started;
  await tick();
  const { worktreeDir, branch } = h.tasks.get(taskId) ?? {};
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", worktreeDir as string, "-c", "user.name=T", "-c", "user.email=t@localhost", ...args],
      { encoding: "utf8" },
    ).trim();
  const commit = (message: string) => {
    git("commit", "--quiet", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const push = () => git("push", "--quiet", "origin", branch as string);
  const pushed = commit("fix: read the meter");
  push();
  return {
    h,
    taskId,
    branch: branch as string,
    commit,
    push,
    pushed,
    unpushed: () => h.tasks.get(taskId)?.delivery?.unpushed,
    endTurn: (text: string) => endTurn(crewmate, taskId, text),
    goOn: async () => {
      await h.supervisor.steer.steerCrewmate(taskId, "Go on.");
      await tick();
    },
  };
}

/**
 * Intent: #2613, a takeover names each task whose commits did not arrive.
 * It reads them from the record, which counted only commits past a version
 * the check watch reads, so a pushed branch it does not watch had none.
 */
describe("the unpushed commits of a pushed branch the check watch does not read", () => {
  it("are on the record once the turn that made them ends, and leave it once pushed", async () => {
    const task = await pushedOnce();
    const later = [task.commit("fix: the night reading"), task.commit("fix: the day reading")];

    await task.endTurn("Two more commits to push.");
    await vi.waitFor(() =>
      expect(task.unpushed()).toEqual({
        pushed: task.pushed,
        head: later[1],
        commits: [later[1], later[0]],
      }),
    );

    task.push();
    await task.goOn();
    await task.endTurn("Pushed.");
    await vi.waitFor(() => expect(task.unpushed()).toBeUndefined());
  });

  it("are counted after a plain Git host's version is on record, and leave it once pushed", async () => {
    const task = await pushedOnce();
    // What opening the change records there: a label and a version, and never a number.
    task.h.tasks.delivery.recordChangeEvidence(task.taskId, {
      changeLabel: task.branch,
      headSha: task.pushed,
    });
    const later = task.commit("fix: the night reading");

    await task.endTurn("One more commit to push.");
    await vi.waitFor(() =>
      expect(task.unpushed()).toEqual({ pushed: task.pushed, head: later, commits: [later] }),
    );

    task.push();
    await task.goOn();
    await task.endTurn("Pushed.");
    await vi.waitFor(() => expect(task.unpushed()).toBeUndefined());
  });

  it.each(["comes out", "fails to come out"])(
    "are read only once the work of a copy inside a container %s",
    async (how) => {
      const task = await pushedOnce();
      const read = vi.mocked(recordUnpushedUnwatched);
      read.mockClear();
      let comesOut = () => {};
      let fails = () => {};
      bringing.out = new Promise((resolve, reject) => {
        comesOut = () => resolve(undefined);
        fails = () => reject(new Error("the container is gone"));
      });
      onTestFinished(() => {
        bringing.out = undefined;
      });

      await task.endTurn("Committed inside.");
      expect(read).not.toHaveBeenCalled();

      const later = task.commit("fix: the night reading");
      if (how === "comes out") comesOut();
      else fails();
      await vi.waitFor(() =>
        expect(task.unpushed()).toEqual({ pushed: task.pushed, head: later, commits: [later] }),
      );
    },
  );
});
