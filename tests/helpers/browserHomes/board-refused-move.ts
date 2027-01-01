import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/**
 * One task in Backlog, in Queued, or already started, beside one it can wait on. Boot moves a
 * task that could not stay where it was: a start that holds no working copy goes back to
 * Backlog, and a queued task that nothing blocks is started.
 */
export default function seed(
  userDataDir: string,
  { title, lane }: { title: string; lane: "backlog" | "queued" | "working" },
): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    seedTask(tasks, {
      id: "first",
      title: "Clear the deck",
      status: "queued",
      startPolicy: "on-request",
    });
    if (lane === "working") {
      const worktreeDir = join(userDataDir, "crew", "moved");
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, { id: "moved", title, status: "idle", worktreeDir });
    } else {
      seedTask(tasks, {
        id: "moved",
        title,
        status: "queued",
        ...(lane === "queued" ? { blockedBy: ["first"] } : { startPolicy: "on-request" }),
      });
    }
  } finally {
    db.close();
  }
}
