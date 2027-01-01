import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LEAVING_LIMIT_MS, LeavingWindows } from "./leavingWindows";

/**
 * Outside issue #2904's approved plan: "Closing the window or tab, or
 * quitting, sends the waiting choice at once." A quit stops the first mate
 * before its windows close, so it waits for each window that still holds
 * something, and never for one that no longer answers.
 */

/** A window's page as the quit sees it: told once, and possibly gone. */
class Contents extends EventEmitter {
  readonly told: string[] = [];
  constructor(readonly id: number) {
    super();
  }
  send(channel: string): void {
    this.told.push(channel);
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function asked(...contents: Contents[]) {
  const windows = new LeavingWindows();
  const over = vi.fn();
  void windows.ask(contents as unknown as WebContents[]).then(over);
  return { windows, over };
}

it("waits for every window it asked, and for each only once", async () => {
  const [first, second] = [new Contents(1), new Contents(2)];
  const { windows, over } = asked(first, second);
  expect([first.told, second.told]).toEqual([["inf:window:leaving"], ["inf:window:leaving"]]);
  windows.left(1);
  windows.left(1);
  // A window nobody asked says nothing of the ones that were.
  windows.left(3);
  await vi.advanceTimersByTimeAsync(0);
  expect(over).not.toHaveBeenCalled();
  windows.left(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(over).toHaveBeenCalledOnce();
});

it("goes on once a window has gone, and past one that never answers", async () => {
  const [gone, silent] = [new Contents(1), new Contents(2)];
  const { over } = asked(gone, silent);
  gone.emit("destroyed");
  await vi.advanceTimersByTimeAsync(LEAVING_LIMIT_MS - 1);
  expect(over).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(over).toHaveBeenCalledOnce();
});

it("holds nothing up when no window holds anything", async () => {
  const { over } = asked();
  await vi.advanceTimersByTimeAsync(0);
  expect(over).toHaveBeenCalledOnce();
});
