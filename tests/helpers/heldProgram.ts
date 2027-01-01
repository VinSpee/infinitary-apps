import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shellWord } from "../../src/core/devices/shellWord";
import { waitCap } from "./loadClock";
import { scratchDir } from "./scratchDirs";

/**
 * Shell lines that hold a program until the test writes `release`, a file in
 * one of its scratch folders, and never for good. A failed or timed-out test
 * may leave it unwritten, and the removal of its folder ends the wait. Nothing
 * removes the folder once a stopped run's worker is killed too, so the wait
 * also counts down, for longer than the load clock lets a test run whose own
 * limit is `limit` milliseconds, vitest's default unless named.
 */
export function untilReleased(release: string, limit = 5_000, pollMs = 50): string {
  const held = `[ ! -e ${shellWord(release)} ] && [ -d ${shellWord(dirname(release))} ]`;
  return `left=${Math.ceil(waitCap(limit) / pollMs)}
while ${held} && [ "$left" -gt 0 ]; do sleep ${pollMs / 1000}; left=$((left - 1)); done`;
}

/**
 * Writes a program at `file` that stays running until `release`, so a test
 * can look at the app while its child is alive. `started` answers its pid.
 */
export function heldProgram(file: string): {
  started: () => Promise<number>;
  release: () => Promise<void>;
} {
  const dir = scratchDir("infinitary-held-program-");
  const started = join(dir, "started");
  const go = join(dir, "go");
  execFileSync("mkfifo", [started, go]);
  writeFileSync(file, `#!/bin/sh\necho "$$" > ${shellWord(started)}\nread go < ${shellWord(go)}\n`);
  chmodSync(file, 0o755);
  return {
    started: async () => Number(await readFile(started, "utf8")),
    release: () => writeFile(go, "\n"),
  };
}
