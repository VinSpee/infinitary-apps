import { chmodSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

// Integration budget (docs/test-cohorts.md): real git, at the run's own priority.
vi.setConfig({ testTimeout: 15_000 });

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

describe("refreshManagedCheckout", () => {
  it("fast-forwards a clean default checkout from origin", async () => {
    const { workspace } = await service();
    const remoteDir = scratchDir("infinitary-refresh-remote-");
    const remote = join(remoteDir, "remote.git");
    await git(remoteDir, ["init", "--bare", remote]);
    const local = await workspace.ensureDefaultRepo();
    await git(local, ["remote", "add", "origin", remote]);
    await git(local, ["push", "-u", "origin", "main"]);
    await git(local, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    await git(local, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "remote change",
    ]);
    await git(local, ["push", "origin", "main"]);
    await git(local, ["reset", "--hard", "HEAD~1"]);
    expect(await workspace.refreshManagedCheckout(local)).toEqual({ refreshed: true });
    expect(await git(local, ["rev-parse", "HEAD"])).toBe(
      await git(local, ["rev-parse", "refs/remotes/origin/main"]),
    );
  });

  it("leaves a dirty default checkout untouched", async () => {
    const { workspace } = await service();
    const local = await workspace.ensureDefaultRepo();
    await git(local, ["remote", "add", "origin", "unused"]);
    writeFileSync(join(local, "dirty.txt"), "keep\n");
    expect(await workspace.refreshManagedCheckout(local)).toMatchObject({ refreshed: false });
    expect(await git(local, ["status", "--porcelain"])).toContain("dirty.txt");
  });

  /**
   * INF-549, the captain's words: "when a project folder couldn't be brought
   * up to date ... this needs to be corrected durably". The refusal names
   * which state stopped it, so the task the host files can say so.
   */
  describe("names why a folder was not brought up to date", () => {
    async function behindOrigin() {
      const { workspace, paths } = await service();
      const remote = join(scratchDir("infinitary-refresh-remote-"), "remote.git");
      await git(dirname(remote), ["init", "--bare", remote]);
      const local = await workspace.ensureDefaultRepo();
      await git(local, ["remote", "add", "origin", remote]);
      await git(local, ["push", "-u", "origin", "main"]);
      await git(local, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
      const commit = (message: string) =>
        git(local, [
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "-m",
          message,
        ]);
      await commit("feat: the merged change");
      await git(local, ["push", "origin", "main"]);
      const merged = await git(local, ["rev-parse", "HEAD"]);
      await git(local, ["reset", "--hard", "HEAD~1"]);
      return { workspace, paths, local, merged, commit };
    }

    /**
     * INF-14571: when the folder's fetch failed after a merge, the record kept
     * only "fetch-failed", so its repair could not tell a timeout from a git
     * error. The refusal says how the fetch failed, from git's exit and the
     * app's time limit, with git's own line.
     */
    describe("how its fetch failed", () => {
      /** The folder's copy of origin's main put back one commit, so the fetch has a ref to write. */
      async function trackingBehind() {
        const behind = await behindOrigin();
        const last = await git(behind.local, ["rev-parse", "HEAD"]);
        await git(behind.local, ["update-ref", "refs/remotes/origin/main", last]);
        return { ...behind, last };
      }

      it("git could not write the branch's copy", async () => {
        const { workspace, local, last } = await trackingBehind();
        // A fresh lock, as a git still running holds it; INF-14130 removes only an hour-old one.
        writeFileSync(join(local, ".git", "refs", "remotes", "origin", "main.lock"), "");
        expect(await workspace.refreshManagedCheckout(local)).toEqual({
          refreshed: false,
          cause: "fetch-failed",
          branch: "main",
          remote: last,
          fetch: {
            kind: "ref-update",
            said: expect.stringMatching(/^error: .*refs\/remotes\/origin\/main/),
          },
        });
      });

      it("git reached nothing where the project lives", async () => {
        const { workspace, local, last } = await trackingBehind();
        const gone = join(scratchDir("infinitary-refresh-gone-"), "gone.git");
        await git(local, ["remote", "set-url", "origin", gone]);
        expect(await workspace.refreshManagedCheckout(local)).toEqual({
          refreshed: false,
          cause: "fetch-failed",
          branch: "main",
          remote: last,
          fetch: {
            kind: "transport",
            said: `fatal: '${gone}' does not appear to be a git repository`,
          },
        });
      });

      it("the time limit stopped it", async () => {
        const { paths, local, last } = await trackingBehind();
        // Where the project lives answers only after the app's limit.
        const slow = join(scratchDir("infinitary-refresh-slow-"), "upload-pack");
        writeFileSync(slow, '#!/bin/sh\nsleep 30\nexec git-upload-pack "$@"\n');
        chmodSync(slow, 0o755);
        await git(local, ["config", "remote.origin.uploadpack", slow]);
        const limited = new WorkspaceService(paths, { fetchTimeoutMs: 1_000 });
        expect(await limited.refreshManagedCheckout(local)).toEqual({
          refreshed: false,
          cause: "fetch-failed",
          branch: "main",
          remote: last,
          fetch: { kind: "timeout" },
        });
      });
    });

    /**
     * INF-14571: a batch settles its changes one by one, and each asked for its
     * own fetch of the same folder. A change whose merged commit the folder
     * already holds is up to date without one: here where the project lives is
     * gone, so any fetch would refuse.
     */
    it("a merged version the folder already holds needs no fetch", async () => {
      const { workspace, local, merged } = await behindOrigin();
      const first = await git(local, ["rev-parse", "HEAD"]);
      expect(await workspace.refreshManagedCheckout(local, merged)).toEqual({ refreshed: true });
      const gone = join(scratchDir("infinitary-refresh-gone-"), "gone.git");
      await git(local, ["remote", "set-url", "origin", gone]);
      expect(await workspace.refreshManagedCheckout(local, first)).toEqual({ refreshed: true });
      expect(await workspace.refreshManagedCheckout(local, merged)).toEqual({ refreshed: true });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(merged);
      expect(await workspace.refreshManagedCheckout(local)).toMatchObject({
        cause: "fetch-failed",
        fetch: { kind: "transport" },
      });
    });

    it("edits of its own", async () => {
      const { workspace, local, merged } = await behindOrigin();
      writeFileSync(join(local, "draft.txt"), "the captain's draft\n");
      expect(await workspace.refreshManagedCheckout(local)).toEqual({
        refreshed: false,
        cause: "dirty",
        branch: "main",
        remote: merged,
        blocker: expect.any(String),
      });
      expect(await git(local, ["status", "--porcelain"])).toContain("draft.txt");
    });

    // #3276: a new edit must bring a new repair, so edits git status does not show name no blocker.
    it("edits inside a repository of its own, with no blocker to compare", async () => {
      const { workspace, local } = await behindOrigin();
      await git(local, ["init", "vendored"]);
      writeFileSync(join(local, "vendored", "draft.txt"), "the captain's draft\n");
      const refusal = await workspace.refreshManagedCheckout(local);
      expect(refusal).toMatchObject({ cause: "dirty" });
      expect(refusal).not.toHaveProperty("blocker");
    });

    // #3276's review: "a git setting can turn the digest off", since status then prints a stash count too.
    it("edits beside a stash that git status is set to count, with a blocker", async () => {
      const { workspace, local } = await behindOrigin();
      writeFileSync(join(local, "draft.txt"), "set aside\n");
      await git(local, ["stash", "--include-untracked"]);
      await git(local, ["config", "status.showStash", "true"]);
      writeFileSync(join(local, "draft.txt"), "the captain's draft\n");
      expect(await git(local, ["status", "--porcelain=v2"])).toContain("# stash 1");
      expect(await workspace.refreshManagedCheckout(local)).toMatchObject({
        cause: "dirty",
        blocker: expect.any(String),
      });
    });

    // #3276, "look again when the folder's branch or edits change": git status prints the same lines after each.
    it.each([
      {
        change: "another hunk of a partly staged file is staged",
        make: async (folder: string) => {
          writeFileSync(join(folder, ".git", "hunk.txt"), "one\ntwo\n");
          const id = await git(folder, ["hash-object", "-w", join(folder, ".git", "hunk.txt")]);
          await git(folder, ["update-index", "--cacheinfo", `100644,${id},hours.txt`]);
        },
      },
      {
        change: "a file is rewritten at the same size with its write time put back",
        make: async (folder: string) => {
          const file = join(folder, "hours.txt");
          const { atime, mtime } = statSync(file);
          writeFileSync(file, "one\ntwo\nsix!!\n");
          utimesSync(file, atime, mtime);
        },
      },
      {
        change: "the project's work goes into another branch at the same version",
        make: async (_folder: string, workInto: (branch: string) => void) => workInto("staging"),
      },
    ])("names another blocker once $change", async ({ make }) => {
      let branch = "main";
      const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-blocker-")), {
        workingBranch: () => branch,
      });
      const local = await workspace.ensureDefaultRepo();
      await git(local, ["remote", "add", "origin", join(local, "nowhere.git")]);
      await git(local, ["branch", "staging"]);
      await git(local, ["switch", "-c", "spike"]);
      const file = join(local, "hours.txt");
      writeFileSync(file, "one\n");
      await git(local, ["add", "hours.txt"]);
      writeFileSync(file, "one\ntwo\nthree\n");
      utimesSync(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
      const read = async () => {
        const refusal = await workspace.refreshManagedCheckout(local);
        if (refusal.refreshed) throw new Error("the folder was brought up to date");
        return refusal.blocker;
      };
      const status = await git(local, ["status", "--porcelain"]);
      const before = await read();
      expect(before).toEqual(expect.any(String));
      expect(await read()).toBe(before);
      await make(local, (into) => {
        branch = into;
      });
      expect(await git(local, ["status", "--porcelain"])).toBe(status);
      const after = await read();
      expect(after).toEqual(expect.any(String));
      expect(after).not.toBe(before);
    });

    it("fast-forwards the working branch and does not treat a folder on it as another branch", async () => {
      const userData = scratchDir("infinitary-ws-staging-");
      const workspace = new WorkspaceService(appPathsFor(userData), {
        workingBranch: () => "staging",
      });
      const remote = join(scratchDir("infinitary-refresh-staging-"), "remote.git");
      await git(dirname(remote), ["init", "--bare", remote]);
      const local = await workspace.ensureDefaultRepo();
      await git(local, ["remote", "add", "origin", remote]);
      await git(local, ["push", "-u", "origin", "main"]);
      await git(local, ["checkout", "-b", "staging"]);
      await git(local, [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "feat: on staging",
      ]);
      await git(local, ["push", "-u", "origin", "staging"]);
      const staging = await git(local, ["rev-parse", "HEAD"]);
      const main = await git(local, ["rev-parse", "main"]);
      await git(local, ["reset", "--hard", "HEAD~1"]);
      expect(await workspace.refreshManagedCheckout(local)).toEqual({ refreshed: true });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(staging);
      expect(await git(local, ["rev-parse", "main"])).toBe(main);
    });

    it("another branch, and no branch", async () => {
      const { workspace, local } = await behindOrigin();
      await git(local, ["checkout", "-b", "spike"]);
      expect(await workspace.refreshManagedCheckout(local)).toMatchObject({
        cause: "other-branch",
        branch: "main",
      });
      await git(local, ["checkout", "--detach"]);
      expect(await workspace.refreshManagedCheckout(local)).toMatchObject({ cause: "detached" });
    });

    it("commits that are not where the project lives", async () => {
      const { workspace, local, merged, commit } = await behindOrigin();
      await commit("chore: only in the folder");
      expect(await workspace.refreshManagedCheckout(local)).toEqual({
        refreshed: false,
        cause: "diverged",
        branch: "main",
        remote: merged,
      });
    });

    it("never removes the folder a task worked in place in", async () => {
      // A folder repair starts in the project's own folder (INF-549); a
      // failed start hands that folder back as its "worktree".
      const { workspace, local } = await behindOrigin();
      writeFileSync(join(local, "draft.txt"), "the captain's draft\n");
      await workspace.removeTaskWorktree({
        taskId: "fold1111",
        cwd: local,
        branch: "",
        repoDir: local,
      });
      expect(readFileSync(join(local, "draft.txt"), "utf8")).toBe("the captain's draft\n");
      expect(await git(local, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    });

    it("reads the folder current only when clean, on the branch and at or past the merged version", async () => {
      const { workspace, local, merged } = await behindOrigin();
      expect(await workspace.folderCurrent(local, "main", merged)).toBe(false);
      await git(local, ["merge", "--ff-only", merged]);
      writeFileSync(join(local, "draft.txt"), "the captain's draft\n");
      expect(await workspace.folderCurrent(local, "main", merged)).toBe(false);
      rmSync(join(local, "draft.txt"));
      expect(await workspace.folderCurrent(local, "main", merged)).toBe(true);
      // With no merged version known, origin's branch as last fetched stands in.
      expect(await workspace.folderCurrent(local, "main")).toBe(true);
      await git(local, ["checkout", "-b", "spike"]);
      expect(await workspace.folderCurrent(local, "main", merged)).toBe(false);
    });

    /**
     * INF-572, the captain's approved plan: a merge's update on a folder
     * that is not there says "it is missing", and one git cannot read says
     * so, never that it does not know where the project lives.
     */
    it("a folder that is gone, and one git cannot read", async () => {
      const { workspace, local } = await behindOrigin();
      rmSync(join(local, ".git"), { recursive: true, force: true });
      expect(await workspace.refreshManagedCheckout(local)).toEqual({
        refreshed: false,
        cause: "unreadable",
      });
      rmSync(local, { recursive: true, force: true });
      expect(await workspace.refreshManagedCheckout(local)).toEqual({
        refreshed: false,
        cause: "missing",
      });
      expect(await workspace.folderDefaultBranch(local)).toBe("");
    });

    /**
     * INF-14995: a shared folder whose config said `core.bare=true` failed
     * git status, and the merge's update said it had uncommitted edits, which
     * it did not. A folder git status cannot read is refused as one git
     * cannot read, with git's own line, and left as it is.
     */
    it("one whose git status fails, with git's line and never as edits", async () => {
      const { workspace, local, merged } = await behindOrigin();
      const head = await git(local, ["rev-parse", "HEAD"]);
      await git(local, ["config", "core.bare", "true"]);
      expect(await workspace.refreshManagedCheckout(local, merged)).toEqual({
        refreshed: false,
        cause: "unreadable",
        branch: "main",
        remote: merged,
        status: { said: "fatal: this operation must be run in a work tree" },
      });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(head);
      expect(await git(local, ["config", "--get", "core.bare"])).toBe("true");
    });
  });

  /**
   * INF-572, the captain's answers for the check at each app start: a clean
   * folder behind on its default branch is brought up to date as after a
   * merge; one with edits or its own commits is refused for its repair; a
   * folder on another branch or on none is left alone; a missing folder is
   * left for the work that next needs it.
   */
  describe("reads a folder once at app start", () => {
    async function behind() {
      const { workspace } = await service();
      const remote = join(scratchDir("infinitary-start-remote-"), "remote.git");
      // Named, so a clone checks out main whatever git's own default is.
      await git(dirname(remote), ["init", "--bare", "--initial-branch=main", remote]);
      const local = await workspace.ensureDefaultRepo();
      await git(local, ["remote", "add", "origin", remote]);
      await git(local, ["push", "-u", "origin", "main"]);
      await git(local, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
      const clone = join(scratchDir("infinitary-start-clone-"), "clone");
      await git(dirname(clone), ["clone", remote, clone]);
      const commit = (dir: string, message: string) =>
        git(dir, [
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "-m",
          message,
        ]);
      // Merged on the project's host, so the folder never saw it.
      await commit(clone, "feat: merged on the website (#3)");
      await git(clone, ["push", "origin", "main"]);
      const merged = await git(clone, ["rev-parse", "HEAD"]);
      const before = await git(local, ["rev-parse", "HEAD"]);
      return { workspace, local, merged, before, commit };
    }

    it("brings a clean folder on its default branch up to date, then finds it current", async () => {
      const { workspace, local, merged, before } = await behind();
      expect(await workspace.refreshAtStart(local)).toEqual({
        outcome: "refreshed",
        branch: "main",
        from: before,
        to: merged,
      });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(merged);
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "current" });
    });

    it("refuses one with edits or its own commits, and leaves it as it is", async () => {
      const { workspace, local, merged, before, commit } = await behind();
      writeFileSync(join(local, "draft.txt"), "the captain's draft\n");
      expect(await workspace.refreshAtStart(local)).toEqual({
        outcome: "refused",
        refusal: {
          refreshed: false,
          cause: "dirty",
          branch: "main",
          remote: merged,
          blocker: expect.any(String),
        },
      });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(before);
      rmSync(join(local, "draft.txt"));
      await commit(local, "chore: only in the folder");
      expect(await workspace.refreshAtStart(local)).toMatchObject({
        outcome: "refused",
        refusal: { cause: "diverged", remote: merged },
      });
    });

    it("leaves a folder on another branch or on none, and a missing one", async () => {
      const { workspace, local, before } = await behind();
      await git(local, ["checkout", "-b", "spike"]);
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "elsewhere" });
      await git(local, ["checkout", "--detach"]);
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "elsewhere" });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(before);
      rmSync(local, { recursive: true, force: true });
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "missing" });
    });

    it("changes nothing when where the project lives cannot be read", async () => {
      const { workspace, local, before } = await behind();
      await git(local, ["remote", "set-url", "origin", join(local, "nowhere.git")]);
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "unread" });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(before);
    });

    // INF-14995: a folder git status cannot read is one that cannot be read, never one with edits.
    it("changes nothing when git status cannot read the folder", async () => {
      const { workspace, local, before } = await behind();
      await git(local, ["config", "core.bare", "true"]);
      expect(await workspace.refreshAtStart(local)).toEqual({ outcome: "unread" });
      expect(await git(local, ["rev-parse", "HEAD"])).toBe(before);
    });
  });
});
