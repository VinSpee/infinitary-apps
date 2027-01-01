import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { refuseMounts } from "../folderMounts";
import { noteAt, noteCopy } from "./copyNote";
import { git } from "./git";
import { taskOfBranch } from "./taskBranches";
import { repositoryAt, strayCloneTips } from "./taskClone";
import { taskCloneAt } from "./taskCloneFile";
import { assertCheckoutRoot } from "./unmergedWork";
import { COPY_MARK_PREFIX, copyMarkFor } from "./workspaceRefs";
import { pathExists, repositoryOf, worktreeAdmin } from "./worktreeLink";
import { commonDir, HANDOVER_REF } from "./worktreePool";

/**
 * Whether the folder at a task's recorded place is the task's own copy
 * (docs/task-record.md, "Only the task's own copy goes"). A person can move
 * or remove a copy and put a working copy of their own at its path, and what
 * the record says of the path then tells nothing about what stands there.
 */

/** A folder's place in its task's cleanup. */
export type FolderAtCopy = "none" | "own" | "foreign";

/** What a removal answers when the folder was not the task's, so it stands as it was. */
export type FolderLeft = "folder-left" | undefined;

/**
 * How the removal of a copy a move left ended. `stands`: the folder there was
 * not the task's copy. `ref`: what a copy that had stayed through an earlier
 * try held, saved in the home's repository.
 */
export type MovedCopyEnd = { stands?: true; ref?: string };

type RecordedCopy = {
  taskId: string;
  cwd: string;
  branch: string;
  repoDir: string;
  /** Read from a folder at an app's place that is a repository itself (`workspaceAt`). */
  standsAlone?: true;
  /** The app's own record says the task is open with its copy at `cwd`, which decides for a copy made before copies had marks. */
  recorded?: true;
};

/** True when `path` is `folder` itself or anywhere beneath it. */
export function holds(folder: string, path: string): boolean {
  const rel = relative(resolve(folder), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Why nothing is made or changed at a task's place that holds files git reads as no working copy. */
export function historyUnread(dir: string): Error {
  return new Error(
    `Infinitary cannot read the work history in ${dir}. The working copy stays here until its history can be read.`,
  );
}

/**
 * Marks the copy at `cwd` as `taskId`'s in its own git data, and in a note
 * the app keeps, since that data goes with the project's folder.
 */
export async function markCopy(cwd: string, taskId: string): Promise<void> {
  await markCheckout(cwd, taskId);
  await noteCopy(cwd, taskId);
}

/**
 * Marks the copy at `cwd` as `taskId`'s, and as no other task's, whatever
 * mark it came with. The first mark's commit stays, so the mark never moves
 * onto a commit the task made and hides it from a reading of what no ref
 * holds.
 */
export async function markCheckout(cwd: string, taskId: string): Promise<void> {
  const mark = copyMarkFor(taskId);
  const marks = await copyMarks(cwd);
  for (const other of marks)
    if (other.startsWith(COPY_MARK_PREFIX) && other !== mark)
      await git(cwd, ["update-ref", "-d", other]);
  if (!marks.includes(mark)) await git(cwd, ["update-ref", mark, "HEAD"]);
}

/**
 * The one rule every cleanup asks before it saves from, moves or deletes a
 * folder. A copy is the task's by its mark; `HANDOVER_REF` marks one the pool
 * was still handing over when a start was cut short. With no mark there, or
 * none git can read, the app's note of the copy decides. With no note either,
 * the copy was made before copies had them, and is the task's only in the
 * task's own repository, on the task's own branch or while its task is
 * recorded as open there (`recorded`). A folder with no `.git` is no
 * copy, unless a disk mounted on the copy hides it, which refuses. A task
 * that works in its project's folder has no copy to tell apart, so that
 * folder is its own.
 */
export async function folderAtCopy(copy: RecordedCopy): Promise<FolderAtCopy> {
  const { taskId, cwd, branch, repoDir } = copy;
  if (!cwd || !(await pathExists(cwd))) return "none";
  if (copy.standsAlone) return "foreign";
  if (repoDir && holds(cwd, repoDir)) return "own";
  if (!(await pathExists(join(cwd, ".git")))) {
    await refuseMounts(cwd);
    return "foreign";
  }
  const noted = await noteAt(cwd, taskId);
  try {
    // A clone's git folder is a folder: a linked worktree there took its place.
    const admin = taskCloneAt(cwd) && (await worktreeAdmin(cwd));
    if (admin && basename(dirname(admin)) === "worktrees") return "foreign";
    await assertCheckoutRoot(cwd);
    const marks = await copyMarks(cwd);
    if (marks.includes(copyMarkFor(taskId)) || marks.includes(HANDOVER_REF)) return "own";
    if (marks.length) return "foreign";
    if (noted !== "none") return noted === "own" ? "own" : "foreign";
    const project = await repositoryAt(cwd);
    if ((await commonDir(project)) !== (await commonDir(repoDir))) return "foreign";
    if (copy.recorded) return "own";
    const head = await git(cwd, ["rev-parse", "--symbolic-full-name", "HEAD"]);
    if (!head.startsWith("refs/heads/")) return "foreign";
    const on = head.slice("refs/heads/".length);
    return on === branch || (await taskOfBranch(project, on)) === taskId ? "own" : "foreign";
  } catch {
    return noted === "own" ? "own" : "foreign";
  }
}

/**
 * What the feed says of a folder with no record that git reads as no working
 * copy: the project it was made from is no longer where it was, it is not
 * the task's, or `unread` when the app's note names it as the task's copy.
 */
export async function whyUnread(
  folder: string,
): Promise<"recordFolderProjectMoved" | "recordFolderNotTaskCopy" | "unread"> {
  const admin = await worktreeAdmin(folder);
  if (admin && !(await pathExists(repositoryOf(admin)))) return "recordFolderProjectMoved";
  return (await noteAt(folder, basename(folder))) === "own" ? "unread" : "recordFolderNotTaskCopy";
}

/**
 * The task's copy as a cleanup may act on it: with another's folder in its
 * place, the copy counts as a missing one, so only the task's branch is read,
 * saved and removed, with what its own clone brought home off that branch
 * (`strays`). `left` names that folder.
 */
export async function copyToCleanUp<T extends RecordedCopy>(
  copy: T,
): Promise<{ copy: T & { strays?: string[] }; left?: string }> {
  if ((await folderAtCopy(copy)) !== "foreign") return { copy };
  return {
    copy: { ...copy, cwd: "", strays: await strayCloneTips(copy.cwd) },
    left: copy.cwd,
  };
}

/**
 * Deletes the task's branch left with no folder; answers whether it is gone.
 * It stays while a working copy has it checked out, as the task's own does
 * once a person moved it: git refuses to delete it then.
 */
export async function removeLeftBranch(repoDir: string, branch: string): Promise<boolean> {
  // A folder removed without git leaves its bookkeeping, which holds the branch.
  await git(repoDir, ["worktree", "prune"]);
  const copies = await git(repoDir, ["worktree", "list", "--porcelain"]);
  // i18n-exempt: Git's porcelain output uses the literal field name branch in every locale.
  if (copies.split("\n").includes(`branch refs/heads/${branch}`)) return false;
  await git(repoDir, ["branch", "-D", branch]);
  return true;
}

async function copyMarks(cwd: string): Promise<string[]> {
  const found = await git(cwd, [
    "for-each-ref",
    "--format=%(refname)",
    COPY_MARK_PREFIX,
    HANDOVER_REF,
  ]);
  return found.split("\n").filter(Boolean);
}
