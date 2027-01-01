import { execFileSync } from "node:child_process";

/**
 * A commit in `repoDir` whose parent, `missing`, is not there: what a clone
 * holds once it lost some of a branch's objects. `git commit-tree` refuses to
 * write one, so its text is stored as it stands.
 */
export function commitWithoutParent(repoDir: string, missing: string): string {
  const git = (input: string, ...args: string[]) =>
    execFileSync("git", ["-C", repoDir, ...args], { input, encoding: "utf8" }).trim();
  const tree = git("", "mktree");
  const by = "Test <test@localhost> 1700000000 +0000";
  return git(
    `tree ${tree}\nparent ${missing}\nauthor ${by}\ncommitter ${by}\n\nbatch with a lost parent\n`,
    ...["hash-object", "-t", "commit", "-w", "--stdin", "--literally"],
  );
}
