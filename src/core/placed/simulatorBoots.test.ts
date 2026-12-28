import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import simulator from "../../../tests/fixtures/memory-warnings/booted-simulator.json";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { taskStopsCommand } from "../tasks/taskStops";
import type { ProcessPass } from "./processResources";
import { ResourceSampler } from "./resourceSampler";
import { readSimulatorBoots } from "./simulatorBoots";

/**
 * The ask: a simulator a project's own runner booted from a task's shell counts
 * toward that task in a memory warning, even when the task's registered stop
 * names no device.
 */

/**
 * Fixture: the `launchd_bootstrap.plist` CoreSimulator wrote for a simulator a
 * project's runner booted with `simctl boot` under a task shell's environment
 * (Dec 28, 2026), with the home folder, device name, device identifier and task
 * renamed to the ones `booted-simulator.json` was recorded with.
 */
const BOOT_FILE = join(
  import.meta.dirname,
  "../../../tests/fixtures/memory-warnings/simulator-boot.plist",
);
const DEVICE = "72C3D9BB-44D8-4C57-9B7F-82E4E3994DFF";
const BOOTED_BY = "f170631d";
const machines = new Map([[simulator.launcher, simulator.launcherFiles]]);

function bootFile(home: string): string {
  const path = join(
    home,
    "Library/Developer/CoreSimulator/Devices",
    DEVICE,
    "data/var/run/launchd_bootstrap.plist",
  );
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

/** A home whose simulator was booted from `BOOTED_BY`'s shell. */
function bootedFromTask(): string {
  const home = scratchDir("infinitary-simulator-boots-");
  copyFileSync(BOOT_FILE, bootFile(home));
  return home;
}

/** The same home after a boot from no task's shell: CoreSimulator writes the file without the mark. */
function bootedOutside(): string {
  const home = scratchDir("infinitary-simulator-boots-");
  const mark = /\t+<key>INFINITARY_TASK<\/key>\n\t+<string>f170631d<\/string>\n/g;
  writeFileSync(bootFile(home), readFileSync(BOOT_FILE, "utf8").replaceAll(mark, ""));
  return home;
}

describe("the task a simulator was booted from", () => {
  it("is read from the device's boot file", async () => {
    expect(await readSimulatorBoots(machines, bootedFromTask())).toEqual(
      new Map([[DEVICE, BOOTED_BY]]),
    );
  });

  it("is unknown for a boot outside every task, a device with no boot file and a container's machine", async () => {
    expect(await readSimulatorBoots(machines, bootedOutside())).toEqual(new Map());
    expect(await readSimulatorBoots(machines, scratchDir("infinitary-simulator-boots-"))).toEqual(
      new Map(),
    );
    const container = `/Users/me/Library/Application Support/com.apple.container/containers/${DEVICE}/rootfs.ext4`;
    expect(await readSimulatorBoots(new Map([[70624, [container]]]), bootedFromTask())).toEqual(
      new Map(),
    );
  });
});

describe("a memory reading of a simulator the project's runner booted", () => {
  const rows = (simulator.rows as [number, number, number][]).map(([pid, parent, kb]) => ({
    pid,
    parent,
    group: pid,
    started: "Wed Dec 16 21:29:32 2026",
    bornMs: 1_797_474_572_000,
    cpuMs: 1000,
    residentBytes: kb * 1024,
  }));

  /** The reading while one task is open, its one stop calling the runner, which names no device. */
  async function reading(home: string, taskId: string) {
    const root = scratchDir("infinitary-simulator-boots-task-");
    taskStopsCommand(root, () => 1_797_474_500_000).add({
      label: "Scenario simulators",
      command: "npm run scenario:ios -- down",
    });
    let clock = 0;
    let user = 0;
    const sampler = new ResourceSampler({
      memory: () => ({ totalBytes: 24 * 1024 ** 3, freeBytes: 1024 ** 3, availableBytes: 0 }),
      cpus: () => [
        {
          model: "Recorded CPU",
          speed: 0,
          times: { user: ++user, nice: 0, sys: 1, idle: 1, irq: 0 },
        },
      ],
      processes: async (): Promise<ProcessPass> => ({
        rows,
        began: clock,
        ended: clock + 50,
        beganWall: 1_797_474_600_000 + clock,
        folders: new Map(),
      }),
      machines: async () => new Map(machines),
      simulatorBoots: (running) => readSimulatorBoots(running, home),
      disk: {
        roots: [],
        tasks: () => [
          {
            taskId,
            root,
            temp: join(root, "temp"),
            evidence: join(root, "evidence"),
          },
        ],
        discovery: async (paths) => new Map(paths.map((path) => [path, null])),
      },
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    const observation = await sampler.read();
    sampler.dispose();
    if (observation.status !== "sampled" || observation.processes?.status !== "sampled")
      throw new Error("Process observation unavailable");
    return observation.processes;
  }

  it("counts all 238 of its programs toward the task whose shell booted it", async () => {
    const processes = await reading(bootedFromTask(), BOOTED_BY);
    expect(processes.tasks).toEqual([
      expect.objectContaining({ taskId: BOOTED_BY, processCount: 238 }),
    ]);
    expect(processes.machines).toEqual([
      expect.objectContaining({
        kind: "ios-simulator",
        name: DEVICE,
        taskIds: [BOOTED_BY],
        processCount: 238,
      }),
    ]);
    expect(processes.other.processCount).toBe(0);
  });

  it.each([
    { boot: "outside every task", home: bootedOutside, open: BOOTED_BY },
    { boot: "from a task no longer open", home: bootedFromTask, open: "ac297dc0" },
  ])("leaves it unclaimed when it was booted $boot", async ({ home, open }) => {
    const processes = await reading(home(), open);
    expect(processes.tasks).toEqual([]);
    expect(processes.other.processCount).toBe(238);
  });
});
