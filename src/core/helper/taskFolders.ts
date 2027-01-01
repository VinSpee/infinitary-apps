import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { taskStopsFileSchema } from "@shared/leftoverPrograms";
import { z } from "zod";
import { folderEntries, holdsNoFiles } from "../files/holdsNoFiles";
import { mountRefusal } from "../folderMounts";
import { makeWritable, removeUnlocking } from "../removePastRefusals";
import { AppendLog } from "../storage/appendLog";
import { STOPS_FILE_NAME } from "../tasks/taskStops";
import { hasTempMarker, TEMP_MARKER_NAMES } from "../tasks/taskTemp";

/**
 * Which folders under `tasks/` on a computer that runs work Infinitary made
 * (docs/helper/task-folders.md). A person can put a folder of their own
 * there, and a name shaped like a task's id tells nothing about who made it.
 */

/** What every build has saved in a task's `state.json`; `task` names the folder it was saved in. */
const savedStateSchema = z.object({
  task: z.string().optional(),
  turn: z.number(),
  seq: z.number(),
  kept: z.number(),
  closed: z.boolean(),
});
type SavedState = z.infer<typeof savedStateSchema>;

const outboxLineSchema = z.union([
  z.object({ seq: z.number(), at: z.number(), event: z.object({ type: z.string() }) }),
  z.object({ state: savedStateSchema }),
]);
const orderLineSchema = z.object({ orderId: z.string(), answer: z.unknown() });

/** Folders `PlacedTasks.ensure` makes together, whatever the build, under names no one else uses together. */
const LAYOUT = ["sessions", "card-bodies", "source-cards"] as const;

/**
 * Whether Infinitary made the task folder `root`. Its saved state says so,
 * unless it names another task, as in a copy a person made of the folder.
 * A folder with no state that can be read says so by what its making wrote:
 * the marker of its temporary folder, the folders made with it, the orders
 * and events a run saves before its first state, or the registered stops
 * alone, which a first mate that moved away left there (`takeStopsLeftHere`).
 */
export function madeTaskFolder(root: string): boolean {
  const state = savedState(root);
  if (state) return state.task === undefined || state.task === basename(root);
  return (
    hasTempMarker(root) ||
    LAYOUT.every((name) => folderEntries(join(root, name))) ||
    holdsLine(join(root, "orders.jsonl"), orderLineSchema) ||
    holdsLine(join(root, "outbox.jsonl"), outboxLineSchema) ||
    taskStopsFileSchema.safeParse(json(join(root, STOPS_FILE_NAME))).success
  );
}

/** Whether a task's folder may be written in and deleted: Infinitary made it, or it holds no files. */
export function isTaskFolder(root: string): boolean {
  return madeTaskFolder(root) || holdsNoFiles(root);
}

/** Whether Infinitary has a record under `root` of the task still being open there. */
export function recordsOpenTask(root: string): boolean {
  return savedState(root)?.closed === false && madeTaskFolder(root);
}

/** What tells a task folder from a person's (`madeTaskFolder`). */
const TELLS: ReadonlySet<string> = new Set([
  "state.json",
  "state.json.next",
  ...TEMP_MARKER_NAMES,
  "orders.jsonl",
  "outbox.jsonl",
  STOPS_FILE_NAME,
]);

/**
 * Deletes a task's folder whole; the answer is what refuses. What tells it
 * from a person's folder goes last, so one that something in it held back
 * is still known at the next try.
 */
export async function removeTaskFolder(root: string): Promise<unknown[]> {
  const mounted = await mountRefusal(root);
  if (mounted) return [mounted];
  await makeWritable(root);
  const refusals: unknown[] = [];
  for (const name of await readdir(root))
    if (!TELLS.has(name)) refusals.push(...(await removeUnlocking(join(root, name))));
  return refusals.length > 0 ? refusals : removeUnlocking(root);
}

function savedState(root: string): SavedState | undefined {
  // The second name is a save a quit cut before it was moved into place.
  for (const name of ["state.json", "state.json.next"]) {
    const read = savedStateSchema.safeParse(json(join(root, name)));
    if (read.success) return read.data;
  }
  return undefined;
}

function json(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function holdsLine(file: string, line: z.ZodType): boolean {
  try {
    return (
      new AppendLog(file).read((value) => line.safeParse(value).success || undefined).length > 0
    );
  } catch {
    return false;
  }
}
