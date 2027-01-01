import { expect, type Page } from "@playwright/test";
import type { TaskDetail } from "../../src/shared/tasks";

/**
 * The task with this title, once its turn has ended and its report holds
 * `words`. An idle task may not have reported yet: a command past the shell's
 * limit (`SYNC_CAP_MS`) ends the turn without a word until its job exits, and
 * the board can read idle before the first turn starts.
 */
export async function reportedTask(
  page: Page,
  title: string,
  words: string,
): Promise<TaskDetail & { outcome: string }> {
  let reported: (TaskDetail & { outcome: string }) | undefined;
  await expect
    .poll(
      async () => {
        const task = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
          (row) => row.title === title,
        );
        if (task?.activity !== "idle") return "";
        const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
        reported = { ...detail, outcome: detail.outcome ?? "" };
        return reported.outcome;
      },
      { timeout: 45_000 },
    )
    .toContain(words);
  if (!reported) throw new Error(`"${title}" was never read`);
  return reported;
}
