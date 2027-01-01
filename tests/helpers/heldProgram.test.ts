import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { hostEnv } from "../../src/core/hostEnv";
import { untilReleased } from "./heldProgram";
import { scratchDir } from "./scratchDirs";

// Intent: INF-22760: "a program held by a Secrets test ends when that test
// fails, times out or its run is stopped". Loops left by ended runs had gone on
// for over a day on one computer (INF-21338). A failed or timed-out test's
// folder is removed; a killed run leaves the folder and never releases.
it.each<[string, number, (dir: string, release: string) => void]>([
  ["its test releases it", 5_000, (_dir, release) => writeFileSync(release, "")],
  ["its folder is removed", 5_000, (dir) => rmSync(dir, { recursive: true })],
  ["nothing releases it and its folder stays", 5, () => {}],
])("a held program ends once %s", async (_why, limit, end) => {
  const dir = scratchDir("held program's ");
  const release = join(dir, "release");
  const program = spawn("/bin/sh", ["-c", `echo held\n${untilReleased(release, limit)}`], {
    env: hostEnv(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  onTestFinished(() => void program.kill("SIGKILL"));
  const exited = once(program, "exit");
  await once(program.stdout, "data");
  end(dir, release);
  expect(await exited).toEqual([0, null]);
});
