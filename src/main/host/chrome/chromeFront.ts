/**
 * The app the person has in front on a Mac, kept there while a task browser's
 * page opens (docs/task-browser.md, "The person's own browser on a Mac").
 * Chrome brings itself to the front for a page that opens, above all in a
 * window of its own, and neither Chrome nor macOS has a way to refuse that, so
 * the front goes back as macOS tells of it.
 */

/** What macOS tells of the app in front, and the one ask the app makes of it. */
export type MacFront = {
  /** The process of the app in front, if there is one. */
  pid: () => number | undefined;
  /** Bring a running app to the front, as clicking one of its windows does. */
  bring: (pid: number) => void;
  /** Hear of each app that comes to the front, until the answer is called. */
  onChange: (heard: () => void) => () => void;
};

/**
 * How long before the host hears of a page Chrome may be seen in front for it.
 * Chrome tells of the page first, but a busy app reads the two in either order.
 */
const JUST_BEFORE_MS = 250;

/**
 * Over an app in full screen, macOS slides to the Space Chrome's window opens
 * in, and as it gets there, some 0.4 s after Chrome took the front, gives it
 * to Chrome again. An app given the front within about 25 ms of that stays
 * off screen, active on a Space macOS no longer goes back to. So a Chrome in
 * front again this long after any time it took the front, for this page or for
 * another that opened close to it, keeps it for `SLIDE_ENDS_MS`.
 */
const SLIDES_MS = { from: 250, to: 1_000 };
const SLIDE_ENDS_MS = 40;

/**
 * How often the front is read while a page opens, besides each time macOS
 * tells of a change: it can read as before then, and an ask can pass with no
 * effect, with nothing more to hear of either. Most asks are met sooner than
 * this, so few are made twice.
 */
const LOOK_MS = 100;

export type FrontWatch = {
  /** Look now, as a page starts to open: Chrome may be in front for it already. */
  look: () => void;
  stop: () => void;
};

/** Watch one task browser's Chrome, by its process; `takes` says whether it is taking the front by itself. */
export type WatchFront = (pid: number, takes: () => boolean) => FrontWatch;

/**
 * One for every task browser of the app, so a Chrome that takes the front from
 * another's window the captain is in gives it back to that one.
 */
export function createFrontWatch(mac: MacFront): WatchFront {
  const watched = new Map<number, () => boolean>();
  /** The app the person has in front: the last one there that did not take it by itself. */
  let theirs: number | undefined;
  /** The one before it, passing over a browser that only just came, and when it changed, in ms since the epoch. */
  let before: number | undefined;
  let changedAt = 0;
  /** Each time a Chrome came to the front in the last second, in ms since the epoch. */
  let taken: number[] = [];
  /** The next look while a page opens, or as macOS's slide ends. */
  let next: ReturnType<typeof setTimeout> | undefined;
  let stopHearing: (() => void) | undefined;

  const look = (slid = false): void => {
    clearTimeout(next);
    if ([...watched.values()].some((takes) => takes())) next = setTimeout(look, LOOK_MS);
    const pid = mac.pid();
    if (pid === undefined) return;
    const now = Date.now();
    const takes = watched.get(pid);
    /** Theirs only since a moment, maybe for a page the host had not heard of yet. */
    const justCame =
      theirs !== undefined && now - changedAt < JUST_BEFORE_MS ? watched.get(theirs) : undefined;
    const slides =
      !slid && taken.some((at) => now - at > SLIDES_MS.from && now - at < SLIDES_MS.to);
    if (takes) taken = [...taken.filter((at) => now - at < SLIDES_MS.to), now];
    if (!takes?.()) {
      if (pid === theirs) return;
      if (!justCame) before = theirs;
      theirs = pid;
      changedAt = now;
      return;
    }
    if (justCame?.()) theirs = before;
    if (theirs === undefined || theirs === pid) return;
    if (slides) {
      clearTimeout(next);
      next = setTimeout(() => look(true), SLIDE_ENDS_MS);
      return;
    }
    mac.bring(theirs);
  };

  return (pid, takes) => {
    watched.set(pid, takes);
    stopHearing ??= mac.onChange(() => look());
    look();
    return {
      look: () => look(),
      stop: () => {
        watched.delete(pid);
        if (watched.size > 0) return;
        clearTimeout(next);
        stopHearing?.();
        stopHearing = undefined;
        theirs = undefined;
        before = undefined;
      },
    };
  };
}
