import { describe, expect, it } from "vitest";
import { besideShell, commandRun } from "../../tests/helpers/besideShell";
import { stopEachTest } from "../../tests/helpers/shellStandIns";
import { ownedRunOf } from "./runCommand";

/**
 * Restart from this copy (docs/run.md, "A first mate on the work's kept copy"): a window opened
 * from Applications beside a first mate that runs from the work's kept copy restarts it from its
 * own copy through its starter, against the stand-ins in `tests/helpers/besideShell.ts`.
 */

stopEachTest();

const OLD = { pid: 41, startedAt: "2026-12-01T08:00:00.000Z", agent: true as const };

describe("Restart from this copy", () => {
  it("restarts the first mate from this copy and waits for it under the restarting notice", async () => {
    const command = commandRun();
    await command.open({ pid: OLD.pid, startedAt: OLD.startedAt }).settled();
    const at = besideShell(command.doorDir, {
      starts: true,
      readyMs: 2_000,
      keptCopy: true,
      records: { running: true, run: OLD, lastStop: null },
      ownedRun: (status) => ownedRunOf(status),
    });
    await at.shell.start();
    expect(at.shell.thisMac()).toMatchObject({ keptCopy: true });
    // The starter's load lets the old run go, which stops as Stop stops it, and starts this copy.
    at.starter.start.mockImplementation(async () => {
      await command.stop();
      at.command.records = {
        running: false,
        run: null,
        lastStop: {
          ...OLD,
          stoppedAt: new Date().toISOString(),
          reason: "signal",
          exitCode: 0,
          lines: [],
        },
      };
      return true;
    });
    expect(at.shell.restartHere()).toBe(true);
    expect(at.shell.restartHere()).toBe(false);
    expect(at.starter.start).toHaveBeenCalledTimes(1);
    const waiting = { state: "waiting", ending: "restart", byWindow: true };
    expect(at.shell.thisMac()).toMatchObject({ command: waiting });
    expect(at.shell.thisMac()).not.toHaveProperty("keptCopy");
    // Past a reading of the records, the old run's end is not the first mate stopping.
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(at.shell.thisMac()).toMatchObject({ command: waiting });
    // The run started from this copy welcomes the window: the notice goes, and no offer is left.
    const again = { pid: 42, startedAt: new Date().toISOString(), agent: true as const };
    at.command.records = { running: true, run: again, lastStop: null };
    await command.open({ pid: again.pid, startedAt: again.startedAt }).settled();
    await expect.poll(() => at.shell.thisMac()).not.toHaveProperty("command");
    expect(at.shell.thisMac()).not.toHaveProperty("keptCopy");
    expect(at.restartWindows).toHaveBeenCalled();
    expect(at.relaunch).not.toHaveBeenCalled();
  });

  it("runs the first mate in this window where its start cannot be given", async () => {
    const command = commandRun();
    await command.open({ pid: OLD.pid, startedAt: OLD.startedAt }).settled();
    const at = besideShell(command.doorDir, {
      starts: true,
      keptCopy: true,
      records: { running: true, run: OLD, lastStop: null },
      ownedRun: (status) => ownedRunOf(status),
    });
    await at.shell.start();
    at.starter.start.mockImplementation(async () => false);
    expect(at.shell.restartHere()).toBe(true);
    await expect.poll(() => at.relaunch.mock.calls).toEqual([[{ startHere: true }]]);
  });

  it("offers nothing beside a first mate that runs from another copy, or with no starter", async () => {
    for (const options of [{ starts: true }, { keptCopy: true }]) {
      const command = commandRun();
      await command.open({ pid: OLD.pid, startedAt: OLD.startedAt }).settled();
      const at = besideShell(command.doorDir, {
        ...options,
        records: { running: true, run: OLD, lastStop: null },
        ownedRun: (status) => ownedRunOf(status),
      });
      await at.shell.start();
      expect(at.shell.thisMac()).not.toHaveProperty("keptCopy");
      expect(at.shell.restartHere()).toBe(false);
      expect(at.starter.start).not.toHaveBeenCalled();
    }
  });
});
