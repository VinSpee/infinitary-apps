import type { TaskDetail } from "./tasks";

export type RecordBuildsOn = NonNullable<NonNullable<TaskDetail["basis"]>["task"]>;

/**
 * The task a record's Builds on row names (docs/task-record.md, "The Info
 * tab"): the one its basis resolves to now. None when the basis is also the
 * parent, which Part of already names, when it resolves to nothing, and from
 * an older home. The phone kits keep the same rule and replay its cases
 * (`scripts/generate-phone-scene.ts`).
 */
export function recordBuildsOn(
  detail: Pick<TaskDetail, "basis" | "parentId">,
): RecordBuildsOn | null {
  const task = detail.basis?.task;
  return task && task.id !== detail.parentId ? task : null;
}
