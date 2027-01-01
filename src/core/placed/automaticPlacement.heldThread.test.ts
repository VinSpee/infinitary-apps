import { PLACEMENT_FACTS_SINCE, type PlacementFacts } from "@shared/placement";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { facts, macMini, opus, world } from "../../../tests/helpers/automaticPlacementWorld";
import { heldThread, seeded, unevenTurn } from "../../../tests/helpers/heldThread";
import { preparePolicyOnlyRoute } from "../../../tests/helpers/policyOnlyRouting";
import type { RoutePreview, Router } from "../routing/router";
import type { WorkDevices } from "./workDevices";

// Outside issues #2467 and #2707. The rule: what Automatic read from a computer decides a start
// whatever time that start stood in the shared line, whatever time the optional read of placed work
// took there and whatever time this thread was held; what was read before the computer slept never
// does. A wait names which of its reads failed it and how.

let thread: ReturnType<typeof heldThread>;
beforeEach(() => {
  thread = heldThread();
});
afterEach(() => thread.restore());

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A world whose shared line and optional read take as long as told, and whose facts answer after 3 s. */
function slowWorld(lineMs = 0, readMs = 0, localFacts = async () => facts as PlacementFacts) {
  const line = { ms: lineMs, readMs, entered: false };
  const w = world(thread.now, {
    router: {
      inOrder: async <T>(operation: () => Promise<T>) => {
        line.entered = true;
        await after(line.ms);
        return operation();
      },
      prepare: async (options: Parameters<typeof preparePolicyOnlyRoute>[0]) => {
        await after(line.readMs);
        return preparePolicyOnlyRoute(options);
      },
      preview: () => opus,
      commit: (_taskId: string, preview: RoutePreview) => preview.result,
      propose: (_taskId: string, preview: RoutePreview) => preview.result,
    } as unknown as Router,
    localFacts,
  });
  return { ...w, line };
}
const inThreeSeconds = async () => {
  await after(3_000);
  return facts;
};

type Start = Awaited<ReturnType<ReturnType<typeof world>["start"]>>;
type Turn = { hold: number; free: number };
const notHeld = (): Turn => ({ hold: 0, free: 100 });
const unevenly = (seed: number) => {
  const next = seeded(seed);
  return () => unevenTurn(next);
};

/** Runs the thread turn by turn until the start answers, each hold before its free stretch. */
async function answer(start: Promise<Start>, turn: () => Turn): Promise<Start | "no answer"> {
  let answered: Start | "no answer" = "no answer";
  void start.then((value) => {
    answered = value;
  });
  for (let turns = 0; turns < 5_000 && answered === "no answer"; turns++) {
    const { hold, free } = turn();
    if (hold) thread.hold(hold);
    await thread.freely(free);
  }
  return answered;
}
const waitOf = (start: Start | "no answer") =>
  typeof start === "object" && "wait" in start ? start.wait.words : start;

const LINE_MS = [0, 9_000, 30_000];
/** Nothing, and the record reader's own limit (`RECORD_READER_TIMEOUTS.answerMs`). */
const READ_MS = [0, 10_000];
/** No hold, and two uneven patterns of them. */
const HOLDS = [undefined, 0x2467, 0x2707];
/** Every line, read and pattern of holds a start is tried with. */
const CASES = LINE_MS.flatMap((line) =>
  READ_MS.flatMap((read) => HOLDS.map((seed) => ({ line, read, seed }))),
);

describe("the age of what Automatic read from a computer", () => {
  it.each([
    ["a new start", false],
    ["a start already given its computer", true],
  ])("leaves out the line, the optional read and held time for %s", async (_name, given) => {
    for (const { line, read, seed } of CASES) {
      const w = slowWorld(0, 0, inThreeSeconds);
      try {
        const task = w.task("ledger", "Fix the ledger footer");
        if (given) expect(await answer(w.start(task), notHeld)).toMatchObject({ routed: {} });
        await thread.freely(3_000);
        Object.assign(w.line, { ms: line, readMs: read });
        const turn = seed === undefined ? notHeld : unevenly(seed);
        const outcome = await answer(w.start(w.tasks.get(task.id) ?? task), turn);
        const said = `line ${line}, read ${read}, holds ${seed ?? "none"}: ${waitOf(outcome)}`;
        expect(outcome, said).toMatchObject({ computerId: null, routed: opus.result });
      } finally {
        w.dispose();
      }
    }
  });

  it.each([
    ["a new start", false],
    ["a start already given its computer", true],
  ])(
    "refuses what was read before the computer slept, in %s, and says so",
    async (_name, given) => {
      for (const { line, read, seed } of CASES.filter((each) => each.line + each.read > 0)) {
        const w = slowWorld(0, 0, inThreeSeconds);
        try {
          const task = w.task("ledger", "Fix the ledger footer");
          if (given) expect(await answer(w.start(task), notHeld)).toMatchObject({ routed: {} });
          await thread.freely(3_000);
          Object.assign(w.line, { ms: line, readMs: read, entered: false });
          const turn = seed === undefined ? notHeld : unevenly(seed);
          let slept = false;
          const outcome = await answer(w.start(w.tasks.get(task.id) ?? task), () => {
            if (slept || !w.line.entered) return turn();
            slept = true;
            return { hold: 60_000, free: 1 };
          });
          const said = `line ${line}, read ${read}, holds ${seed ?? "none"}`;
          expect(waitOf(outcome), said).toContain(": what it said it can run was too old");
        } finally {
          w.dispose();
        }
      }
    },
  );
});

describe("the limit on what Automatic reads from a computer", () => {
  it("lets a read that takes a second of the thread answer while the thread is held most of the time", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const w = slowWorld(0, 0, async () => {
        // Two hundred small steps, each needing a turn of the thread.
        for (let step = 0; step < 200; step++) await after(5);
        return facts;
      });
      try {
        const began = thread.now();
        const outcome = await answer(
          w.start(w.task("ledger", "Fix the ledger footer")),
          unevenly(seed),
        );
        expect(outcome, `holds ${seed}: ${waitOf(outcome)}`).toMatchObject({ computerId: null });
        // The holds alone outlast a limit read on the clock.
        expect(thread.now() - began).toBeGreaterThan(10_000);
      } finally {
        w.dispose();
      }
    }
  });

  it("still ends a read that never answers after 5 s of the thread's time, and names it", async () => {
    const w = slowWorld(0, 0, () => new Promise(() => {}));
    try {
      const began = thread.now();
      const outcome = await answer(w.start(w.task("ledger", "Fix the ledger footer")), notHeld);
      expect(waitOf(outcome)).toContain("This computer: did not say in time what it can run");
      expect(waitOf(outcome)).not.toContain("unknown");
      expect(thread.now() - began).toBeLessThan(6_000);
    } finally {
      w.dispose();
    }
  });

  it("names a read that failed", async () => {
    const w = slowWorld(0, 0, () => Promise.reject(new Error("sysctl could not be read")));
    try {
      const outcome = await answer(w.start(w.task("ledger", "Fix the ledger footer")), notHeld);
      expect(waitOf(outcome)).toContain("This computer: could not say what it can run");
    } finally {
      w.dispose();
    }
  });

  it("names this computer in the reader's own words for a start already given it", async () => {
    let fails = false;
    const w = slowWorld(0, 0, async () => {
      if (fails) throw new Error("sysctl could not be read");
      return facts;
    });
    try {
      const task = w.task("ledger", "Fix the ledger footer");
      expect(await answer(w.start(task), notHeld)).toMatchObject({ computerId: null, routed: {} });
      await thread.freely(3_000);
      fails = true;
      const outcome = await answer(w.start(w.tasks.get(task.id) ?? task), notHeld);
      expect(waitOf(outcome)).toContain("This computer: could not say what it can run");
      const said = JSON.stringify(outcome);
      expect(said).toContain('"placeReasonFailedHere"');
      expect(said).not.toContain('"computer":"This computer"');
    } finally {
      w.dispose();
    }
  });

  it("names a connection made anew during a read, not what an earlier read of that computer met", async () => {
    let reconnect: (device: { deviceId: string }) => void = () => {};
    let during = () => {};
    const w = world(thread.now, {
      // Only the Mac mini could take it.
      localFacts: async () => ({ ...facts, chip: "x64" }),
      devices: () => [macMini],
      work: {
        onWorkDevice: (listener: typeof reconnect) => {
          reconnect = listener;
          return () => {};
        },
        inReach: () => true,
        version: () => ({ contract: PLACEMENT_FACTS_SINCE }),
        ask: async () => {
          during();
          throw new Error("The link closed.");
        },
      } as unknown as WorkDevices,
    });
    try {
      const task = w.task("ledger", "Fix the ledger footer");
      expect(waitOf(await answer(w.start(task), notHeld))).toContain(
        "Mac mini: could not say what it can run",
      );
      await thread.freely(3_000);
      during = () => reconnect({ deviceId: macMini.id });
      const again = waitOf(await answer(w.start(task), notHeld));
      expect(again).toContain("Mac mini: its connection was made anew while it was asked");
      expect(again).not.toContain("could not say");
    } finally {
      w.dispose();
    }
  });
});
