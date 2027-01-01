import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { adoptHere, gitProject, placedWorldHooks, world } from "../../../tests/helpers/placedWorld";
import { git } from "../workspace/git";

// Integration budget (docs/test-cohorts/foreign-folders.md): two sides over their real connection, and real git.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

// The plan after outside report #3591, point b: once its link returns, a home
// clears what a computer holds for tasks the home has no record of, and a
// person's folder under tasks/ was taken for one of those.
it("leaves a person's folders on a joined computer when its home's link returns, and clears an old task's", async () => {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)));
  const home = at.home();
  await adoptHere(home.repos, project.home);
  await home.drop();
  await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);

  const tasks = join(at.dataDir, "tasks");
  const copies = join(at.dataDir, "worktrees");
  // The last name is under both, so the home closes and removes a task by it.
  const folders = [
    join(tasks, "my-notes"),
    join(tasks, "my.notes"),
    join(copies, "my-notes-too"),
    join(tasks, "my-both"),
    join(copies, "my-both"),
  ];
  for (const dir of folders) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plan.txt"), "typed by hand\n");
  }
  const worktree = join(copies, "my-ignored");
  writeFileSync(join(project.home, ".git", "info", "exclude"), ".env.local\n");
  await git(project.home, ["worktree", "add", "--quiet", "-b", "my/ignored", worktree]);
  writeFileSync(join(worktree, ".env.local"), "KEY=1\n");
  const old = join(tasks, "0f1e2d3c");
  mkdirSync(old);
  writeFileSync(join(old, "state.json"), '{"turn":3,"seq":41,"kept":41,"closed":true}\n');

  await home.listen();
  await at.inReach();
  // The home closes, reads and removes each name the computer lists: the old task, and
  // the three among the working copies. It lists neither name that is under tasks/ alone.
  const asked = (order: string) => at.ordered.filter((channel) => channel === order).length;
  await expect
    .poll(() => [asked("inf:working-copy:status"), asked("inf:session:remove")], {
      timeout: 20_000,
    })
    .toEqual([4, 4]);
  // Its stop waits for every order it still answers, so nothing can go after the reads below.
  await at.stopComputer();
  expect(existsSync(old)).toBe(false);

  for (const dir of folders) {
    expect(readdirSync(dir), dir).toEqual(["plan.txt"]);
    expect(readFileSync(join(dir, "plan.txt"), "utf8"), dir).toBe("typed by hand\n");
  }
  expect(readFileSync(join(worktree, ".env.local"), "utf8")).toBe("KEY=1\n");
});
