import { readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import koffi from "koffi";
import { writePrivate } from "../devices/identity";
import { ownWindowsBirth, windowsRunHolds } from "../placed/windowsProcesses";
import { hostPlatform, hostPlatformProfile } from "../platform";
import { predatesBoot, processAlive } from "./lock";
import { RUN_RECORD_FILE, readJsonFile } from "./windowsTask";

/**
 * Whether a run's record (`run.json`) or Chromium's lock (`SingletonLock`) still
 * names the process that left it (docs/run.md, "Whose number it is"). A power
 * loss leaves both behind and the system gives their number to another program,
 * so every reader of either asks here, never the number alone.
 *
 * The process's birth answers it wherever one was kept: no later program shares
 * it, and it stands still when the clock is set, so a live run never reads as
 * old. A record or lock without one, from an earlier version or a process that
 * ended before it kept it, counts only when it was written since this computer
 * last started (`predatesBoot`).
 */

/** Whether the program under a number runs and, with a birth, is that one; null where that cannot be told. */
export type RunAlive = (pid: number, birth?: string) => boolean | null;

/** Beside Chromium's lock, which has room for a number alone: the birth of the process that took it. */
export const LOCK_HOLDER_FILE = "lock-holder.json";

/** A program Linux hides, so another account's (`hidepid`). */
const ANOTHER_ACCOUNTS = "";

/** `<sys/sysctl.h>`: CTL_KERN, KERN_PROC, KERN_PROC_PID, and `struct kinfo_proc`, which opens with the birth. */
const PROCESS_BY_NUMBER = [1, 14, 1] as const;
const KINFO_PROC_BYTES = 648;

type Sysctl = (
  name: number[],
  names: number,
  old: Buffer,
  length: [number],
  value: null,
  size: number,
) => number;
let sysctl: Sysctl | undefined;

/** The birth macOS keeps for any account's program, which `proc_pidinfo` tells its own account alone. */
function macBirthOf(pid: number): string | null {
  // i18n-exempt: a native function signature, never shown to a person.
  sysctl ??= koffi
    .load("/usr/lib/libSystem.B.dylib")
    .func(
      "int sysctl(int *name, unsigned int names, _Out_ void *old, _Inout_ size_t *length, void *value, size_t size)",
    ) as Sysctl;
  const info = Buffer.alloc(KINFO_PROC_BYTES);
  const length: [number] = [KINFO_PROC_BYTES];
  const name = [...PROCESS_BY_NUMBER, pid];
  if (sysctl(name, name.length, info, length, null, 0) !== 0) return null;
  // A number nobody holds answers with nothing.
  if (length[0] !== KINFO_PROC_BYTES) return null;
  return `mac:${info.readBigInt64LE(0)}.${info.readInt32LE(8)}`;
}

/** A file of the kernel's own, which no disk stands behind. */
const kernelText = (path: string) => readFileSync(path, "utf8");

/**
 * The birth of the program under `pid` on a Mac or Linux, whichever account's
 * it is: `ANOTHER_ACCOUNTS` where Linux hides it, null where it cannot be
 * read. Linux counts a birth from the computer's start, so it carries which
 * start that was.
 */
export function posixBirthOf(pid: number): string | null {
  try {
    if (hostPlatform() === "darwin") return macBirthOf(pid);
    const boot = kernelText("/proc/sys/kernel/random/boot_id").trim();
    const stat = kernelText(`/proc/${pid}/stat`);
    // The name may hold spaces and brackets, so the fields count from its last bracket.
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return boot && ticks ? `linux:${boot}:${ticks}` : null;
  } catch (error) {
    const { code, path } = error as NodeJS.ErrnoException;
    return code === "ENOENT" && path === `/proc/${pid}/stat` ? ANOTHER_ACCOUNTS : null;
  }
}

/** This process's own birth, for its record and its lock; null where the system would not say. */
export function ownBirth(): string | null {
  return hostPlatformProfile().windows ? ownWindowsBirth() : posixBirthOf(process.pid) || null;
}

/**
 * Whether the run under `pid` is the one its record names: false once no
 * program holds the number or, with the birth its record keeps, another
 * program does; null where that program's birth cannot be read. A record
 * without a birth is read by its number alone. Only true lets a reader treat
 * the run as its own - to join beside it, stop it or ask it to end - while a
 * wait for its end reads null as still running.
 */
export function runIdentity(pid: number, birth?: string): boolean | null {
  if (!processAlive(pid)) return false;
  if (!birth) return true;
  if (hostPlatformProfile().windows) return windowsRunHolds(pid, birth);
  const born = posixBirthOf(pid);
  return born === null ? null : born === birth;
}

/**
 * Whether `pid` is still the process that wrote the record or lock at `path`,
 * the one rule every reader asks. Windows' lock is held by a live process or
 * free, so a record there needs no reading of its age.
 */
export function stillNames(
  path: string,
  pid: number,
  birth: string | undefined,
  alive: RunAlive = runIdentity,
): boolean | null {
  if (!birth && !hostPlatformProfile().windows && predatesBoot(path)) return false;
  return alive(pid, birth);
}

/** Keeps this process's birth beside the lock it just took; where it cannot, the lock's age is read instead. */
export function noteLockHolder(dataDir: string): void {
  const birth = ownBirth();
  if (hostPlatformProfile().windows || !birth) return;
  try {
    writePrivate(
      join(dataDir, LOCK_HOLDER_FILE),
      `${JSON.stringify({ pid: process.pid, birth })}\n`,
    );
  } catch (error) {
    console.warn(`[app] could not note who holds the folder: ${(error as Error).message}`);
  }
}

/**
 * The live process Chromium's lock link names; null where there is no lock or
 * its process is gone, undefined where the link cannot be read.
 */
export function lockLinkHolder(
  dataDir: string,
  alive: RunAlive = runIdentity,
): number | null | undefined {
  const path = join(dataDir, "SingletonLock");
  let link: string;
  try {
    link = readlinkSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
  const pid = Number(link.slice(link.lastIndexOf("-") + 1));
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const birth =
    birthKept(dataDir, LOCK_HOLDER_FILE, pid) ?? birthKept(dataDir, RUN_RECORD_FILE, pid);
  return stillNames(path, pid, birth, alive) === false ? null : pid;
}

/** The birth `file` keeps for the process `pid`; a run's own record serves where the lock's note is not there. */
function birthKept(dataDir: string, file: string, pid: number): string | undefined {
  const kept = readJsonFile(join(dataDir, file)) as { pid?: unknown; birth?: unknown } | null;
  return kept?.pid === pid && typeof kept.birth === "string" ? kept.birth : undefined;
}
