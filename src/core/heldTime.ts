/**
 * Time the main thread was held, kept out of the limits and ages of work that
 * only the thread's free time moves on.
 *
 * On a busy home a read that needs a second of the thread can take a quarter
 * of a minute to arrive, so a limit on the wall clock measures the home, not
 * the read. While anything watches, a short timer beats on the thread, and the
 * part of each beat that came late is held time. Nothing beats otherwise, so
 * a hold nobody watched counts as ordinary time, which only refuses sooner.
 */

/** Short beside a limit, and rare enough to cost the thread nothing it notices. */
const BEAT_MS = 5;
/** Node rounds a timer to whole milliseconds, so a beat this late was not held. */
const TIMER_SLACK_MS = 2;
/**
 * A longer gap is a stop, not a hold: a computer that slept or a process that
 * was stopped looks like one long hold, and what was read before it is old.
 */
export const LONGEST_HOLD_MS = 10_000;

let watchers = 0;
let held = 0;
let stopped = 0;
let beatAt = 0;
let timer: NodeJS.Timeout | undefined;

/** How late the beat under way already is, for a callback that runs before it. */
function late(): { held: number; stopped: number } {
  const over = watchers === 0 ? 0 : performance.now() - beatAt - BEAT_MS;
  if (over <= TIMER_SLACK_MS) return { held: 0, stopped: 0 };
  return over <= LONGEST_HOLD_MS ? { held: over, stopped: 0 } : { held: 0, stopped: over };
}

function count(): void {
  const over = late();
  held += over.held;
  stopped += over.stopped;
  beatAt = performance.now();
}

function beat(): void {
  count();
  timer = setTimeout(beat, BEAT_MS);
  timer.unref();
}

/** Counts held time until the answer is called, once; watchers share one beat. */
export function watchHeldTime(): () => void {
  clearTimeout(timer);
  if (watchers === 0) beatAt = performance.now();
  watchers += 1;
  beat();
  let watching = true;
  return () => {
    if (!watching) return;
    watching = false;
    count();
    watchers -= 1;
    if (watchers === 0) clearTimeout(timer);
  };
}

/** All the held time watched so far; the difference of two readings is what passed between them. */
export function heldMs(): number {
  return held + late().held;
}

/** All the time watched so far that this process did not run at all (`LONGEST_HOLD_MS`). */
export function stoppedMs(): number {
  return stopped + late().stopped;
}

/**
 * Runs `atLimit` once `limitMs` passed without the time the thread was held,
 * unless the answer is called first. Each wait is an `AbortSignal.timeout`, so
 * a unit test counts it on its load clock (`requestDeadlinesOnLoadClock`). Node
 * keeps such a signal only while something listens, and its timer never holds
 * the process open.
 */
export function limitOnFreeTime(limitMs: number, atLimit: () => void): () => void {
  const unwatch = watchHeldTime();
  let release = () => {};
  const wait = (ms: number) => {
    const before = heldMs();
    const began = performance.now();
    const signal = AbortSignal.timeout(ms);
    const passed = () => {
      // What it fired late is held time it already waited out.
      const over = Math.max(0, performance.now() - began - ms);
      const more = Math.floor(heldMs() - before - over);
      if (more >= 1) return wait(more);
      unwatch();
      atLimit();
    };
    signal.addEventListener("abort", passed, { once: true });
    release = () => signal.removeEventListener("abort", passed);
  };
  wait(limitMs);
  return () => {
    release();
    unwatch();
  };
}
