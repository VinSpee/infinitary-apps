import { type ChildProcess, spawn } from "node:child_process";
import { lutimesSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { LOCK_HOLDER_FILE, ownBirth, posixBirthOf } from "@core/helper/runHolder";
import { RUN_STOP_FOR_FILE } from "@core/helper/windowsTask";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { askForLink } from "./linkCommand";
import {
  commandHolding,
  lockHeldByAnother,
  lockHolder,
  RUN_MARKER,
  runningByCommand,
  stopRunningCommand,
} from "./runCommand";
import { readRunStatus } from "./runStatus";

/**
 * The rule (INF-25323, outside issue #3919): a run's record and lock count as a run exactly while
 * the process that wrote them runs, whoever has its number now and however the clock was set since.
 * One kept by an earlier version, with no birth, counts when it was written since this computer
 * last started. Every case below is run on real files and real processes, through every reader.
 */

const WRITERS = ["runs", "ended, its number another program's", "ended, its number free"] as const;
/** When the files say they were written: "before the last start" is also what a clock set forward makes of a live run's. */
const TIMES = ["since the last start", "before the last start", "in the future"] as const;
/** Where the writer's birth is kept; an earlier version keeps it nowhere. */
const KEPT = ["record and lock", "record", "lock, with no record", "nowhere"] as const;

const started: ChildProcess[] = [];
const program = () => {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  started.push(child);
  return child as ChildProcess & { pid: number };
};
const ended = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => child.once("exit", () => resolve()));

afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

describe.skipIf(process.platform === "win32")("whose number a run's record and lock name", () => {
  const cases = WRITERS.flatMap((writer) =>
    TIMES.flatMap((time) => KEPT.map((kept) => ({ writer, time, kept }))),
  ).filter(
    // With no birth kept, the files' age alone decides: nothing tells these apart.
    ({ writer, time, kept }) =>
      kept !== "nowhere" ||
      writer === "ended, its number free" ||
      (writer === "runs") === (time !== "before the last start"),
  );

  it.each(cases)(
    "written $time by a process that $writer, its birth kept in: $kept",
    async (at) => {
      const dataDir = scratchDir("infinitary-run-holder-");
      const holder = program();
      // Another program's birth stands for the writer's that ended.
      const birth = posixBirthOf(at.writer === "runs" ? holder.pid : process.pid);
      expect(birth).toMatch(/^(mac|linux):/);
      if (at.writer === "ended, its number free") {
        holder.kill("SIGKILL");
        await ended(holder);
      }
      const { pid } = holder;
      const noted = at.kept !== "lock, with no record";
      const startedAt = "2026-10-25T17:00:00.000Z";
      const record = join(dataDir, RUN_MARKER);
      const lock = join(dataDir, "SingletonLock");
      const births = { record: at.kept.startsWith("record"), lock: at.kept.includes("lock") };
      if (noted)
        writeFileSync(
          record,
          JSON.stringify({ pid, startedAt, agent: true, ...(births.record ? { birth } : {}) }),
        );
      if (births.lock)
        writeFileSync(join(dataDir, LOCK_HOLDER_FILE), JSON.stringify({ pid, birth }));
      symlinkSync(`${hostname()}-${pid}`, lock);
      const now = Date.now();
      const written = {
        "since the last start": now,
        "before the last start": now - uptime() * 1000 - 3_600_000,
        "in the future": now + 3_600_000,
      }[at.time];
      lutimesSync(lock, written / 1000, written / 1000);
      if (noted) utimesSync(record, written / 1000, written / 1000);

      const holds = at.writer === "runs";
      const runs = holds && noted;
      const own = { pid, startedAt };
      expect({
        lock: lockHolder(dataDir),
        another: lockHeldByAnother(dataDir),
        link: (await askForLink(dataDir, "computer")).kind,
        window: commandHolding(dataDir),
        waits: runningByCommand(dataDir),
        status: readRunStatus(dataDir).running,
      }).toEqual({
        lock: holds ? pid : null,
        another: holds,
        link: holds ? "no-answer" : "not-running",
        window: { running: runs, owned: runs ? own : null, known: runs },
        waits: runs,
        // A window holding the folder with no record is another holder, never a stopped run.
        status: holds && !noted ? null : runs,
      });
      // The real signal, to the real process.
      expect(stopRunningCommand(dataDir)).toBe(runs);
      if (runs) {
        await ended(holder);
        expect(holder.signalCode).toBe("SIGTERM");
      } else if (at.writer !== "ended, its number free") {
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect([holder.exitCode, holder.signalCode]).toEqual([null, null]);
      }
    },
  );

  it("is not the writer's when another account's program has it", () => {
    const dataDir = scratchDir("infinitary-run-holder-");
    // The system's first program, never signalled here.
    const pid = 1;
    const birth = ownBirth();
    writeFileSync(
      join(dataDir, RUN_MARKER),
      JSON.stringify({ pid, startedAt: "2026-10-25T17:00:00.000Z", agent: true, birth }),
    );
    writeFileSync(join(dataDir, LOCK_HOLDER_FILE), JSON.stringify({ pid, birth }));
    symlinkSync(`${hostname()}-${pid}`, join(dataDir, "SingletonLock"));
    expect({
      lock: lockHolder(dataDir),
      window: commandHolding(dataDir),
      status: readRunStatus(dataDir).running,
    }).toEqual({
      lock: null,
      window: { running: false, owned: null, known: false },
      status: false,
    });
  });

  it("gets Stop's request and no signal where its birth cannot be read", async () => {
    const dataDir = scratchDir("infinitary-run-holder-");
    const holder = program();
    const run = { pid: holder.pid, startedAt: "2026-10-25T17:00:00.000Z" };
    writeFileSync(
      join(dataDir, RUN_MARKER),
      JSON.stringify({ ...run, agent: true, birth: posixBirthOf(holder.pid) }),
    );
    symlinkSync(`${hostname()}-${holder.pid}`, join(dataDir, "SingletonLock"));
    expect(stopRunningCommand(dataDir, () => null)).toBe(true);
    expect(JSON.parse(readFileSync(join(dataDir, RUN_STOP_FOR_FILE), "utf8"))).toMatchObject(run);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([holder.exitCode, holder.signalCode]).toEqual([null, null]);
  });
});
