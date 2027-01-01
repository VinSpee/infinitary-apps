import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemSchtasks } from "../../src/core/helper/background";
import {
  registerRunTask,
  WORK_TASK_AGAIN,
  windowsAccount,
  workTaskXml,
} from "../../src/core/helper/windowsTask";
import { scratchDir } from "../helpers/scratchDirs";
import { powershellPath, runTask } from "./windowsMachine";

/**
 * The fresh Windows check reads one scheduled task while the app under test
 * adds and deletes others (docs/windows.md, "The checks"): under Windows' own
 * Task Scheduler, with two programs doing nothing else meanwhile. Reading
 * every task to find the one failed about three reads in ten then.
 */
describe.runIf(process.platform === "win32")("one scheduled task while others come and go", () => {
  const SYSTEM32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const SCHTASKS = join(SYSTEM32, "schtasks.exe");
  const label = `com.getinfinitary.test.${process.pid}`;
  const user = userInfo().username;
  const schtasks = systemSchtasks(process.env);
  const drop = (name: string) => spawnSync(SCHTASKS, ["/Delete", "/TN", name, "/F"]);
  let enough = "";
  let others: Promise<unknown>[] = [];

  // Each ends by itself between a delete and the next add, so none of its tasks stays.
  beforeAll(() => {
    enough = join(scratchDir("one-task-others-"), "enough");
    others = [`${label}.other-1`, `${label}.other-2`].map((name) =>
      once(
        spawn(
          join(SYSTEM32, "cmd.exe"),
          [
            `/d /c for /L %i in (0,0,1) do @(if exist "${enough}" (exit) else (schtasks.exe /Create /TN ${name} /TR notepad.exe /SC ONCE /ST 23:59 /F & schtasks.exe /Delete /TN ${name} /F))`,
          ],
          { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true },
        ),
        "exit",
      ),
    );
  });

  afterAll(async () => {
    writeFileSync(enough, "");
    await Promise.all(others);
  }, 30_000);

  it("is read whole every time, and as none only once it is gone", async () => {
    const launcher = {
      executable: powershellPath,
      args: ["-NoProfile", "-Command", "Start-Sleep 600 #"],
    };
    const file = join(scratchDir("one-task-"), "task.xml");
    const work = workTaskXml({ launcher, account: windowsAccount(process.env, user) });
    // The repetition is read but never due: on a whole minute Windows would
    // refuse a second copy and write that over the run's last result.
    const xml = work.replace("<StartBoundary>2000-", "<StartBoundary>2100-");
    expect(xml).not.toBe(work);
    try {
      expect(await registerRunTask(schtasks, { label, file, xml })).toBe(true);
      expect(await schtasks(["/Run", "/TN", label])).toMatchObject({ ok: true });
      await expect.poll(() => runTask(label)?.state, { timeout: 30_000 }).toBe("Running");
      const reads = Array.from({ length: 20 }, () => runTask(label));
      expect(reads).toEqual(
        reads.map(() => ({
          state: "Running",
          // SCHED_S_TASK_RUNNING
          lastResult: String(0x41301),
          execute: powershellPath,
          arguments: '-NoProfile -Command "Start-Sleep 600 #" work run --background',
          userId: expect.stringMatching(new RegExp(`(^|\\\\)${user}$`, "i")),
          logonType: "Interactive",
          signInTriggers: "on",
          repeats: WORK_TASK_AGAIN,
        })),
      );
    } finally {
      await schtasks(["/End", "/TN", label]);
      drop(label);
    }
    expect(runTask(label)).toBe(null);
  }, 120_000);

  it("is watched to its end by the shell of the check's steps", () => {
    const dir = scratchDir("person-step-test-");
    // The check's machine has a standard person signed in; this one has the account the tests run as.
    const script = readFileSync(".github/windows-person/person-step.ps1", "utf8");
    const named = script.replace("$name = 'person'", `$name = '${user}'`);
    expect(named).not.toBe(script);
    writeFileSync(join(dir, "person-step.ps1"), named);
    writeFileSync(join(dir, "path-away.txt"), "C:\\none\r\n");
    writeFileSync(
      join(dir, "step.ps1"),
      "Start-Sleep 20\r\n'The step ran to its end.'\r\nexit 7\r\n",
    );
    const ran = spawnSync(
      powershellPath,
      // biome-ignore format: one command line
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(dir, "person-step.ps1"), join(dir, "step.ps1")],
      { cwd: dir, env: { ...process.env, RUNNER_TEMP: dir }, encoding: "utf8", timeout: 100_000 },
    );
    for (const name of readdirSync(dir).filter((each) => /^person-step-\w{32}$/.test(each)))
      drop(name);
    expect({ status: ran.status, stdout: ran.stdout.trim(), stderr: ran.stderr }).toEqual({
      status: 7,
      stdout: "The step ran to its end.",
      stderr: "",
    });
  }, 120_000);
});
