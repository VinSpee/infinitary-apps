import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

/**
 * The app's own note of the copy at a task's place (docs/saved-data/own-copy-note.md):
 * the task, and the `.git` there, which stays the same one when the folder is moved.
 */

export const COPY_NOTES_DIR = "copy-notes";

export function copyNoteName(taskId: string): string {
  return `${taskId}.json`;
}

/** Whether the `.git` at `cwd` is the one noted as `taskId`'s; `none` with no note, or no `.git` to compare. */
export async function noteAt(cwd: string, taskId: string): Promise<"none" | "own" | "other"> {
  const noted = await readFile(copyNote(cwd), "utf8").catch(() => null);
  const there = noted === null ? null : await noteOf(cwd, taskId).catch(() => null);
  if (there === null) return "none";
  return noted === there ? "own" : "other";
}

export async function noteCopy(cwd: string, taskId: string): Promise<void> {
  // A note is kept two folders up, which is the app's own only for a copy in its `worktrees`.
  if (basename(resolve(cwd, "..")) !== "worktrees") return;
  const note = copyNote(cwd);
  await mkdir(dirname(note), { recursive: true });
  await writeFile(note, await noteOf(cwd, taskId));
}

/** Once the copy itself is gone; while another folder stands in its place, the note is what tells the two apart. */
export async function forgetCopy(cwd: string): Promise<void> {
  await rm(copyNote(cwd), { force: true });
}

/** Never among the copies, whose folder each computer lists. */
function copyNote(cwd: string): string {
  return join(resolve(cwd, "..", "..", COPY_NOTES_DIR), copyNoteName(basename(cwd)));
}

async function noteOf(cwd: string, taskId: string): Promise<string> {
  const { ino, birthtimeNs } = await stat(join(cwd, ".git"), { bigint: true });
  return JSON.stringify({ taskId, git: `${ino}:${birthtimeNs}` });
}
