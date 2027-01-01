import { vi } from "vitest";

type Due = { at: number; run: () => void };

/**
 * A main thread a test holds by hand: `performance.now`, `setTimeout` and
 * `AbortSignal.timeout` on one clock, whose timers run only while the thread is
 * free. After a hold every timer that came due runs late and in order, as Node
 * runs them, which fake timers never show: they run each at its own moment.
 * Promises and real threads still run between two timers.
 */
export function heldThread() {
  let at = 1_000;
  let made = 0;
  const waiting = new Map<number, Due>();
  const setTimer = (run: () => void, ms = 0) => {
    const id = ++made;
    waiting.set(id, { at: at + Math.max(1, Math.floor(ms)), run });
    const timer = { id, unref: () => timer, ref: () => timer, hasRef: () => false };
    return timer;
  };
  vi.stubGlobal("setTimeout", setTimer);
  vi.stubGlobal("clearTimeout", (timer?: { id: number }) => {
    if (timer) waiting.delete(timer.id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => at);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const ending = new AbortController();
    setTimer(() => ending.abort(), ms);
    return ending.signal;
  });
  /** Runs the next timer due by `end`; false when none is. */
  const runNext = (end: number): boolean => {
    const next = [...waiting].sort(([a, one], [b, other]) => one.at - other.at || a - b)[0];
    if (!next || next[1].at > end) return false;
    waiting.delete(next[0]);
    at = Math.max(at, next[1].at);
    next[1].run();
    return true;
  };
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    now: () => at,
    /** The thread runs one long piece of work: time passes and nothing else runs. */
    hold: (ms: number) => {
      at += ms;
    },
    /** The thread is free for `ms`, running what is due. */
    free: (ms: number) => {
      const end = at + ms;
      while (runNext(end));
      at = Math.max(at, end);
    },
    /** `free`, with every promise settled before the first timer and after each. */
    freely: async (ms: number) => {
      const end = at + ms;
      await settled();
      while (runNext(end)) await settled();
      at = Math.max(at, end);
    },
    restore: () => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}

/** A seeded generator (mulberry32), so every run holds the thread for the same stretches. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The next uneven turn of a busy home's thread: a hold of a few milliseconds up
 * to several seconds, mostly short, then a free gap far shorter than it. Evenly
 * spaced holds hide the fault these tests are for, since a gap then follows
 * every hold and whatever was waiting lands in it.
 */
export function unevenTurn(next: () => number): { hold: number; free: number } {
  return { hold: Math.round(8 * 600 ** next()), free: Math.round(1 + 40 * next() ** 3) };
}
