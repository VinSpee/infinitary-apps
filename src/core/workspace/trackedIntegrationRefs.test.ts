import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import { git, inheritWorktreeRemotes, taskRemoteName } from "./git";

// Integration budget (docs/test-cohorts/remote-default-branches.md): real git.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * A task with one commit of its own, in a project whose remotes are `origin`
 * and the task's own, named as the app names it, with a slash. Only the
 * task's remote is fetched, so `origin` never hears of what merged.
 */
async function taskWithItsOwnRemote() {
  const { workspace, paths } = await service();
  const repo = paths.defaultWorkspaceDir;
  const home = scratchDir("infinitary-remote-");
  await git(home, ["init", "--bare", "--initial-branch=main"]);
  await git(repo, ["remote", "add", "origin", home]);
  await git(repo, ["push", "--set-upstream", "origin", "main"]);
  await git(repo, ["remote", "set-head", "origin", "main"]);
  const task = await workspace.createTaskWorktree("ownremote");
  await inheritWorktreeRemotes(repo, task.cwd);
  const remote = taskRemoteName(task.branch);
  await git(repo, ["fetch", remote]);
  await git(repo, ["remote", "set-head", remote, "main"]);
  writeFileSync(join(task.cwd, "meter.txt"), "fixed\n");
  await git(task.cwd, ["add", "-A"]);
  await git(task.cwd, ["commit", "-m", "fix: the meter"]);
  return { workspace, repo, home, task, remote };
}

// #2411: reading each remote's default branch by the remote's name keeps the
// answer for a name with a slash in it, which every task's own remote has.
it("counts a task's commit as its own until its own remote's default branch holds it", async () => {
  const { workspace, repo, home, task, remote } = await taskWithItsOwnRemote();
  // This remote declares no default branch; the tag only has the name such a ref would have.
  await git(repo, ["remote", "add", "never-fetched", home]);
  await git(repo, ["update-ref", "refs/tags/refs/remotes/never-fetched/HEAD", task.branch]);

  await git(task.cwd, ["push", remote, `${task.branch}:someone-elses`]);
  await git(repo, ["fetch", remote]);
  expect(await workspace.taskWorkStatus(task)).toEqual({ dirty: false, unlandedCommits: 1 });

  await git(task.cwd, ["push", remote, `${task.branch}:main`]);
  await git(repo, ["fetch", remote]);
  expect(await workspace.taskWorkStatus(task)).toEqual({ dirty: false, unlandedCommits: 0 });
});

// #2411: a project's clone can hold tens of thousands of remote branches, and
// listing them all held a Careful builder's report for minutes on a busy Mac.
it("reads a task's own commits without visiting the project's other remote branches", async () => {
  const { workspace, repo, task, remote } = await taskWithItsOwnRemote();
  const others = ["origin", remote].flatMap((name) =>
    [1, 2, 3].map((n) => `refs/remotes/${name}/inf/other-task-${n}`),
  );
  await git(repo, ["update-ref", "--stdin"], {
    input: others.map((ref) => `create ${ref} ${task.branch}\n`).join(""),
  });

  const trace = join(scratchDir("infinitary-ref-trace-"), "refs.log");
  vi.stubEnv("GIT_TRACE_REFS", trace);
  const status = await workspace.taskWorkStatus(task);
  vi.unstubAllEnvs();

  expect(status).toEqual({ dirty: false, unlandedCommits: 1 });
  const visited = readFileSync(trace, "utf8");
  expect(visited).toContain(`refs/remotes/${remote}/HEAD`);
  expect(others.filter((ref) => visited.includes(ref))).toEqual([]);
});
