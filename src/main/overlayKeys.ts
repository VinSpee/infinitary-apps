import type { MacFront } from "./host/chrome/chromeFront";
import { browserNames } from "./host/chrome/findChrome";

/**
 * Whether the card overlay goes or takes the keys again when it loses them on
 * a Mac (docs/card-overlay.md, "Going back"). A task browser's page that opens
 * another brings its Chrome to the front for an instant, and the program that
 * runs that browser brings the person's app back (./host/chrome/chromeFront.ts),
 * never the overlay, which only has the keys over it. That program can be
 * another one than this, so the overlay reads what happened from macOS alone.
 */

/** What macOS tells of the app in front. */
export type FrontReading = Pick<MacFront, "pid" | "onChange"> & {
  /** The name of a running app's program. */
  program: (pid: number) => string | undefined;
};

export type OverlayKeys = {
  /** The panel lost the keys. */
  lost: () => void;
  stop: () => void;
};

/** How long after macOS told of an app in front the person's app may still get the front back. */
export const GIVEN_BACK_MS = 500;
/** How long after the panel lost the keys macOS may still tell of the app that took them. */
export const TOLD_LATE_MS = 150;
/** How often the front is read meanwhile: it can read as before when macOS tells that it changed. */
export const LOOK_MS = 50;

/** Every program a task's pages may run in, as the person's own copy of it does. */
const BROWSERS: (string | undefined)[] = Object.values(browserNames);

/** Watch from the key's press, over the app then in front, until the panel goes. */
export function keepOverlayKeys(
  mac: FrontReading,
  panel: { takeKeys: () => void; leave: () => void },
): OverlayKeys {
  /** The app the person has in front, under the overlay. */
  let theirs = mac.pid();
  /** Whether the panel lost the keys and may have them back. */
  let waits = false;
  /** Whether macOS told of an app in front since the front was last settled. */
  let told = false;
  /** The wait until the front settles, and the looks at it until then. */
  let settles: ReturnType<typeof setTimeout> | undefined;
  let looks: ReturnType<typeof setInterval> | undefined;
  const rest = (): void => {
    clearTimeout(settles);
    clearInterval(looks);
    looks = undefined;
  };

  /** The front stays where it is. */
  const settle = (goes: boolean): void => {
    rest();
    told = false;
    waits = false;
    theirs = mac.pid();
    if (goes) panel.leave();
  };

  const look = (): void => {
    const pid = mac.pid();
    if (pid === undefined) return;
    if (pid !== theirs && !BROWSERS.includes(mac.program(pid))) {
      // A click on the card can make this app the active one, and the panel keeps the keys then.
      settle(waits || pid !== process.pid);
    } else if (waits && told && pid === theirs) {
      waits = false;
      panel.takeKeys();
    }
  };
  const settleIn = (ms: number): void => {
    clearTimeout(settles);
    settles = setTimeout(() => {
      look();
      // A browser still in front is where the person went.
      settle(waits || mac.pid() !== theirs);
    }, ms);
    looks ??= setInterval(look, LOOK_MS);
  };

  const stopHearing = mac.onChange(() => {
    // Told late, a browser that came and went reads as the person's app all along.
    told = true;
    settleIn(GIVEN_BACK_MS);
    look();
  });

  return {
    lost: () => {
      waits = true;
      if (!told) settleIn(mac.pid() === theirs ? TOLD_LATE_MS : GIVEN_BACK_MS);
      look();
    },
    stop: () => {
      rest();
      stopHearing();
    },
  };
}
