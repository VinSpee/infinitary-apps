import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { withoutSignIn } from "@shared/forge";
import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { refuseMounts } from "../folderMounts";
import { KeyedTurns } from "../keyedTurns";
import {
  broughtTips,
  cloneRepository,
  cloneSettingsDir,
  forgetCloneSettings,
  keepCloneSettings,
  noteBroughtTip,
  ownGitDir,
} from "./cloneSettings";
import { noteAt, noteCopy } from "./copyNote";
import { git, inheritWorktreeRemotes, taskRemoteName } from "./git";
import {
  bringOut,
  checkOutInside,
  configureInside,
  giveInside,
  type InsideCopy,
  insideCopyOf,
  leftInside,
  mayBeInside,
  startMirrorOver,
  tookFromInside,
} from "./insideCopy";
import { lacking, localFetch } from "./localFetch";
import { stashesOf } from "./stashes";
import {
  keptCloneAt,
  spareCloneFile,
  type TaskClone,
  taskCloneAt,
  taskCloneFile,
} from "./taskCloneFile";
import { cloneRefPrefix, cloneTreeRefFor, copyMarkFor, PROJECT_BRANCH_REF } from "./workspaceRefs";
import { pathExists, worktreeAdmin } from "./worktreeLink";

/**
 * The clone a task gets when its commands run in a container
 * (docs/worker-environments.md, "In the app"). A git worktree keeps its
 * objects, refs and settings in the project's own folder, which a container
 * would then have to be given whole, with every other task's work in it to
 * change. A clone holds only copies.
 *
 * The app reads a task's branch, commits and saved work in the project's
 * repository, so the clone's go back there (`syncTaskClone`) before each
 * reading; the app fetches them, and nothing inside the container reaches
 * the project.
 */

const turns = new KeyedTurns();

/** The repository the working copy at `cwd` belongs to: the one its clone was made from, or its worktree's. */
export async function repositoryAt(cwd: string): Promise<string> {
  const clone = taskCloneAt(cwd);
  if (clone) return clone.repoDir;
  const common = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return basename(common) === ".git" ? dirname(common) : common;
}

/** Makes the task's clone of `repoDir` at `cwd`, on `branch` as `repoDir` holds it. */
export async function makeTaskClone({ cwd, ...clone }: TaskClone & { cwd: string }): Promise<void> {
  const own = `refs/heads/${clone.branch}`;
  await placeClone(cwd, clone, {
    checkOut: (gitDir) => git(gitDir, ["symbolic-ref", "HEAD", own]),
    settle: async (gitDir) => {
      await keepCloneSettings(cwd, gitDir);
      await noteBroughtTip(cwd, await git(gitDir, ["rev-parse", own]));
    },
  });
}

/**
 * Makes the folder of a clone again that is gone while the task's work is in
 * its copy inside: what the project holds, for the next reading to bring the
 * rest into. What the app kept of the clone stays as it was, the tips it was
 * brought at among it, which tell a commit a person made on the task's branch
 * from the task's own. That branch can have gone with an earlier cleanup.
 */
async function makeCloneAgain(cwd: string, clone: TaskClone): Promise<void> {
  const own = `refs/heads/${clone.branch}`;
  await placeClone(cwd, clone, {
    checkOut: async (gitDir) =>
      (await holds(gitDir, own)) ? git(gitDir, ["symbolic-ref", "HEAD", own]) : "",
    settle: async (gitDir) => {
      await startMirrorOver(cwd);
      if (!(await pathExists(join(cloneSettingsDir(cwd), "config"))))
        await keepCloneSettings(cwd, gitDir);
      await git(gitDir, ["update-ref", copyMarkFor(clone.taskId), "HEAD"]);
    },
  });
  await noteCopy(cwd, clone.taskId);
}

/**
 * A clone is made beside its place and moved there whole, its note first, so a
 * quit on the way leaves a folder no start takes for a copy. `checkOut` says
 * what it has checked out, and `settle` ends what the app keeps of it.
 */
async function placeClone(
  cwd: string,
  { taskId, repoDir, branch }: TaskClone,
  { checkOut, settle }: Record<"checkOut" | "settle", (gitDir: string) => Promise<unknown>>,
): Promise<void> {
  const making = join(dirname(cwd), `.cloning-${taskId}`);
  await rm(making, { recursive: true, force: true });
  await mkdir(making, { recursive: true });
  try {
    const gitDir = join(making, ".git");
    // A hard link would let the container change the project's own objects, and
    // objects borrowed from another folder are not there inside it.
    const borrows = await pathExists(await gitFile(repoDir, "objects/info/alternates"));
    await git(dirname(cwd), [
      "clone",
      "--quiet",
      "--bare",
      borrows ? "--no-local" : "--no-hardlinks",
      "--",
      repoDir,
      gitDir,
    ]);
    await localFetch(gitDir, repoDir, [
      "+refs/remotes/*:refs/remotes/*",
      `^refs/remotes/${taskRemoteName("*")}`,
    ]);
    await carryOriginHead(repoDir, gitDir);
    await carrySettings(repoDir, gitDir);
    const exclude = await gitFile(repoDir, "info/exclude");
    if (await pathExists(exclude)) {
      await mkdir(join(gitDir, "info"), { recursive: true });
      await copyFile(exclude, join(gitDir, "info", "exclude"));
    }
    await checkOut(gitDir);
    await git(gitDir, ["config", "core.bare", "false"]);
    await git(making, ["reset", "--quiet", "--hard"]);
    // Git makes these as it first needs them, but never through the app's links to them.
    for (const name of ["info", "logs"]) await mkdir(join(gitDir, name), { recursive: true });
    await settle(gitDir);
    await noteClone(cwd, { taskId, repoDir: resolve(repoDir), branch });
    await rename(making, cwd);
  } catch (caught) {
    await rm(making, { recursive: true, force: true }).catch(() => undefined);
    throw caught;
  }
}

/** The project's branch holds commits its task's clone lacks: `tip` is its tip, left as it stands. */
export type BranchApart = { branch: string; tip: string };

/**
 * Brings what the clone at `cwd` holds into its project's repository: its
 * task's branch as it stands there, and each other commit no ref of the
 * project's holds, such as a detached checkout's, another branch's or a
 * stash's, on refs of the task's own (`cloneRefPrefix`). Any other folder has
 * nothing to bring.
 *
 * A clone whose folder is gone had its own copy of the work there, and the
 * copy inside can hold more: the folder is made again and that work brought,
 * or this throws. With no copy inside there is nothing left to bring.
 *
 * A person can commit to the task's branch in the project's folder, which a
 * worktree's checkout would have kept from them. The branch there is then
 * left alone, the clone's own tip goes on a ref of the task's, the clone gets
 * the project's on `PROJECT_BRANCH_REF` for its crewmate to merge, and the
 * answer says so.
 *
 * `copy` is the task's copy inside for a caller that is about to destroy it;
 * any other leaves it to be found. `whole` is for one after which this clone
 * or the copy inside can go: it refuses, by name, while the inside holds a
 * file git there cannot read, since that file is nowhere else. Every caller
 * is refused while another folder stands in the clone's place.
 */
export function syncTaskClone(
  cwd: string,
  { copy, whole = false }: { copy?: InsideCopy; whole?: boolean } = {},
): Promise<BranchApart | undefined> {
  if (!keptCloneAt(cwd)) return Promise.resolve(undefined);
  return turns.run(resolve(cwd), async () => {
    // Read again: a move to another branch may have been queued before this.
    const now = keptCloneAt(cwd);
    if (!now) return undefined;
    const stands = await pathExists(cwd);
    if (stands && (await anotherInPlace(cwd, now.taskId))) throw new AnotherInClonesPlace(cwd);
    // An older build that made the task a worktree here left the clone's spare note.
    if (stands && !taskCloneAt(cwd) && (await worktreeAdmin(cwd))) return undefined;
    const inside = copy ?? (await insideCopyOf(now.taskId));
    if (!stands) {
      if (!inside) return undefined;
      await makeCloneAgain(cwd, now);
    }
    await noteBoth(cwd, now);
    const apart = await bringHome(cwd, now, inside);
    const left = whole && inside ? leftInside(inside.id) : [];
    if (left.length) throw new CopyHoldsUnreadFiles(left);
    return apart;
  });
}

/**
 * Whether the clone at `cwd` still holds all that was brought out of its copy
 * inside, so that a machine noted as home may go without another reading. Not
 * once its folder is gone, another stands in its place, or it was made again
 * and nothing came since: edits on no commit were only there. A clone the app
 * itself let go had its work saved first.
 */
export async function holdsBrought(cwd: string): Promise<boolean> {
  const clone = keptCloneAt(cwd);
  if (!clone) return true;
  if (!(await pathExists(cwd)) || (await anotherInPlace(cwd, clone.taskId))) return false;
  return tookFromInside(cwd);
}

/**
 * Another folder stands in the clone's place. It holds none of the task's
 * commits, and an answer that all came home would have a caller destroy the
 * copy inside, which can be the only one left.
 */
export class AnotherInClonesPlace extends SaidError {
  constructor(cwd: string) {
    super(saidPart("recordFolderNotTaskCopy", { folder: cwd }));
  }
}

/** By the mark first, as a cleanup asks (`folderAtCopy`): the note of a clone restored from a backup no longer matches. */
async function anotherInPlace(cwd: string, taskId: string): Promise<boolean> {
  if (!(await pathExists(join(cwd, ".git")))) {
    await refuseMounts(cwd);
    return true;
  }
  if ((await noteAt(cwd, taskId)) !== "other") return false;
  return !(await git(cwd, ["for-each-ref", copyMarkFor(taskId)]));
}

const NAMED_UNREAD = 10;

/** The copy inside holds files git there cannot read, so neither it nor its clone may go. */
export class CopyHoldsUnreadFiles extends SaidError {
  constructor(left: readonly string[]) {
    const names = left.slice(0, NAMED_UNREAD).join(", ");
    super(
      saidPart("crewmateContainerUnread", {
        names: left.length > NAMED_UNREAD ? `${names}, …` : names,
      }),
    );
  }
}

/**
 * `syncTaskClone` for a caller that goes on to read the task's work from its
 * branch in the project: it refuses while that branch is someone else's.
 */
export async function bringTaskBranch(
  cwd: string,
  options: { whole?: boolean } = {},
): Promise<void> {
  const apart = await syncTaskClone(cwd, options);
  if (apart) throw new SaidError(saidPart("crewmateCloneBranchApart", { branch: apart.branch }));
}

async function bringHome(
  cwd: string,
  { taskId, repoDir, branch }: TaskClone,
  inside: InsideCopy | undefined,
): Promise<BranchApart | undefined> {
  if (inside) await bringOut(cwd, inside);
  const gitDir = await ownGitDir(cwd);
  const read = (args: string[]) => git(gitDir, args).catch(() => "");
  const heads = new Map(
    // i18n-exempt: a git format
    (await git(gitDir, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"]))
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ") as [string, string]),
  );
  const own = heads.get(`refs/heads/${branch}`);
  const here = await git(repoDir, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]).catch(() => "");
  const head = await read(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  const tips = new Set([head, ...heads.values(), ...(await stashesOf(gitDir))]);
  tips.delete("");
  // Work rewritten inside, as by an amend, replaces only a tip it was brought as: that the
  // clone holds the commits says nothing, since one kept apart was given them.
  const apart = Boolean(
    own &&
      here &&
      own !== here &&
      !(await broughtTips(cwd)).has(here) &&
      ((await lacking(gitDir, [here])).length || !(await isAncestor(gitDir, here, own))),
  );
  if (own && !apart) tips.delete(own);
  else if (own) tips.add(own);

  const prefix = cloneRefPrefix(taskId);
  const kept = new Set(
    (await git(repoDir, ["for-each-ref", "--format=%(objectname)", prefix]))
      .split("\n")
      .filter(Boolean),
  );
  const bring = own && own !== here && !apart ? [`+${own}:refs/heads/${branch}`] : [];
  // A branch only fetched inside holds nothing made there; the checkout is read from here either way.
  for (const sha of await lacking(repoDir, [...tips]))
    if (
      sha === head ||
      (await git(gitDir, ["rev-list", "--count", "-1", sha, "--not", "--remotes"])) !== "0"
    )
      bring.push(`+${sha}:${prefix}${sha}`);
  if (apart) {
    await localFetch(gitDir, repoDir, [`+${here}:${PROJECT_BRANCH_REF}`]);
    if (inside) await giveInside(cwd, inside, [PROJECT_BRANCH_REF]);
  }
  if (own && own !== here && !apart) await noteBroughtTip(cwd, own);
  await localFetch(repoDir, await cloneRepository(cwd), bring);
  for (const sha of kept)
    if (!tips.has(sha)) await git(repoDir, ["update-ref", "-d", `${prefix}${sha}`]);
  return apart ? { branch, tip: here } : undefined;
}

function isAncestor(gitDir: string, older: string, newer: string): Promise<boolean> {
  return git(gitDir, ["merge-base", older, newer]).then(
    (base) => base === older,
    () => false,
  );
}

/** The commits of the clone at `cwd` that are on none of the project's own refs, as last brought. */
export async function strayCloneTips(cwd: string): Promise<string[]> {
  const clone = keptCloneAt(cwd);
  if (!clone) return [];
  const found = await git(clone.repoDir, [
    "for-each-ref",
    "--format=%(objectname)",
    cloneRefPrefix(clone.taskId),
  ]);
  return found.split("\n").filter(Boolean);
}

/**
 * Runs `work` while the project's repository holds `tree`, one written in the
 * working copy at `cwd` and on no commit yet; a worktree's is there already.
 */
export async function withTree<T>(cwd: string, tree: string, work: () => Promise<T>): Promise<T> {
  const clone = taskCloneAt(cwd);
  if (!clone) return work();
  const ref = cloneTreeRefFor(clone.taskId);
  await localFetch(clone.repoDir, await cloneRepository(cwd), [`+${tree}:${ref}`]);
  try {
    return await work();
  } finally {
    await git(clone.repoDir, ["update-ref", "-d", ref]);
  }
}

/**
 * Gives the clone at `cwd` what `names` stand for in the project's
 * repository, each under the same name: a full ref, a branch, or a commit's
 * id, which gets a ref of its own. A name the project no longer holds is left
 * out, as a brief may name a branch that went since.
 */
export async function giveToClone(cwd: string, names: readonly string[]): Promise<void> {
  if (!taskCloneAt(cwd)) return;
  await withCloneTurn(cwd, (clone, inside) => give(cwd, clone, names, inside));
}

/** Runs `work` between the clone's syncs, with the task's copy inside when its work is there. */
export function withCloneTurn<T>(
  cwd: string,
  work: (clone: TaskClone, inside: InsideCopy | undefined) => Promise<T>,
): Promise<T | undefined> {
  return turns.run(resolve(cwd), async () => {
    const clone = taskCloneAt(cwd);
    return clone ? work(clone, await insideCopyOf(clone.taskId)) : undefined;
  });
}

async function give(
  cwd: string,
  clone: TaskClone,
  names: readonly string[],
  inside: InsideCopy | undefined,
): Promise<void> {
  const given: string[] = [];
  for (const name of names) {
    if (/^[0-9a-f]{40,64}$/.test(name)) given.push(`+${name}:refs/infinitary/given/${name}`);
    else {
      const ref = name.startsWith("refs/") ? name : `refs/heads/${name}`;
      // The clone's own branch is where its work is, and never goes back to what the project holds.
      if (ref !== `refs/heads/${clone.branch}` && (await holds(clone.repoDir, ref)))
        given.push(`+${ref}:${ref}`);
    }
  }
  await localFetch(await ownGitDir(cwd), clone.repoDir, given);
  if (inside)
    await giveInside(
      cwd,
      inside,
      given.map((refspec) => refspec.slice(refspec.indexOf(":") + 1)),
    );
}

/**
 * Checks out the branch in the clone at `cwd`, moved to `at` when that is
 * given: a commit the clone was given. The copy inside goes first, since a
 * command works there and can hold an edit that refuses it.
 */
export async function checkOutClone(cwd: string, branch: string, at?: string): Promise<void> {
  const here = () =>
    git(cwd, ["checkout", "--quiet", ...(at ? ["-B", branch, at] : [branch])]).then(() => {});
  if (!taskCloneAt(cwd)) return here();
  await withCloneTurn(cwd, async (_, inside) => {
    if (inside) await checkOutInside(inside, branch, at);
    // The next sync brings what the copy inside holds now, the branch included.
    else await here();
  });
}

function holds(repoDir: string, ref: string): Promise<boolean> {
  return git(repoDir, ["rev-parse", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );
}

/** Binds the clone's own `branch` to the task's remote, as the project's repository binds it. */
export async function bindCloneRemote(
  cwd: string,
  remote: { origin: string; pushOrigin?: string } | undefined,
  branch: string,
): Promise<void> {
  if (!remote || !taskCloneAt(cwd)) return;
  await withCloneTurn(cwd, async (_, inside) => {
    await inheritWorktreeRemotes(cwd, cwd, remote, branch);
    const sections = [`remote.${taskRemoteName(branch)}`, `branch.${branch}`];
    if (inside) await configureInside(cwd, inside, sections);
  });
}

/**
 * The clone's task branch is `to` from now on (`adoptTaskBranch`), and its
 * commits come home as that. Commits on the project's own `to` that the clone
 * lacks refuse the move, and one that fails leaves the note as it was.
 */
export async function moveCloneBranch(cwd: string, to: string): Promise<void> {
  const from = taskCloneAt(cwd)?.branch;
  if (!from || !(await renote(cwd, { branch: to }))) return;
  try {
    await bringTaskBranch(cwd);
  } catch (caught) {
    await renote(cwd, { branch: from });
    throw caught;
  }
}

/** Puts the clone's note back on `branch`, after a move to another that the task's record did not take. */
export async function restoreCloneBranch(cwd: string, branch: string): Promise<void> {
  await renote(cwd, { branch });
}

/** The project's repository is at `repoDir` from now on: its folder moved. */
export async function moveCloneHome(cwd: string, repoDir: string): Promise<void> {
  await renote(cwd, { repoDir: resolve(repoDir) });
}

/** Changes the clone's note between its syncs, whole; answers whether it is a clone and it changed. */
function renote(cwd: string, change: Partial<TaskClone>): Promise<boolean> {
  return turns.run(resolve(cwd), async () => {
    const clone = taskCloneAt(cwd);
    if (!clone) return false;
    const changed = { ...clone, ...change };
    if (JSON.stringify(changed) === JSON.stringify(clone)) return false;
    await noteClone(cwd, changed);
    return true;
  });
}

/** The clone's note, whole, beside its folder and in the place the folder cannot take it along from. */
async function noteClone(cwd: string, clone: TaskClone): Promise<void> {
  const spare = spareCloneFile(cwd);
  if (spare) await mkdir(dirname(spare), { recursive: true });
  for (const file of spare ? [spare, taskCloneFile(cwd)] : [taskCloneFile(cwd)]) {
    await writeFile(`${file}.new`, `${JSON.stringify(clone)}\n`, { mode: 0o600 });
    await rename(`${file}.new`, file);
  }
}

/** A clone made before its note had a second place gets it there, and one whose own note went gets that back. */
async function noteBoth(cwd: string, clone: TaskClone): Promise<void> {
  const spare = spareCloneFile(cwd);
  if (!taskCloneAt(cwd) || (spare && !(await pathExists(spare)))) await noteClone(cwd, clone);
}

/**
 * Forgets the clone a cleanup found another folder in the place of, unless a
 * copy inside its container can still hold the task's latest work: with the
 * clone's note gone, the next sweep takes that container for one with nothing
 * to bring, and destroys it. A discard at the home comes through here too;
 * a joined computer's forgets the clone (`forgetTaskClone`).
 */
export async function forgetReplacedClone(cwd: string): Promise<void> {
  const clone = keptCloneAt(cwd);
  if (!clone) return;
  if (!(await mayBeInside(clone.taskId))) await forgetTaskClone(cwd);
}

/**
 * Once the app let the clone go, its work saved or discarded: its note, and
 * the refs its other commits came home on. From here a container of its task
 * holds nothing anyone waits for.
 */
export async function forgetTaskClone(cwd: string): Promise<void> {
  const clone = keptCloneAt(cwd);
  if (!clone) return;
  for (const sha of await strayCloneTips(cwd).catch(() => []))
    await git(clone.repoDir, ["update-ref", "-d", `${cloneRefPrefix(clone.taskId)}${sha}`]);
  await forgetCloneSettings(cwd);
  const spare = spareCloneFile(cwd);
  if (spare) await rm(spare, { force: true });
  await rm(taskCloneFile(cwd), { force: true });
}

/** Takes the clone's folder away with `take` and forgets the clone, with no sync between the two to make the folder again. */
export function takeCloneAway(cwd: string, take: () => Promise<void>): Promise<void> {
  return turns.run(resolve(cwd), async () => {
    await take();
    await forgetTaskClone(cwd);
  });
}

async function gitFile(repoDir: string, path: string): Promise<string> {
  return git(repoDir, ["rev-parse", "--path-format=absolute", "--git-path", path]);
}

/** A fetch writes what a symbolic ref points at, so origin's named default branch is set again. */
async function carryOriginHead(repoDir: string, gitDir: string): Promise<void> {
  const head = "refs/remotes/origin/HEAD";
  const named = await git(repoDir, ["symbolic-ref", "--quiet", head]).catch(() => "");
  if (named) await git(gitDir, ["symbolic-ref", head, named]);
}

/** What a clone reads of a remote. Every other setting stays out: a proxy's address can hold a sign-in, and some name a program. */
const REMOTE_SETTINGS = /\.(url|pushurl|fetch|push|tagopt|promisor|partialclonefilter)$/i;
/** What a clone reads of a branch: what it follows. A description is a person's own words. */
const BRANCH_SETTINGS = /\.(remote|pushremote|merge|rebase)$/i;

/**
 * The project's remotes and what its branches follow, as its repository has
 * them, without any task's (`taskRemoteName`), and no sign-in, which any of
 * them can hold: a branch may follow an address, and a remote be named by one.
 * `origin` would otherwise name the project's folder, which a container does
 * not hold.
 */
async function carrySettings(repoDir: string, gitDir: string): Promise<void> {
  await git(gitDir, ["config", "--remove-section", "remote.origin"]).catch(() => "");
  const settings = await git(
    repoDir,
    ["config", "--local", "--null", "--get-regexp", "^(remote|branch|extensions\\.partialclone)"],
    { trim: false },
  ).catch(() => "");
  const entries = settings
    .split("\0")
    .filter((entry) => entry.includes("\n"))
    .map((entry) => {
      const at = entry.indexOf("\n");
      const key = entry.slice(0, at);
      const [, kind, name = ""] = /^(remote|branch)\.(.+)\.[^.]+$/.exec(key) ?? [];
      return { key, value: entry.slice(at + 1), kind, name };
    });
  const isTasks = ({ key, value }: (typeof entries)[number]) =>
    /\.infinitarytask$/i.test(key) || value.startsWith(taskRemoteName(""));
  const tasks = new Set(
    entries.filter((entry) => entry.kind === "branch" && isTasks(entry)).map(({ name }) => name),
  );
  for (const { key, value, kind, name } of entries) {
    if (kind === "branch" && tasks.has(name)) continue;
    if (kind === "remote" && name.startsWith(taskRemoteName(""))) continue;
    if (kind === "remote" && !REMOTE_SETTINGS.test(key)) continue;
    if (kind === "branch" && !BRANCH_SETTINGS.test(key)) continue;
    await git(gitDir, ["config", "--add", withoutSignIn(key), withoutSignIn(value)]);
  }
}
