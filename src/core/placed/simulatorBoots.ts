import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { machineIdentity } from "./machineTies";

/**
 * Which task's shell booted a running iOS or iPadOS simulator
 * (docs/helper/simulator-boots.md). CoreSimulator starts every simulator itself, so
 * nothing in the process table leads back to the shell that asked for it. `simctl boot`
 * hands its caller's `SIMCTL_CHILD_` variables to the simulator, and
 * CoreSimulator writes them in the device's boot file, anew at each boot. So a
 * mark every task's shell carries names the task, whatever runner called
 * `simctl`. `simctl bootstatus -b` and Xcode's own boots hand none on.
 */
const BOOT_MARK = "INFINITARY_TASK";
const MARKED = new RegExp(`<key>${BOOT_MARK}</key>\\s*<string>([^<]+)</string>`);

/** What a task's shell on a Mac carries, so a simulator booted from it names the task. */
export function simulatorBootMark(taskId: string): Record<string, string> {
  return { [`SIMCTL_CHILD_${BOOT_MARK}`]: taskId };
}

/**
 * The task each simulator among `machines` was booted from, by its device's
 * identifier; one with no mark is left out. A boot file also holds every other
 * variable its boot was given, which can be a secret, so only the mark is taken
 * from it.
 */
export async function readSimulatorBoots(
  machines: ReadonlyMap<number, readonly string[]>,
  home: string = homedir(),
): Promise<Map<string, string>> {
  const boots = await Promise.all(
    [...machines.values()].map(async (files) => {
      const { kind, name } = machineIdentity(files);
      if (kind !== "ios-simulator" || !name) return [];
      const device = join(home, "Library/Developer/CoreSimulator/Devices", name);
      const boot = await readFile(
        join(device, "data/var/run/launchd_bootstrap.plist"),
        "utf8",
      ).catch(() => "");
      const taskId = MARKED.exec(boot)?.[1];
      return taskId ? [[name, taskId] as const] : [];
    }),
  );
  return new Map(boots.flat());
}
