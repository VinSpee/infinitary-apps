import { readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { git, withWorktreeFiles } from "./git";
import { pathExists, worktreeAdmin } from "./worktreeLink";

/**
 * A working copy's registration is the folder git keeps for it under the
 * repository's `worktrees/`: its own settings, index flags, refs, sparse
 * checkout and any operation under way. `git worktree move` carries it whole,
 * so a warm copy (`WorktreePool`) kept the closed task's, whose settings then
 * decided where the next task pushed and which hooks it ran (issue #3684).
 * Emptying the folder is not enough: the shared settings can name it by its
 * path (`includeIf "gitdir:..."`), so a returned copy gets a new one.
 */

/**
 * Opens the name of every registration made for a warm copy. The rest is the
 * copy's own name in the pool, which holds the time, so no name comes twice.
 */
const RENEWED_PREFIX = "slot-";

/** Where the new registration of the copy at `dir` is made, to be called `slot` in the pool. */
export function renewalFolder(dir: string, slot: string): string {
  return join(dirname(dir), `${RENEWED_PREFIX}${slot}`);
}

/** Whether `dir` still has the registration made for it as `slot`, or, with no `slot`, as any warm copy. */
export async function isRenewed(dir: string, slot?: string): Promise<boolean> {
  const name = basename((await worktreeAdmin(dir)) ?? "");
  return slot === undefined ? name.startsWith(RENEWED_PREFIX) : name === RENEWED_PREFIX + slot;
}

/**
 * Gives the copy at `dir` the registration `git worktree add` makes in
 * `repoDir` now, detached at the commit it is on, and deletes the one it had.
 * Its files stay and it has no index, so the caller cleans and resets it.
 * `fresh` is its `renewalFolder`, which must be the caller's alone.
 *
 * A quit may stop this before any step, and calling it again finishes: `dir`
 * answers to one whole registration throughout, and the new one stays locked
 * until it is the only one, which keeps `git worktree prune` from dropping
 * either while both name `dir`. `inUse` says whether a renewal still running
 * has a folder; what one that was cut left is deleted.
 */
export async function renewRegistration(
  dir: string,
  fresh: string,
  repoDir: string,
  common: string,
  inUse: (fresh: string) => boolean,
): Promise<void> {
  const registrations = join(common, "worktrees");
  const renewed = join(registrations, basename(fresh));
  const head = await git(dir, ["rev-parse", "HEAD"]);
  try {
    await git(repoDir, ["worktree", "add", "--no-checkout", "--detach", "--lock", fresh, head]);
    await withWorktreeFiles(repoDir, "worktree-renew", async () => {
      if (basename((await worktreeAdmin(fresh)) ?? "") !== basename(fresh))
        throw new Error(`git registered ${fresh} under another name`);
      // Both files may hold relative paths (`worktree.useRelativePaths`),
      // which stay right because `fresh` and `dir` are in one folder.
      const back = join(renewed, "gitdir");
      const named = (await readFile(back, "utf8")).trimEnd();
      const own = `${basename(fresh)}/.git`;
      if (!named.endsWith(`/${own}`)) throw new Error(`git registered ${fresh} at ${named}`);
      await writeFile(back, `${named.slice(0, -own.length)}${basename(dir)}/.git\n`);
      await rename(join(fresh, ".git"), join(dir, ".git"));
      await forgetOthers(registrations, dir, basename(fresh), inUse);
    });
  } finally {
    await rm(fresh, { recursive: true, force: true });
    await rm(join(renewed, "locked"), { force: true });
  }
}

/** Deletes every registration of `dir` but `kept`, and those cut renewals beside it left. */
async function forgetOthers(
  registrations: string,
  dir: string,
  kept: string,
  inUse: (fresh: string) => boolean,
): Promise<void> {
  const copy = await realpath(dir);
  for (const id of await readdir(registrations)) {
    if (id === kept) continue;
    const registration = join(registrations, id);
    const back = await readFile(join(registration, "gitdir"), "utf8").catch(() => null);
    if (back === null) continue;
    const folder = dirname(resolve(registration, back.trimEnd()));
    const ofCopy = (await realpath(folder).catch(() => null)) === copy;
    const cut =
      !ofCopy &&
      id.startsWith(RENEWED_PREFIX) &&
      basename(folder) === id &&
      (await realpath(dirname(folder)).catch(() => null)) === dirname(copy) &&
      !inUse(join(dirname(dir), id)) &&
      (await pathExists(join(registration, "locked")));
    if (ofCopy || cut) await rm(registration, { recursive: true, force: true });
  }
}

/**
 * Whether the copy at `dir` has the settings of its own that `git worktree
 * add` in `repoDir` would give a new copy now: the project folder's own
 * settings and sparse checkout, which may have changed since `dir` was
 * registered, and nothing else.
 */
export async function hasNewCopySettings(dir: string, repoDir: string): Promise<boolean> {
  const [copy, project] = await Promise.all([ownFiles(dir), ownFiles(repoDir)]);
  const [perCopy, sparse] = await Promise.all([
    isOn(repoDir, "extensions.worktreeConfig"),
    isOn(repoDir, "core.sparseCheckout"),
  ]);
  const [has, hasSparse, takes, takesSparse] = await Promise.all([
    settingsIn(dir, copy.config),
    textOf(copy.sparse),
    perCopy ? settingsIn(repoDir, project.config) : "",
    sparse ? textOf(project.sparse) : "",
  ]);
  return has === takes && hasSparse === takesSparse;
}

async function ownFiles(dir: string): Promise<{ config: string; sparse: string }> {
  const [config = "", sparse = ""] = (
    await git(dir, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "config.worktree",
      "--git-path",
      "info/sparse-checkout",
    ])
  ).split("\n");
  return { config, sparse };
}

async function isOn(dir: string, name: string): Promise<boolean> {
  return (await git(dir, ["config", "--type=bool", "--default=false", "--get", name])) === "true";
}

/** The settings in `file`, but the two git never copies to a new working copy; none when it is not there. */
async function settingsIn(dir: string, file: string): Promise<string> {
  if (!(await pathExists(file))) return "";
  return (await git(dir, ["config", "--file", file, "--list", "--null"], { trim: false }))
    .split("\0")
    .filter((entry) => !/^core\.(bare|worktree)(\n|$)/.test(entry))
    .join("\0");
}

function textOf(file: string): Promise<string> {
  return readFile(file, "utf8").catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT") return "";
    throw caught;
  });
}
