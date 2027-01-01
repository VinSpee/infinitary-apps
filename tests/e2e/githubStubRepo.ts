/**
 * The git repository behind a project the GitHub stand-in serves.
 * @journey-area src/core/forge/providers/github/
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { GitHubStub } from "./githubStubTypes";

/**
 * A real git repository the app manages as a project on GitHub: the
 * direct-pr specs' working folder. Its origin is recorded on the repos row;
 * nothing here pushes anywhere.
 */
export function seedRepo(userDataDir: string): {
  repoDir: string;
  branchHead: (branch: string) => string;
} {
  const repoDir = join(userDataDir, "repo");
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" }).toString();
  git("init", "--initial-branch=main", repoDir);
  git("-C", repoDir, "config", "user.name", "Test");
  git("-C", repoDir, "config", "user.email", "test@localhost");
  git("-C", repoDir, "commit", "--allow-empty", "-m", "init");
  return {
    repoDir,
    branchHead: (branch: string) => git("-C", repoDir, "rev-parse", `refs/heads/${branch}`).trim(),
  };
}

/**
 * Give the stand-in a repository of its own for a project's folder, as GitHub has: a bare copy
 * the folder's origin reaches through git's `insteadOf`, whose branches the stand-in reads,
 * merges into and deletes. A folder that stands in for its own origin refuses a merge whenever
 * the app's git holds its index lock, such as the folder refresh after the merge before
 * (`WorkspaceService.refreshManagedCheckout`); a bare repository has no index. Answers git in it.
 */
export function hostRepo(
  github: GitHubStub,
  repoDir: string,
  origin: string,
): (...args: string[]) => string {
  const hosted = `${repoDir}-on-github.git`;
  const run = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  run(repoDir, "clone", "--quiet", "--bare", ".", hosted);
  run(repoDir, "remote", "add", "origin", origin);
  run(repoDir, "config", `url.${hosted}.insteadOf`, origin);
  run(repoDir, "fetch", "--quiet", "origin");
  run(repoDir, "remote", "set-head", "origin", "--auto");
  github.headOf((branch) => run(hosted, "rev-parse", `refs/heads/${branch}`));
  // A push git was not told to force takes only a version main can fast-forward to.
  github.onPutIn((sha) => {
    run(hosted, "push", "--quiet", ".", `${sha}:refs/heads/main`);
  });
  github.onBranchDelete((branch) => {
    run(hosted, "update-ref", "-d", `refs/heads/${branch}`);
  });
  return (...args) => run(hosted, ...args);
}
