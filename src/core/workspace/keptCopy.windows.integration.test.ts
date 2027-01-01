import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

/**
 * Issue #3684 on Windows, where Git hides a working copy's `.git` file and
 * Windows refuses a plain write over a hidden one: the renewal
 * (`worktreeRegistration.ts`) has to put a new link there, and a kept copy
 * whose link it could not replace is thrown away with its `node_modules`.
 * Runs on real Windows only (.github/windows-tests/kept-copy.yml); what each
 * kind of leftover does is `worktreeRegistration.test.ts`'s.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git throughout, and a Windows git starts several times slower than a Mac's.
const TIMEOUT_MS = 120_000;

describe.runIf(process.platform === "win32")("a kept working copy on Windows", () => {
  it(
    "goes to the next task with its node_modules and none of the closed task's git settings",
    async () => {
      // The long name, as the app's own folder has: a hosted runner's temporary folder is a short one (RUNNER~1).
      const root = realpathSync.native(scratchDir("infinitary-kept-copy-"));
      const project = join(root, "project");
      mkdirSync(project);
      await git(project, ["init", "-q", "-b", "main"]);
      await git(project, ["config", "user.name", "Project"]);
      await git(project, ["config", "user.email", "project@example.invalid"]);
      await git(project, ["remote", "add", "origin", "https://project.invalid/rivet.git"]);
      writeFileSync(join(project, ".gitignore"), "node_modules/\n");
      writeFileSync(join(project, "rivet.txt"), "one\n");
      await git(project, ["add", "-A"]);
      await git(project, ["commit", "-q", "-m", "feat: one"]);

      const workspace = new WorkspaceService(appPathsFor(join(root, "app")));
      const closed = await workspace.createTaskWorktree("aaaa1111", project);
      const dependency = join("node_modules", "dep", "index.js");
      mkdirSync(dirname(join(closed.cwd, dependency)), { recursive: true });
      writeFileSync(join(closed.cwd, dependency), "module.exports = 42;\n");
      await git(closed.cwd, ["config", "extensions.worktreeConfig", "true"]);
      const gate = "https://closed.invalid/gate.git";
      await git(closed.cwd, ["config", "--worktree", "remote.origin.pushurl", gate]);
      await git(closed.cwd, ["config", "--worktree", "user.name", "Closed"]);
      expect(await git(closed.cwd, ["remote", "get-url", "--push", "origin"])).toBe(gate);
      await workspace.retireTaskWorktree(closed);
      await workspace.poolSettled();

      const next = await workspace.createTaskWorktree("bbbb2222", project);

      expect(next.acquired?.source).toBe("pool");
      expect(readFileSync(join(next.cwd, dependency), "utf8")).toBe("module.exports = 42;\n");
      expect(await git(next.cwd, ["remote", "get-url", "--push", "origin"])).toBe(
        "https://project.invalid/rivet.git",
      );
      expect(await git(next.cwd, ["config", "user.name"])).toBe("Project");
      expect(await git(next.cwd, ["status", "--porcelain"])).toBe("");
    },
    TIMEOUT_MS,
  );
});
