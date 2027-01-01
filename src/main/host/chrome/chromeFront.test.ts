import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFrontWatch } from "./chromeFront";

const EDITOR = 501;
const FIRST = 4093;
const SECOND = 4094;
const NOTES = 502;

/** A stand-in for macOS: which app is in front, told to whoever listens. */
function mac(start: number) {
  const heard = new Set<() => void>();
  const state = { front: start, heard };
  const bring = (pid: number) => {
    if (state.front === pid) return;
    state.front = pid;
    for (const each of [...heard]) each();
  };
  const watch = createFrontWatch({
    pid: () => state.front,
    bring,
    onChange: (each) => {
      heard.add(each);
      return () => heard.delete(each);
    },
  });
  return { state, bring, watch };
}

it("gives the front back to another task browser's window the captain is in", () => {
  const { state, bring, watch } = mac(EDITOR);
  watch(FIRST, () => false);
  watch(SECOND, () => true);
  bring(FIRST);
  bring(SECOND);
  expect(state.front).toBe(FIRST);
});

it("goes on watching one browser once another has ended, and hears nothing after the last", () => {
  const { state, bring, watch } = mac(EDITOR);
  const first = watch(FIRST, () => true);
  const second = watch(SECOND, () => true);
  first.stop();
  bring(SECOND);
  expect(state.front).toBe(EDITOR);
  second.stop();
  expect(state.heard.size).toBe(0);
});

// Intent: the app the person types in stays theirs, also in full screen, where
// it has a Space of its own (docs/task-browser.md, "The person's own browser on
// a Mac").
describe("over an app in full screen", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** How soon after a slide's end macOS still takes the editor for one that is on screen (seen in a virtual Mac). */
  const STILL_THERE_MS = 25;
  /** When the slide ends after Chrome took the front: 361 to 452 ms were seen. */
  const SLIDES = [260, 361, 452, 800];
  /** How late an ask for the front is met: in the app's own process, or by another that asks. */
  const MET = [0, 15, 30, 100];

  /**
   * The two odd moments of macOS: the front reads as before when it tells of a
   * change, or an ask passes with no effect. Either can leave Chrome in front
   * with nothing more to hear of, as one opening in a virtual Mac did.
   */
  type Odd = { what: "reads as before" | "passes over"; nth: number };
  const READS_LATE_MS = 10;

  /** The editor's Space and the desktop's, which a page's window opens in. */
  function spaces(metAfter: number, odd?: Odd) {
    const heard = new Set<() => void>();
    const state = {
      front: EDITOR,
      shown: "editor's",
      slidAt: Number.NEGATIVE_INFINITY,
      asks: 0,
      met: 0,
    };
    let changes = 0;
    let reads: number | undefined;
    const front = (pid: number) => {
      if (state.front === pid) return;
      changes += 1;
      if (odd?.what === "reads as before" && odd.nth === changes) {
        reads = state.front;
        setTimeout(() => (reads = undefined), READS_LATE_MS);
      }
      state.front = pid;
      if (pid === EDITOR && Date.now() - state.slidAt > STILL_THERE_MS) state.shown = "editor's";
      for (const each of [...heard]) each();
    };
    const watch = createFrontWatch({
      pid: () => reads ?? state.front,
      bring: (pid) => {
        state.asks += 1;
        const passes = odd?.what === "passes over" && odd.nth === state.asks;
        setTimeout(() => {
          state.met += 1;
          if (!passes) front(pid);
        }, metAfter);
      },
      onChange: (each) => {
        heard.add(each);
        return () => heard.delete(each);
      },
    });
    const slideEnds = (pid: number) => {
      state.shown = "desktop";
      state.slidAt = Date.now();
      front(pid);
    };
    return { state, front, watch, slideEnds };
  }

  /**
   * Open each page `at` its time, with a slide that ends that long after, or
   * none. Answers whether the watch could know of each slide's end: macOS tells
   * of no change with Chrome in front already, and an ask already on its way
   * back to the editor is past holding.
   */
  function open(
    { front, watch, slideEnds, state }: ReturnType<typeof spaces>,
    pages: { pid: number; at: number; slide: number | undefined }[],
    { again, toldAfter }: { again: number | undefined; toldAfter: number },
  ) {
    let known = true;
    const opening = new Set<number>();
    const watching = new Map(
      pages.map(({ pid }) => [pid, watch(pid, () => opening.has(pid))] as const),
    );
    for (const { pid, at, slide } of pages) {
      setTimeout(() => front(pid), at);
      setTimeout(() => {
        opening.add(pid);
        watching.get(pid)?.look();
      }, at + toldAfter);
      if (again !== undefined) setTimeout(() => front(pid), at + again);
      if (slide === undefined) continue;
      setTimeout(() => {
        if (state.front === pid || state.asks > state.met) known = false;
        slideEnds(pid);
      }, at + slide);
    }
    vi.advanceTimersByTime(3_000);
    for (const each of watching.values()) each.stop();
    return known;
  }

  it("brings the person back to it, whether one page slides or both and however close they open", () => {
    const left: unknown[] = [];
    let tried = 0;
    for (const metAfter of MET)
      for (const again of [undefined, 6, 78])
        for (const toldAfter of [0, 120, 240])
          for (const first of [undefined, ...SLIDES])
            for (const second of [undefined, ...SLIDES])
              for (const apart of [100, 250, 300, 500, 700, 1_000, 1_500])
                for (const pid of [FIRST, SECOND]) {
                  const screen = spaces(metAfter);
                  const pages = [
                    { pid: FIRST, at: 0, slide: first },
                    { pid, at: apart, slide: second },
                  ];
                  if (!open(screen, pages, { again, toldAfter })) continue;
                  tried += 1;
                  const { front, shown } = screen.state;
                  if (front !== EDITOR || shown !== "editor's")
                    left.push({ metAfter, again, toldAfter, pages, front, shown });
                }
    expect(left.slice(0, 3)).toEqual([]);
    expect(tried).toBeGreaterThan(10_000);
  });

  it("brings the person back though macOS lets an ask pass or reads as before when it tells of a change", () => {
    const left: unknown[] = [];
    let tried = 0;
    for (const what of ["reads as before", "passes over"] as const)
      for (const nth of [1, 2, 3, 4, 5])
        for (const metAfter of MET)
          for (const again of [undefined, 6, 78])
            for (const slide of [undefined, 361, 452, 800])
              for (const second of [undefined, 1_500]) {
                const screen = spaces(metAfter, { what, nth });
                const pages = [0, ...(second ? [second] : [])].map((at) => ({
                  pid: FIRST,
                  at,
                  slide,
                }));
                if (!open(screen, pages, { again, toldAfter: 0 })) continue;
                tried += 1;
                const { front, shown } = screen.state;
                if (front !== EDITOR || shown !== "editor's")
                  left.push({ what, nth, metAfter, again, pages, front, shown });
              }
    expect(left.slice(0, 3)).toEqual([]);
    expect(tried).toBeGreaterThan(900);
  });

  it("gives the front back at once where nothing slides, and leaves another app there alone", () => {
    const { state, front, watch, slideEnds } = spaces(0);
    watch(FIRST, () => true);
    for (const later of [0, 6, 78, 5_000]) {
      vi.advanceTimersByTime(later);
      front(FIRST);
      vi.advanceTimersByTime(0);
      expect(state.front).toBe(EDITOR);
    }
    vi.advanceTimersByTime(400);
    slideEnds(FIRST);
    const asked = state.asks;
    front(NOTES);
    vi.advanceTimersByTime(1_000);
    expect(state).toMatchObject({ front: NOTES, asks: asked });
  });
});
