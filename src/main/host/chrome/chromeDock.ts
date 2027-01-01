import type { CdpPipe } from "./cdpPipe";
import type { WatchFront } from "./chromeFront";

/**
 * A task browser's Chrome windows and the Mac's Dock (docs/task-browser.md,
 * "The person's own browser on a Mac"): the host keeps each window there, and
 * one that comes out by itself is the person's Dock click, meant for their own
 * browser.
 */

/** How often a Mac's Chrome is checked for a task window out of the Dock. */
const DOCK_WATCH_MS = 300;
/**
 * How long after a page starts opening a window out of the Dock is that page
 * opening: Chrome shows the window a new page opens in until the host puts
 * it back.
 */
const OPENING_QUIET_MS = 1_500;
/**
 * How long after a page raises its leave question a window out of the Dock is
 * that question's: Chrome shows the window about 0.1 s after the question
 * opens, and only then hears that the page is let go.
 */
const LEAVE_QUESTION_MS = 1_500;
/** How long a window takes to reach the Dock at most: Stage Manager holds one that is still out. */
const LANDING_MS = 1_000;
/**
 * How long after the host brought a window out for the captain Chrome comes
 * to the front for it, even while a page is opening too.
 */
const SHOWING_MS = 1_500;
/** How long after the person's own browser was handed something a reopen hands it nothing more. */
const HANDED_MS = 3_000;

export type ChromeDockOptions = {
  send: CdpPipe["send"];
  /** Chrome's process. */
  pid: number | undefined;
  /** The browser's name, for the app's log. */
  name: string;
  log: (line: string) => void;
  /** `ChromeEngineOptions.ownBrowser`; without it nothing is watched. */
  ownBrowser: ((url: string | undefined) => void) | undefined;
  /** `ChromeEngineOptions.hideApp`. */
  hideApp: ((pid: number) => Promise<void>) | undefined;
  /** `ChromeEngineOptions.watchFront`. */
  watchFront: WatchFront | undefined;
};

export type ChromeDock = {
  /** Put a window in the Dock, where it stays until the host brings it out. */
  put: (windowId: number) => Promise<void>;
  /** Whether the host keeps the window in the Dock. */
  keeps: (windowId: number) => boolean;
  /** Bring a window out for the captain. */
  bringOut: (windowId: number) => Promise<void>;
  /** Whether the window is out of the Dock, or undefined once it is gone. */
  isOut: (windowId: number) => Promise<boolean | undefined>;
  /** A page raised its leave question, which Chrome brings its window out to draw. */
  leaveQuestionRaised: () => void;
  /** Run a page's opening, which brings its window out and Chrome to the front. */
  whileOpening: (open: () => Promise<void>) => Promise<void>;
  /** Hand the person's own browser a link, or with none a Dock click. */
  handOff: (url: string | undefined) => void;
  stop: () => void;
};

/** One time the host put a window in the Dock. */
type Docking = {
  /** When, in ms since the epoch. */
  at: number;
  /** Whether the window was seen there since. */
  landed: boolean;
  /** Whether Chrome was hidden to get it there. */
  hid: boolean;
};

export function createChromeDock(options: ChromeDockOptions): ChromeDock {
  const { send, pid, name, log, ownBrowser, hideApp, watchFront } = options;
  /**
   * The windows the host put in the Dock, by Chrome's window id. Each time
   * puts a new entry, so a reading asked for before never counts for it.
   */
  const docked = new Map<number, Docking>();
  /** The windows the host brought out for the captain. */
  const broughtOut = new Set<number>();
  /** Chrome being hidden, which hides a window brought out meanwhile too. */
  let hiding: Promise<void> = Promise.resolve();
  /** Pages attached and not yet settled in their window. */
  let settling = 0;
  /** Until when a window out of the Dock is a page opening, in ms since the epoch. */
  let quietUntil = 0;
  /** Until when a window out of the Dock is a leave question's, in ms since the epoch. */
  let questionUntil = 0;
  /** Until when Chrome comes to the front for a window the host brought out, in ms since the epoch. */
  let showingUntil = 0;
  /** When the person's own browser was last handed something, in ms since the epoch. */
  let handedAt = 0;

  /**
   * On a Mac, Chrome reads a zoomed window, one that fills the screen's free
   * area, as maximized even in the Dock, and so every window that opens at a
   * zoomed frame its profile saved (outside request #1988). Chrome refuses to
   * maximize a window in the Dock and takes the ask as no change for a zoomed
   * window on the screen, so the ask tells the two apart and moves neither.
   */
  const isOut = async (windowId: number): Promise<boolean | undefined> => {
    const bounds = await send<{ bounds: { windowState?: string } }>("Browser.getWindowBounds", {
      windowId,
    }).then(
      (answer) => answer.bounds,
      () => undefined,
    );
    if (!bounds) return undefined;
    if (bounds.windowState !== "maximized") return bounds.windowState !== "minimized";
    return send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } }).then(
      () => true,
      () => false,
    );
  };

  const askIn = async (windowId: number): Promise<void> => {
    try {
      await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
    } catch {
      // A window that closed, with its last page, stays nowhere.
      docked.delete(windowId);
    }
  };

  const put = async (windowId: number): Promise<void> => {
    broughtOut.delete(windowId);
    const docking: Docking = { at: Date.now(), landed: false, hid: false };
    docked.set(windowId, docking);
    await askIn(windowId);
    // Read at once: a click may bring it out before the first look.
    if (docked.has(windowId) && (await isOut(windowId)) === false) docking.landed = true;
  };

  /** A reopen soon after anything was handed is the same click's. */
  const handOff = (url: string | undefined): void => {
    const now = Date.now();
    if (!url && now - handedAt < HANDED_MS) return;
    handedAt = now;
    log(
      // i18n-exempt: a line in the app's log, which no window shows
      `[task-browser] ${name} received ${url ? "a link" : "a reopen"} meant for the person's own ${name}, handed to it`,
    );
    ownBrowser?.(url);
  };

  /**
   * Hide Chrome for the windows Stage Manager holds out of the Dock, once for
   * each time the host put one there. Never while the captain has one of its
   * windows, which would hide too.
   */
  const hide = async (held: Docking[]): Promise<void> => {
    if (!hideApp || pid === undefined) return;
    for (const windowId of [...broughtOut]) {
      if ((await isOut(windowId)) === undefined) broughtOut.delete(windowId);
    }
    if (broughtOut.size > 0 || held.every((docking) => docking.hid)) return;
    for (const docking of held) docking.hid = true;
    hiding = hideApp(pid).catch((error) => {
      // i18n-exempt: a line in the app's log, which no window shows
      log(`[task-browser] could not hide ${name}: ${String(error)}`);
    });
  };

  const opening = (): boolean => settling > 0 || Date.now() < quietUntil;

  /**
   * Chrome takes the front by itself while a page opens or its leave question
   * brings a window out, and at no other time: with its windows in the Dock,
   * nothing else a page does brings it there.
   */
  const takesFront = (): boolean =>
    (opening() || Date.now() < questionUntil) && Date.now() >= showingUntil;
  const front = pid === undefined ? undefined : watchFront?.(pid, takesFront);

  /**
   * On a Mac, a task window out of the Dock that the host did not bring out
   * and no page opening or leave question explains: the person's Dock click
   * reached this browser's Chrome, which shows its last window. It goes back,
   * and the person's own browser opens instead. One a leave question brought
   * out goes back and opens nothing (outside issue #1925).
   *
   * Only a window seen in the Dock since the host last put it there can have
   * come out by a click: with Stage Manager on, macOS takes the ask and leaves
   * the window in its side strip, where it reads out at every look (outside
   * request #1554). There Chrome hides, and the next look's ask lands.
   */
  const look = async (): Promise<void> => {
    let clicked = false;
    const held: Docking[] = [];
    for (const [windowId, docking] of [...docked]) {
      const out = await isOut(windowId);
      if (out === undefined) {
        docked.delete(windowId);
        continue;
      }
      if (!out) {
        docking.landed = true;
        continue;
      }
      // Chrome tells of the question before it shows the window for it, so no look sees that window out untold.
      const forQuestion = Date.now() < questionUntil;
      // The page opening brought it out, or a click the look after it counts.
      if (opening() && !forQuestion) return;
      if (docking.landed) {
        if (!forQuestion) clicked = true;
        await put(windowId);
      } else {
        await askIn(windowId);
        if (!docking.hid && Date.now() - docking.at > LANDING_MS) held.push(docking);
      }
    }
    if (clicked) handOff(undefined);
    if (held.length > 0) await hide(held);
  };

  const watch = ownBrowser ? setInterval(() => void look(), DOCK_WATCH_MS) : undefined;
  watch?.unref();

  return {
    put,
    keeps: (windowId) => docked.has(windowId),
    bringOut: async (windowId) => {
      docked.delete(windowId);
      broughtOut.add(windowId);
      showingUntil = Number.POSITIVE_INFINITY;
      try {
        await hiding;
        await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      } finally {
        showingUntil = Date.now() + SHOWING_MS;
      }
    },
    isOut,
    leaveQuestionRaised: () => {
      questionUntil = Date.now() + LEAVE_QUESTION_MS;
    },
    whileOpening: async (open) => {
      settling += 1;
      front?.look();
      try {
        await open();
      } finally {
        settling -= 1;
        quietUntil = Date.now() + OPENING_QUIET_MS;
      }
    },
    handOff,
    stop: () => {
      clearInterval(watch);
      front?.stop();
    },
  };
}
