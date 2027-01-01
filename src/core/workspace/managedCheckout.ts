import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { FolderRefreshCause, FolderRefreshRefusal } from "@shared/folderRefresh";
import { isAncestor, resolveCommit } from "./changeReading";
import { fetchFailure, statusFailure } from "./fetchFailure";
import { git, gitFailure } from "./git";

/** What the check at each app start found in a project's folder (`refreshAtStart`). */
export type FolderStartReading =
  | { outcome: "missing" | "unread" | "elsewhere" | "current" }
  | { outcome: "refreshed"; branch: string; from: string; to: string }
  | { outcome: "refused"; refusal: FolderRefreshRefusal };

export class ManagedCheckout {
  /** Serialize refreshes targeting the same main checkout. */
  private readonly refreshQueues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly workingBranch: (repoDir: string) => string | null | undefined,
    private readonly fetchDefaultBranch: (repoDir: string, branch: string) => Promise<void>,
  ) {}

  async refreshManagedCheckout(
    repoDir: string,
    reach?: string,
  ): Promise<{ refreshed: true } | FolderRefreshRefusal> {
    const prior = this.refreshQueues.get(repoDir) ?? Promise.resolve();
    const run = prior.catch(() => {}).then(() => this.refreshManagedCheckoutOnce(repoDir, reach));
    this.refreshQueues.set(repoDir, run);
    try {
      return await run;
    } finally {
      if (this.refreshQueues.get(repoDir) === run) this.refreshQueues.delete(repoDir);
    }
  }

  private async refreshManagedCheckoutOnce(
    repoDir: string,
    reach: string | undefined,
  ): Promise<{ refreshed: true } | FolderRefreshRefusal> {
    // A folder that is gone is missing, and one git cannot read is
    // unreadable: neither says where the project lives (INF-572).
    if (!existsSync(repoDir)) return { refreshed: false, cause: "missing" };
    const remotes = await git(repoDir, ["remote"]).catch(() => null);
    if (remotes === null) return { refreshed: false, cause: "unreadable" };
    if (!remotes.split("\n").includes("origin")) return { refreshed: false, cause: "no-origin" };
    const branch = await this.branchWorkFollows(repoDir);
    if (!branch) return { refreshed: false, cause: "no-default-branch" };
    const fail = (cause: FolderRefreshCause, remote?: string | null): FolderRefreshRefusal => ({
      refreshed: false,
      cause,
      branch,
      ...(remote ? { remote } : {}),
    });
    const check = async (): Promise<
      { head: string } | { cause: FolderRefreshCause; status?: FolderRefreshRefusal["status"] }
    > => {
      const current = await git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(
        () => "",
      );
      if (!current) return { cause: "detached" };
      if (current !== branch) return { cause: "other-branch" };
      const edits = await git(repoDir, ["status", "--porcelain"]).then(
        (porcelain) => ({ porcelain }),
        (caught: unknown) => ({ failed: statusFailure(caught) }),
      );
      // A status that failed says nothing about edits (INF-14995).
      if ("failed" in edits) return { cause: "unreadable", status: edits.failed };
      if (edits.porcelain) return { cause: "dirty" };
      const head = await resolveCommit(repoDir, `refs/heads/${branch}`);
      return head ? { head } : { cause: "unreadable" };
    };
    const tracked = () => resolveCommit(repoDir, `refs/remotes/origin/${branch}`);
    const before = await check();
    if ("cause" in before) {
      const { cause, ...read } = before;
      const blocker =
        cause === "dirty" || cause === "other-branch" || cause === "detached"
          ? await this.blockerOf(repoDir, branch)
          : undefined;
      return { ...fail(cause, await tracked()), ...read, ...(blocker ? { blocker } : {}) };
    }
    if (reach && /^[0-9a-f]{40,64}$/.test(reach) && (await isAncestor(repoDir, reach, before.head)))
      return { refreshed: true };
    try {
      await this.fetchDefaultBranch(repoDir, branch);
    } catch (caught) {
      const fetch = fetchFailure(caught);
      console.warn(
        `[workspace] refreshing ${repoDir}: ${fetch.kind}, ${fetch.said ?? "git said nothing"}`,
      );
      return { ...fail("fetch-failed", await tracked()), fetch };
    }
    const remote = await tracked();
    if (!remote) return fail("no-remote-branch");
    if (!(await isAncestor(repoDir, before.head, remote))) return fail("diverged", remote);
    const current = await check();
    if (!("head" in current) || current.head !== before.head) return fail("changed", remote);
    try {
      await git(repoDir, ["merge", "--ff-only", remote]);
      return { refreshed: true };
    } catch {
      return fail("fast-forward-refused", remote);
    }
  }

  async refreshAtStart(repoDir: string): Promise<FolderStartReading> {
    const prior = this.refreshQueues.get(repoDir) ?? Promise.resolve();
    const run = prior.catch(() => {}).then(() => this.refreshAtStartOnce(repoDir));
    this.refreshQueues.set(repoDir, run);
    try {
      return await run;
    } finally {
      if (this.refreshQueues.get(repoDir) === run) this.refreshQueues.delete(repoDir);
    }
  }

  private async refreshAtStartOnce(repoDir: string): Promise<FolderStartReading> {
    if (!existsSync(repoDir)) return { outcome: "missing" };
    const remotes = await git(repoDir, ["remote"]).catch(() => "");
    if (!remotes.split("\n").includes("origin")) return { outcome: "unread" };
    const branch = await this.branchWorkFollows(repoDir);
    if (!branch) return { outcome: "unread" };
    const onBranch = async () =>
      (await git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")) ===
      branch;
    if (!(await onBranch())) return { outcome: "elsewhere" };
    try {
      await this.fetchDefaultBranch(repoDir, branch);
    } catch (caught) {
      console.warn(`[workspace] reading ${repoDir} at start: ${gitFailure(caught)}`);
      return { outcome: "unread" };
    }
    const remote = await resolveCommit(repoDir, `refs/remotes/origin/${branch}`);
    const head = await resolveCommit(repoDir, `refs/heads/${branch}`);
    if (!remote || !head) return { outcome: "unread" };
    if (await isAncestor(repoDir, remote, head)) return { outcome: "current" };
    const refused = (cause: FolderRefreshCause, blocker?: string): FolderStartReading => ({
      outcome: "refused",
      refusal: { refreshed: false, cause, branch, remote, ...(blocker ? { blocker } : {}) },
    });
    // Whether the folder has edits, or null when git status could not read
    // it: a folder that cannot be read, never one with edits (INF-14995).
    const edits = () =>
      git(repoDir, ["status", "--porcelain"]).then(
        (porcelain) => Boolean(porcelain),
        (caught: unknown) => {
          console.warn(
            `[workspace] reading ${repoDir} at start: git status failed, ${statusFailure(caught).said ?? "git said nothing"}`,
          );
          return null;
        },
      );
    const found = await edits();
    if (found === null) return { outcome: "unread" };
    if (found) return refused("dirty", await this.blockerOf(repoDir, branch));
    if (!(await isAncestor(repoDir, head, remote))) return refused("diverged");
    if (
      !(await onBranch()) ||
      (await edits()) !== false ||
      (await resolveCommit(repoDir, `refs/heads/${branch}`)) !== head
    ) {
      return refused("changed");
    }
    try {
      await git(repoDir, ["merge", "--ff-only", remote]);
      return { outcome: "refreshed", branch, from: head, to: remote };
    } catch {
      return refused("fast-forward-refused");
    }
  }

  /**
   * A digest of what holds a folder back: the branch it has checked out, or
   * the commit when it is on none, the branch work goes into and the version
   * it stands at there, and the uncommitted edits (#3276). An edited file
   * counts by git's ids of its staged version, for a hunk staged later, and by
   * its size, write time and change time: status prints the same line for a
   * second edit, and an editor can put the write time back. This keeps no
   * contents.
   * Undefined when an edit could go unseen: a read that failed, or a
   * repository inside the folder, whose own edits its directory does not show.
   */
  private async blockerOf(repoDir: string, branch: string): Promise<string | undefined> {
    try {
      const status = await git(
        repoDir,
        ["status", "--porcelain=v2", "--no-renames", "--untracked-files=all", "-z"],
        { trim: false },
      );
      const edits: unknown[] = [];
      for (const entry of status.split("\0").filter(Boolean)) {
        // A header names no edit; `status.showStash` prints one with the stash count.
        if (entry[0] === "#") continue;
        // `? path`, `1 XY` and six more fields, or `u XY` and eight; a path may hold spaces.
        const fields = entry.split(" ");
        const path = fields.slice(entry[0] === "?" ? 1 : entry[0] === "u" ? 10 : 8).join(" ");
        const stat = await lstat(join(repoDir, path)).catch((caught: unknown) => {
          if (entry[0] !== "?" && fields[1]?.includes("D")) return null;
          throw caught;
        });
        if (stat?.isDirectory()) return undefined;
        edits.push([entry, stat?.size, stat?.mtimeMs, stat?.ctimeMs]);
      }
      const checkedOut = await this.folderCheckedOut(repoDir);
      const commit = checkedOut ? null : await resolveCommit(repoDir, "HEAD");
      if (!checkedOut && !commit) return undefined;
      const tip = await resolveCommit(repoDir, `refs/heads/${branch}`);
      // The commit is keyed, since a branch can be named for one.
      return createHash("sha256")
        .update(JSON.stringify([repoDir, checkedOut || { commit }, branch, tip, edits]))
        .digest("hex");
    } catch {
      return undefined;
    }
  }

  async folderDefaultBranch(repoDir: string): Promise<string> {
    return existsSync(repoDir) ? this.branchWorkFollows(repoDir) : "";
  }

  async folderCheckedOut(repoDir: string): Promise<string> {
    if (!existsSync(repoDir)) return "";
    return git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
  }

  /** The working branch when set, otherwise the default branch origin declares. */
  private async branchWorkFollows(repoDir: string): Promise<string> {
    return this.workingBranch(repoDir)?.trim() || (await this.originDefaultBranch(repoDir));
  }

  /** The default branch origin declares, or "" when it declares none. */
  private async originDefaultBranch(repoDir: string): Promise<string> {
    return git(repoDir, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
      .then((head) => (head.startsWith("origin/") ? head.slice("origin/".length) : ""))
      .catch(() => "");
  }

  async folderClean(repoDir: string, branch: string): Promise<boolean> {
    const current = await git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(
      () => "",
    );
    if (!branch || current !== branch) return false;
    return !(await git(repoDir, ["status", "--porcelain"]).catch(() => "dirty"));
  }

  async folderCurrent(repoDir: string, branch: string, reach?: string): Promise<boolean> {
    if (!(await this.folderClean(repoDir, branch))) return false;
    const head = await resolveCommit(repoDir, `refs/heads/${branch}`);
    const target = reach ?? (await resolveCommit(repoDir, `refs/remotes/origin/${branch}`));
    if (!head || !target) return false;
    return isAncestor(repoDir, target, head);
  }
}
