import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { z } from "zod";
import { loadGroupExists } from "../../src/core/placed/loadGroup";
import { heldSchema } from "../../src/core/placed/loadRunCalls";

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Releases a task's declared run (`scenarios/loadRun.ts`) and waits until its programs and the
 * `infinitary-load-axi` command holding it have ended. A closing app ends that command alone: the
 * run leads a process group of its own and goes on, so a journey that closes without this wait can
 * leave it to the check at the run's end, which names a program and no journey.
 * `dataDir` is the data folder of the computer whose line holds the run, `release` the run's
 * `LOAD_RUN_RELEASE` in the task's folder there.
 */
export async function endLoadRun(dataDir: string, taskId: string, release: string): Promise<void> {
  const held = z
    .array(heldSchema)
    .parse(JSON.parse(readFileSync(join(dataDir, "load", "holds.json"), "utf8")))
    .find((run) => run.taskId === taskId);
  if (!held?.caller) throw new Error(`The line holds no run of ${taskId} with its command`);
  const { pid, caller } = held;
  writeFileSync(release, "done");
  await expect
    .poll(() => ({ run: loadGroupExists(pid), command: running(caller.pid) }), { timeout: 30_000 })
    .toEqual({ run: false, command: false });
}
