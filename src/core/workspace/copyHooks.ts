import { join, resolve } from "node:path";
import type { CopyHooks } from "@shared/workCopies";
import { readdir, stat } from "../plainFs";
import { hostPlatformProfile } from "../platform";
import { configValues, git } from "./git";
import { GIT_HOOK_EVENTS } from "./gitHookEvents";

/**
 * Whether the project's Git hooks run in a working copy (#2875): the hook
 * files in its hooks folder. A hook set by name in Git's settings
 * (`hook.<name>.event`, Git 2.54 on) is not read. Git says
 * nothing when the folder `core.hooksPath` names is missing: a commit just
 * passes. A clone on another computer has no such setting to find missing,
 * so a copy is also held against the hooks the project's own folder runs.
 */

/**
 * A task's own clone is read by its own settings, as its crewmate's git reads
 * it, never by the ones the app keeps for it (`cloneSettings.ts`): a project's
 * script sets the hooks up there. Neither read starts a program they name.
 */
const AS_CREWMATE = { cloneOwnSettings: true } as const;

/** Where Git looks for hooks in `dir`, the top of a checkout. */
async function hooksFolder(dir: string): Promise<{ path: string; named?: string; own: boolean }> {
  const common = await git(
    dir,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    AS_CREWMATE,
  );
  // One scope and one value a time, the one Git obeys last. The app's own git turns hooks off on
  // its command line (`gitHooksOff.ts`), which a crewmate's git never sees.
  const words = await configValues(
    dir,
    ["--show-scope", "--type=path"],
    "core.hooksPath",
    AS_CREWMATE,
  );
  let set: { scope: string; named: string } | undefined;
  for (let at = 0; at + 1 < words.length; at += 2) {
    const [scope = "", named = ""] = words.slice(at, at + 2);
    if (scope !== "command") set = { scope, named };
  }
  if (!set) return { path: join(common, "hooks"), own: true };
  return {
    path: resolve(dir, set.named),
    named: set.named,
    own: set.scope === "local" || set.scope === "worktree",
  };
}

async function readHooks(dir: string): Promise<CopyHooks & { own: boolean }> {
  const { path, named, own } = await hooksFolder(dir);
  const entries: string[] | null = await readdir(path).catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT") return null;
    // Such as /dev/null, which turns hooks off on purpose.
    if (caught.code === "ENOTDIR") return [];
    throw caught;
  });
  if (!entries)
    return { names: [], own, ...(named !== undefined && own ? { missing: named } : {}) };
  const names: string[] = [];
  for (const event of GIT_HOOK_EVENTS) {
    if (!entries.includes(event)) continue;
    const file = await stat(join(path, event)).catch(() => null);
    // Git passes over a hook file it may not run, where the system has such a mark.
    if (file?.isFile() && (hostPlatformProfile().windows || (file.mode & 0o111) !== 0))
      names.push(event);
  }
  return { names, own };
}

/** The hook files that run in a working copy, or null where they cannot be read. */
export async function readCopyHooks(cwd: string): Promise<CopyHooks | null> {
  try {
    const { own: _own, ...hooks } = await readHooks(cwd);
    return hooks;
  } catch {
    return null;
  }
}

/** What of the project's Git hooks a working copy lacks: a folder set for them, and hook files. */
export type HooksGap = { missing?: string; names: string[] };

/**
 * The hook files the project's folder `projectDir` runs and the copy does
 * not, and the hooks folder set in the copy's settings that it lacks,
 * whether or not the project runs any hook; null when neither. Where the
 * project's own folder lacks the one its settings name and the copy runs no
 * hook file, that folder is named: a clone on another computer has no such
 * setting, and neither side has a hook file to compare.
 * Hooks the person set for every repository are theirs, never the project's.
 */
export async function hooksGap(
  projectDir: string | undefined,
  copy: CopyHooks,
): Promise<HooksGap | null> {
  const project = projectDir ? await readHooks(projectDir).catch(() => null) : null;
  const names = project?.own ? project.names.filter((name) => !copy.names.includes(name)) : [];
  const missing = copy.missing ?? (copy.names.length === 0 ? project?.missing : undefined);
  if (missing === undefined && names.length === 0) return null;
  return { ...(missing !== undefined ? { missing } : {}), names };
}
