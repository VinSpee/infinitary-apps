import { afterEach, expect, it } from "vitest";
import { heldThread } from "../../../tests/helpers/heldThread";
import { readProcTable } from "./linuxProcesses";

// Outside issue #2707: the pass over /proc ends in milliseconds on its own thread, but its limit
// ran out on the main one before the answer was delivered there, which also ended the reader.

let thread: ReturnType<typeof heldThread> | undefined;
afterEach(() => thread?.restore());

it.runIf(process.platform === "linux")(
  "reads the process table though the main thread is held past the limit before its answer is delivered",
  async () => {
    // The first pass starts the reader's thread, on the real clock.
    expect((await readProcTable(60_000))?.entries.length).toBeGreaterThan(0);
    thread = heldThread();
    const pass = readProcTable(5_000);
    // The limit's timer comes due before the answer's turn, as in a real loop.
    for (const [hold, free] of [
      [7_000, 1],
      [300, 1],
      [9_000, 1],
    ] as const) {
      thread.hold(hold);
      thread.free(free);
    }
    expect((await pass)?.entries.length).toBeGreaterThan(0);
  },
);
