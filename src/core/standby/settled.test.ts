import { afterEach, expect, it, vi } from "vitest";
import { SettledBeforeAct } from "./settled";

/** A wait that ends only when the test ends it, well or refused. */
function heldWait() {
  let end: (refusal?: Error) => void = () => {};
  const calls: number[] = [];
  const wait = () => {
    calls.push(calls.length);
    return new Promise<void>((done, refuse) => {
      end = (refusal) => (refusal ? refuse(refusal) : done());
    });
  };
  return { wait, calls, end: (refusal?: Error) => end(refusal) };
}

function settledFlag(settled: SettledBeforeAct) {
  const state = { done: false };
  const waiting = settled.settled().then(() => {
    state.done = true;
  });
  return { state, waiting };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("holds an act until the home's own disk holds the record", async () => {
  const settled = new SettledBeforeAct();
  const disk = heldWait();
  settled.keptOnDisk(disk.wait);
  const { state, waiting } = settledFlag(settled);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(disk.calls).toHaveLength(1);
  expect(state.done).toBe(false);
  disk.end();
  await waiting;
  expect(state.done).toBe(true);
});

it("holds an act until both the disk and the copies hold the record", async () => {
  const settled = new SettledBeforeAct();
  const disk = heldWait();
  const copies = heldWait();
  settled.keptOnDisk(disk.wait);
  settled.follow(copies.wait);
  const { state, waiting } = settledFlag(settled);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect([disk.calls.length, copies.calls.length]).toEqual([1, 1]);
  copies.end();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(state.done).toBe(false);
  disk.end();
  await waiting;
  expect(state.done).toBe(true);
});

it("asks the disk only once two homes with one number are settled", async () => {
  const settled = new SettledBeforeAct();
  const disk = heldWait();
  settled.keptOnDisk(disk.wait);
  settled.hold(true);
  const { waiting } = settledFlag(settled);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(disk.calls).toHaveLength(0);
  settled.hold(false);
  await vi.waitFor(() => expect(disk.calls).toHaveLength(1));
  disk.end();
  await waiting;
});

// The captain's choice (INF-19823): "Go on and log it: work continues, a power cut could forget one".
it("lets the act go on and logs it when the disk refuses the record", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const settled = new SettledBeforeAct();
  const disk = heldWait();
  settled.keptOnDisk(disk.wait);
  const { state, waiting } = settledFlag(settled);
  await new Promise((resolve) => setTimeout(resolve, 5));
  disk.end(new Error("EIO: i/o error, fsync"));
  await waiting;
  expect(state.done).toBe(true);
  expect(warned).toHaveBeenCalledWith(expect.stringContaining("EIO: i/o error, fsync"));
});
