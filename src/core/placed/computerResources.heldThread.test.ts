import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reading } from "../../../tests/helpers/automaticPlacementWorld";
import { heldThread, seeded, unevenTurn } from "../../../tests/helpers/heldThread";
import { ComputerResources } from "./computerResources";
import type { WorkDevices } from "./workDevices";

// Outside issue #2707: with the main thread held most of the time, every reading of a computer's
// resources was refused as late or as too old when it arrived, so no Automatic task started.

let thread: ReturnType<typeof heldThread>;
beforeEach(() => {
  thread = heldThread();
});
afterEach(() => thread.restore());

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function receiver(read: () => Promise<ReturnType<typeof reading>>): ComputerResources {
  return new ComputerResources({
    local: { read },
    work: { onWorkDevice: () => () => {}, inReach: () => false } as unknown as WorkDevices,
  });
}

/** Holds the thread unevenly until the promise settles. */
async function heldUntil<T>(settling: Promise<T>, seed: number): Promise<T | "no answer"> {
  const next = seeded(seed);
  let settled: T | "no answer" = "no answer";
  void settling.then((value) => {
    settled = value;
  });
  for (let turns = 0; turns < 5_000 && settled === "no answer"; turns++) {
    const { hold, free } = unevenTurn(next);
    thread.hold(hold);
    await thread.freely(free);
  }
  return settled;
}

describe("a resource reading while the main thread is held most of the time", () => {
  it("is taken as fresh when the read needed less than its limit of the thread's own time", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const resources = receiver(async () => {
        for (let step = 0; step < 200; step++) await after(5);
        return reading(1);
      });
      const began = thread.now();
      expect(await heldUntil(resources.refresh(null), seed), `holds ${seed}`).toMatchObject({
        status: "fresh",
      });
      expect(thread.now() - began).toBeGreaterThan(10_000);
      resources.dispose();
    }
  });

  it("times out a read that never answers after 5 s of the thread's own time", async () => {
    const resources = receiver(() => new Promise(() => {}));
    const refreshed = resources.refresh(null);
    let answered: unknown;
    void refreshed.then((value) => {
      answered = value;
    });
    await thread.freely(4_900);
    expect(answered).toBeUndefined();
    await thread.freely(200);
    expect(answered).toEqual({ status: "unknown", reason: "timeout" });
    resources.dispose();
  });

  it("is too old 10 s after it was asked for, once the thread is free", async () => {
    const resources = receiver(async () => reading(1));
    const refreshed = resources.refresh(null);
    await thread.freely(10);
    expect(await refreshed).toMatchObject({ status: "fresh" });
    await thread.freely(9_900);
    expect(resources.read(null)).toMatchObject({ status: "fresh" });
    await thread.freely(200);
    expect(resources.read(null)).toEqual({ status: "unknown", reason: "stale" });
    resources.dispose();
  });
});
