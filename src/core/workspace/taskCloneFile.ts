import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { z } from "zod";

/**
 * A task's own clone (docs/worker-environments.md, "In the app"), as the app
 * notes it beside the folder and never in it: a container has the folder's
 * git settings to write, so what they say names no repository here.
 */
const taskCloneSchema = z.object({ taskId: z.string(), repoDir: z.string(), branch: z.string() });

export type TaskClone = z.infer<typeof taskCloneSchema>;

export function taskCloneFile(cwd: string): string {
  return `${resolve(cwd)}.clone.json`;
}

/**
 * The same note apart from the working copies, since what takes a clone's
 * folder can take the note beside it (docs/saved-data/own-copy-note.md). None
 * for a copy outside the app's `worktrees`, whose parent is not the app's.
 */
export function spareCloneFile(cwd: string): string | null {
  const copies = resolve(cwd, "..");
  if (basename(copies) !== "worktrees") return null;
  return join(copies, "..", "copy-notes", `${basename(cwd)}.clone.json`);
}

/**
 * The clone noted for the folder `cwd`; null for every other folder. An
 * unreadable note throws. Read on this thread: `git()` asks before each
 * command it starts, and a wait there would reorder every caller's steps
 * for a file most folders do not have.
 */
export function taskCloneAt(cwd: string): TaskClone | null {
  return cwd ? cloneIn(taskCloneFile(cwd)) : null;
}

/**
 * The clone the app still counts at `cwd`, also once the note beside its
 * folder is gone, as when both were cleared away together. Only the app's own forgetting of the clone
 * removes both notes (`forgetTaskClone`).
 */
export function keptCloneAt(cwd: string): TaskClone | null {
  const noted = taskCloneAt(cwd);
  const spare = cwd && !noted ? spareCloneFile(cwd) : null;
  return spare ? cloneIn(spare) : noted;
}

function cloneIn(file: string): TaskClone | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (caught) {
    const code = (caught as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw caught;
  }
  return taskCloneSchema.parse(JSON.parse(text));
}
