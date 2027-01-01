import { existsSync } from "node:fs";
import { join } from "node:path";
import { UNPUSHED_LIMIT } from "@shared/workCopies";
import type { CrewMachines } from "../placed/crewMachines";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { git, unpushedPast } from "../workspace/git";
import { pushedTipOf } from "../workspace/taskBranches";
import type { WorkspaceService } from "../workspace/workspaceService";

/**
 * The commit a task's working copy has checked out, read where it lives:
 * the version its crewmate committed, as a story reads it (INF-2490). A
 * crewmate that commits on another branch it checked out, and pushes that
 * to the task's branch where the project lives, leaves the task's own
 * branch behind, so a review or a proof read there judges a version nobody
 * built. Undefined where nothing answers, such as a computer on an older
 * contract, and the caller reads the task's branch.
 */
export async function checkedOutHead(
  options: {
    machines?: Pick<CrewMachines, "checkedOut">;
    workspace: Pick<WorkspaceService, "branchHead">;
  },
  record: TaskRecord,
): Promise<string | undefined> {
  if (record.deviceId) return (await options.machines?.checkedOut(record.id))?.head;
  if (!record.worktreeDir) return undefined;
  return (await options.workspace.branchHead(record.worktreeDir, "HEAD")) ?? undefined;
}

/** The task's working copy in this computer's own folder, or undefined when its checkout is missing. */
function checkoutHere(record: TaskRecord): string | undefined {
  const dir = record.worktreeDir;
  return dir && existsSync(join(dir, ".git")) ? dir : undefined;
}

/** How many of a branch's unpushed commits the record keeps by id (`TaskDelivery.unpushed`). */
export const UNPUSHED_COMMITS_KEPT = UNPUSHED_LIMIT;

/**
 * The commits a task's working copy holds past `pushed`, by default the
 * version where the project lives (INF-7438), read with git where the
 * working copy lives: on this computer, or asked of the computer it runs
 * on (INF-8206). Undefined when nothing is ahead or the pushed version is
 * not in the working copy. Null when nothing can say: the computer there is
 * on an older contract, out of reach or failed the read, the folder or its
 * checkout is missing here, or the commits last read past this version are
 * not in the folder, as in one a takeover brought back from what was
 * pushed (docs/devices.md, "What the takeover brings back"). The caller
 * then keeps what it last read, since a hold on Merge stands on it.
 * Undefined too while the task's checks follow another change it selected
 * (`checkTarget`): `headSha` is then that change's version, which the
 * task's own commits never push to, so a hold would never clear.
 */
export async function unpushedCommits(
  record: TaskRecord,
  pushed = record.delivery?.headSha,
  machines?: Pick<CrewMachines, "unpushed">,
): Promise<NonNullable<TaskRecord["delivery"]>["unpushed"] | null> {
  if (record.delivery?.checkTarget || !pushed) return undefined;
  if (record.deviceId) {
    const asked = machines?.unpushed?.(record.id, pushed);
    const there = asked ? await asked.catch(() => null) : null;
    return there === null ? null : there && { pushed, ...there };
  }
  const dir = checkoutHere(record);
  if (!dir) return null;
  const commitAt = (ref: string) =>
    git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => "");
  const head = await commitAt("HEAD");
  if (!head) return null;
  const last = lastUnpushed(record, pushed);
  if (last && !(await commitAt(last.head))) return null;
  const ahead = await unpushedPast(dir, pushed, head);
  return ahead ? { pushed, ...ahead } : undefined;
}

/** The commits last read past `pushed`, which stand while a new read answers null. */
export function lastUnpushed(
  record: TaskRecord,
  pushed = record.delivery?.headSha,
): NonNullable<TaskRecord["delivery"]>["unpushed"] {
  const last = record.delivery?.unpushed;
  return last && last.pushed === pushed ? last : undefined;
}

/**
 * Saves a task's unpushed commits as the check watch reads them after each
 * turn (`TaskDelivery.unpushed`). A read nothing can answer saves nothing,
 * so the reading a merge card's hold stands on outlasts a paired computer
 * out of reach for a moment (INF-8206) and a folder that is gone.
 */
export async function recordUnpushed(
  tasks: Pick<TaskService, "get" | "delivery">,
  taskId: string,
  machines?: Pick<CrewMachines, "unpushed">,
): Promise<void> {
  const record = tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return;
  const unpushed = await unpushedCommits(record, undefined, machines);
  if (unpushed === null || (!unpushed && !record.delivery?.unpushed)) return;
  tasks.delivery.recordChangeEvidence(taskId, { unpushed });
}

/**
 * Saves the unpushed commits of a task whose change the check watch does
 * not read (`CheckWatcher.readsPushed`), as each turn ends: one with no
 * pull request yet, or on a plain Git host, which has none. They count past
 * the version the branch's own remote-tracking copy holds. The task runs
 * here: only such work is left behind by a takeover (docs/devices.md, "What
 * the takeover brings back"). A change the watch does read keeps the
 * watch's reading alone, which counts past the version it read there, since
 * a hold on Merge compares the two.
 */
export async function recordUnpushedUnwatched(
  tasks: Pick<TaskService, "get" | "delivery">,
  taskId: string,
  watched: (record: TaskRecord) => boolean,
): Promise<void> {
  const unwatched = () => {
    const record = tasks.get(taskId);
    if (!record || TaskService.isClosed(record) || record.kind !== "work") return undefined;
    if (record.deviceId || record.delivery?.checkTarget || watched(record)) return undefined;
    return record;
  };
  const record = unwatched();
  const dir = record && checkoutHere(record);
  if (!record?.branch || !dir) return;
  const pushed = await pushedTipOf(dir, record.branch);
  if (!pushed) return;
  const unpushed = await unpushedCommits(record, pushed);
  const now = unwatched();
  if (!now || unpushed === null || (!unpushed && !now.delivery?.unpushed)) return;
  tasks.delivery.recordChangeEvidence(taskId, { unpushed });
}

/**
 * Saves a local-only task's committed tip as the check watch reads it after
 * each turn (`TaskDelivery.localTip`, #483), read where the working copy
 * lives as a story reads it. Written only when the tip moved, so `at` is
 * when the tip was first read at that commit. A working copy that cannot
 * answer saves nothing, so the last reading stands.
 */
export async function recordLocalTip(
  options: {
    tasks: Pick<TaskService, "get" | "delivery">;
    machines?: Pick<CrewMachines, "checkedOut">;
    workspace: Pick<WorkspaceService, "branchHead">;
  },
  taskId: string,
  now: number,
): Promise<void> {
  const record = options.tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return;
  const head = await checkedOutHead(options, record);
  if (!head || record.delivery?.localTip?.head === head) return;
  options.tasks.delivery.recordChangeEvidence(taskId, { localTip: { head, at: now } });
}

/**
 * The branch a task's working copy has checked out where it lives, when
 * that is not the task's own: the branch its crewmate committed on, as a
 * story follows it (INF-2490). A successor handed the task's own branch
 * then starts from work nobody built. Undefined on the task's own branch,
 * on a detached checkout, or where nothing answers, as a computer on an
 * older contract does: the caller hands on the task's own branch, as a
 * story does then.
 */
export async function otherCheckedOutBranch(
  options: { machines?: Pick<CrewMachines, "checkedOut"> },
  record: TaskRecord,
): Promise<string | undefined> {
  const dir = checkoutHere(record);
  const branch = record.deviceId
    ? (await options.machines?.checkedOut(record.id))?.branch
    : dir
      ? await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => undefined)
      : undefined;
  return branch && branch !== record.branch ? branch : undefined;
}
