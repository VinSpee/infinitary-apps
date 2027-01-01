/**
 * @journey-area src/core/helper/runHolder.ts
 *
 * What a power loss leaves of a background run, as it stands once the computer started again: an
 * earlier version's record and Chromium's lock, older than that start, their number now `pid`'s.
 */
import { lutimesSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { RUN_MARKER } from "../../src/main/runCommand";

export function leaveRunBehind(dataDir: string, pid: number): void {
  const before = Date.now() / 1000 - uptime() - 3_600;
  const record = join(dataDir, RUN_MARKER);
  const startedAt = new Date(before * 1000).toISOString();
  writeFileSync(record, JSON.stringify({ pid, startedAt, agent: true }));
  utimesSync(record, before, before);
  const lock = join(dataDir, "SingletonLock");
  symlinkSync(`${hostname()}-${pid}`, lock);
  lutimesSync(lock, before, before);
}
