import { said } from "@shared/i18n/said";
import { syncTaskClone } from "../workspace/taskClone";
import { recordUnpushedUnwatched } from "./checkedOutHead";
import type { CrewCore } from "./crewCore";

/**
 * Reads what a turn that just ended left committed: a clone's commits come
 * into the project's repository once its crewmate rests, and then the ones
 * never pushed are counted. In that order, since the folder of a copy inside
 * a container holds this turn's commits only after the sync.
 */
export function readTurnCommits(
  core: Pick<CrewCore, "options" | "tasks" | "watch">,
  taskId: string,
): void {
  const { tasks } = core.options;
  const task = core.tasks.get(taskId);
  void syncTaskClone(tasks.get(taskId)?.worktreeDir ?? "")
    .then((apart) => {
      if (task && apart && task.branchApartAt !== apart.tip) {
        tasks.note(taskId, said("crewmateCloneBranchApart", { branch: apart.branch }), {
          news: true,
        });
      }
      if (task) task.branchApartAt = apart?.tip;
    })
    .catch((caught) =>
      console.warn(`[crew] the commits of ${taskId}'s clone did not come home:`, caught),
    )
    .then(() => recordUnpushedUnwatched(tasks, taskId, (record) => core.watch.readsPushed(record)))
    .catch((caught) =>
      console.warn(`[crew] could not read the unpushed commits of ${taskId}:`, caught),
    );
}
