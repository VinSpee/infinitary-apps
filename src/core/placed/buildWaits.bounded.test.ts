import { type BuildWait, buildsElsewhereWords, buildWaitWords } from "@shared/buildWaits";
import * as m from "@shared/i18n/messages.generated";
import { type LoadRun, type LoadSnapshot, NORMAL_PRIORITY } from "@shared/load";
import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { expect, it } from "vitest";
import { ComputerLoads } from "./computerLoads";

// Intent: the task's words, "An unknown wait is shown as unknown, never as none".
//
// 1. A computer's wait shows as a number only while the home holds a current reading of its line, and then as exactly
//    the runs waiting there; in every other case it shows as unknown.
//
// Bounded check: every line of up to RUNS runs, each waiting or running, under every way a computer's reading can
// stand, through the home's real receiver and the window's real words, in the menu and in the line above the buttons.
// Not reached: a computer that reports its own line wrongly, and the seconds between a reading and what it shows.

const RUNS = 4;
const HOW = [
  "never-read",
  "current",
  "old",
  "out-of-reach",
  "came-back",
  "failed",
  "stopped",
] as const;

const lines = (length: number): LoadRun["state"][][] =>
  length === 0
    ? [[]]
    : lines(length - 1).flatMap((line) => [
        [...line, "waiting"],
        [...line, "running"],
      ]);
const EVERY_LINE = Array.from({ length: RUNS + 1 }, (_, length) => lines(length)).flat();

async function waitOf(states: LoadRun["state"][], how: (typeof HOW)[number]) {
  const runs = states.map(
    (state, at): LoadRun => ({
      id: `ca5b9ada-aff3-452b-a4ce-a7cd9232423${at}`,
      taskId: `task-${at}`,
      demand: { cpu: 1, memoryBytes: 1024 },
      state,
      ahead: at,
      priority: NORMAL_PRIORITY,
    }),
  );
  const snapshot: LoadSnapshot = {
    runs,
    ...(how === "stopped" ? { stopped: { cause: "disk-full", since: 0 } } : {}),
  };
  let now = 0;
  let reachable = true;
  let answers = true;
  let contact: (event: { deviceId: string; contact: "in-reach" | "gone" }) => void = () => {};
  const loads = new ComputerLoads({
    local: { snapshot: () => snapshot, taskIds: () => [], reconsider: () => {} },
    overrides: () => [],
    moving: () => [],
    now: () => now,
    work: {
      ask: async () => {
        if (!answers) throw new Error("The connection went.");
        return snapshot;
      },
      inReach: () => reachable,
      takesCurrentWork: () => true,
      onWorkDevice: (listener) => {
        contact = listener as typeof contact;
        return () => {};
      },
    },
  });
  if (how !== "never-read") await loads.refresh("mini");
  if (how === "old") now = RESOURCE_MAX_AGE_MS + 1;
  if (how === "out-of-reach") reachable = false;
  if (how === "came-back") contact({ deviceId: "mini", contact: "in-reach" });
  if (how === "failed") {
    answers = false;
    await loads.refresh("mini");
  }
  const waiting = loads.waitingNow("mini");
  loads.dispose();
  return waiting;
}

it("shows a wait as a number only from a current reading, and as unknown in every other case", async () => {
  let cases = 0;
  for (const how of HOW)
    for (const states of EVERY_LINE) {
      const waiting = await waitOf(states, how);
      const place = (id: string, name: string): BuildWait => ({
        id,
        name,
        ...(waiting === undefined ? {} : { waiting }),
      });
      const waits = {
        ok: true as const,
        computers: [place("mini", "Harbor mini"), { id: "this-mac", name: "Kestrel", waiting: 3 }],
        plan: "this-mac",
        builds: ["mini"],
      };
      const count = states.filter((state) => state === "waiting").length;
      const current = how === "current";
      const label = `${how}: ${states.join(", ") || "no runs"}`;
      expect(buildWaitWords(waits, "mini"), label).toBe(
        current ? m.buildMenuHeavyRunsWaiting({ count }) : m.buildMenuWaitUnknown(),
      );
      for (const picked of [undefined, "mini"])
        expect(buildsElsewhereWords(waits, picked), label).toEqual([
          m.buildMenuBuildsElsewhere({
            builds: "Harbor mini",
            buildsWait: current
              ? m.buildMenuHeavyRunsWaiting({ count })
              : m.buildMenuWaitUnknownInLine(),
            plan: "Kestrel",
            planWait: m.buildMenuHeavyRunsWaiting({ count: 3 }),
          }),
        ]);
      expect(buildsElsewhereWords(waits, "this-mac"), label).toEqual([]);
      cases += 1;
    }
  expect(cases).toBe(HOW.length * EVERY_LINE.length);
  expect(buildWaitWords(null, "mini")).toBe(m.buildMenuWaitUnknown());
});
