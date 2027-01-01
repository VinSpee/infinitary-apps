import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { isFolderRepair } from "@shared/routingPolicy";
import type { TaskRecord } from "../storage/taskRecords";
import { lastTakeover } from "../tasks/lastTakeover";

/** One look on the calling thread: the click or message that asks is answered at once (`scripts/main-thread-waits.ts`). */
const isThere = (path: string) => existsSync(path);

/**
 * Whether a started task has no folder on this computer because a takeover
 * could not bring it back (docs/devices.md, "What the takeover brings back").
 * Its conversation cannot open without it, however often it is tried. Any
 * other missing folder may come back, so its words wait for it
 * (docs/task-record.md, "A folder that is away"). A task on another computer
 * keeps its folder there, and one moving here has none until its move makes it.
 */
export function folderGone(
  record: Pick<TaskRecord, "id" | "kind" | "status" | "deviceId" | "worktreeDir" | "shape">,
  tasks: Parameters<typeof lastTakeover>[0],
): boolean {
  return (
    record.kind === "work" &&
    record.status === "active" &&
    !record.deviceId &&
    Boolean(record.worktreeDir) &&
    !record.shape?.computer_move &&
    !isFolderRepair(record.shape?.in_place) &&
    !isThere(record.worktreeDir) &&
    lastTakeover(tasks, record.id)?.back === false
  );
}

/** What a message or a Start on such a task is answered, in English where a tool reads it. */
export function folderGoneText(
  record: Pick<TaskRecord, "id" | "key" | "title">,
  audience: "tool" | "captain",
): string {
  return audience === "tool"
    ? folderGoneError(record).message
    : m.taskFolderGone({ task: named(record) });
}

/** The same words as a failure, for whichever caller tried to open its conversation. */
export function folderGoneError(record: Pick<TaskRecord, "id" | "key" | "title">): SaidError {
  return new SaidError(saidPart("taskFolderGone", { task: named(record) }));
}

const named = (record: Pick<TaskRecord, "id" | "key" | "title">) =>
  `${record.key || record.id} "${record.title}"`;

/**
 * Whether a local merge would find neither the task's folder nor its branch
 * in the project here, read without git since the click that asks waits on
 * it. A project folder without git holds no branch, as a takeover leaves a
 * project that had no remote; one that is missing has its own repair. A
 * project whose branches git keeps another way than files is left to the
 * merge itself, which refuses in the same words. A folder that stood here
 * through a takeover holds its branch in the project it was made from, not
 * in the one cloned beside it.
 */
export function branchGone(
  record: Pick<TaskRecord, "deviceId" | "worktreeDir" | "repoDir" | "branch">,
): boolean {
  const { branch, repoDir, worktreeDir } = record;
  if (record.deviceId || !branch || !repoDir) return false;
  const git = join(repoDir, ".git");
  if (standsIn(worktreeDir, git)) return false;
  const holds = [join(git, "reftable"), join(git, "refs", "heads", branch)];
  if (holds.some(isThere)) return false;
  if (!isThere(git)) return isThere(repoDir);
  if (!isThere(join(git, "HEAD"))) return false;
  try {
    return !readFileSync(join(git, "packed-refs"), "utf8")
      .split("\n")
      .some((line) => line.endsWith(` refs/heads/${branch}`));
  } catch (caught) {
    return (caught as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * Whether the working copy at `dir` keeps its branch in the project's own
 * `git`, which lists each worktree by the name its link ends in.
 */
function standsIn(dir: string, git: string): boolean {
  if (!dir || !isThere(dir)) return false;
  try {
    const link = readFileSync(join(dir, ".git"), "utf8");
    const name = /^gitdir: .*[\\/]worktrees[\\/]([^\\/\r\n]+)/m.exec(link)?.[1];
    return !name || isThere(join(git, "worktrees", name));
  } catch {
    // A clone of its own, or a link nothing answers: the merge itself reads those.
    return true;
  }
}
