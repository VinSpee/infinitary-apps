import { EventEmitter } from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  appWindows,
  confirmationWindow,
  markMainWindow,
  markOverlayWindow,
  openMainWindows,
  pushWindows,
  refusePressStartingOver,
  startWindowsOver,
  windowsHolding,
} from "./windows";

const all = vi.hoisted(() => ({ windows: [] as unknown[] }));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => all.windows, getFocusedWindow: () => null },
}));
vi.mock("./host/taskBrowser", () => ({ isTaskBrowserWindow: () => false }));
vi.mock("./mediaProbe", () => ({ isMediaProbeWindow: () => false }));
vi.mock("./panelPreviewWindow", () => ({ isPanelPreviewWindow: () => false }));

/** A stand-in for Electron's window, as far as which windows the app counts reads it. */
const window = (destroyed = false) =>
  ({ isDestroyed: () => destroyed }) as unknown as BrowserWindow;

describe("the windows a person uses", () => {
  // The review of INF-5409: a second launch is answered, and a window brought forward or opened
  // again, only for a main window. A panel's hidden capture is a window of the app too, but no
  // person can use it, so with only a capture left the app has no window to show.
  it("counts only main windows, never a panel's capture left after the last one closed", () => {
    const main = window();
    const capture = window();
    markMainWindow(main);
    all.windows = [capture, main];
    expect(openMainWindows()).toEqual([main]);
    // The last main window closed while a panel was being captured.
    all.windows = [capture];
    expect(appWindows()).toEqual([capture]);
    expect(openMainWindows()).toEqual([]);
    // One closing, not yet gone from Electron's list, is not open either.
    const closing = window(true);
    markMainWindow(closing);
    all.windows = [capture, closing];
    expect(openMainWindows()).toEqual([]);
  });
});

describe("the window a Windows confirmation belongs to", () => {
  // Outside issues #791 and #2263: the prompt must be on screen. Windows hides a dialog with the
  // minimized window it belongs to, so a minimized one is passed over.
  it("is one on screen, never a minimized one", () => {
    const shown = (handle: number, minimized: boolean) =>
      ({
        isDestroyed: () => false,
        isVisible: () => true,
        isMinimized: () => minimized,
        getNativeWindowHandle: () => Buffer.from([handle, 0, 0, 0, 0, 0, 0, 0]),
      }) as unknown as BrowserWindow;
    all.windows = [shown(17, true), shown(42, false)];
    expect(confirmationWindow()?.[0]).toBe(42);
    all.windows = [shown(17, true)];
    expect(confirmationWindow()).toBeUndefined();
  });
});

/** A stand-in for a window and its page, as far as starting over reads them. */
const pageWindow = (id = 0) => {
  const webContents = Object.assign(new EventEmitter(), {
    id,
    reload: vi.fn(),
    isDestroyed: () => false,
  });
  return { isDestroyed: () => false, webContents } as unknown as BrowserWindow & {
    webContents: EventEmitter & WebContents & { reload: ReturnType<typeof vi.fn> };
  };
};

// Outside issue #2904's approved plan: closing the window or quitting sends the waiting choice at once.
describe("the windows asked for what they hold", () => {
  it("are each one that holds words and the card overlay, which never says", () => {
    const [holding, empty, overlay] = [pageWindow(1), pageWindow(2), pageWindow(3)];
    all.windows = [holding, empty, overlay];
    markOverlayWindow(overlay);
    expect(windowsHolding((id) => id === 1)).toEqual([holding.webContents, overlay.webContents]);
  });

  it("leave out one starting over, whose late press is refused until its new page commits", () => {
    const leaving = pageWindow(1);
    const press = () => refusePressStartingOver(leaving.webContents, "inf:cards:act");
    all.windows = [leaving];
    expect(press).not.toThrow();
    startWindowsOver();
    expect(windowsHolding(() => true)).toEqual([]);
    expect(press).toThrow("This window now shows another first mate");
    // What it only reads still answers.
    expect(() => refusePressStartingOver(leaving.webContents, "inf:cards:list")).not.toThrow();
    leaving.webContents.emit("did-navigate");
    expect(press).not.toThrow();
  });
});

describe("a window starting over", () => {
  // INF-6938: a paired view's page was read just after it said "in reach" and was gone, since the
  // page a joining window leaves heard the joined first mate's pushes until its new page committed.
  it("is left out of pushes from its start-over until its new page commits", () => {
    const joining = pageWindow();
    const other = pageWindow();
    all.windows = [joining, other];
    expect(pushWindows()).toEqual([joining, other]);
    startWindowsOver();
    expect(joining.webContents.reload).toHaveBeenCalledTimes(1);
    expect(other.webContents.reload).toHaveBeenCalledTimes(1);
    expect(pushWindows()).toEqual([]);
    joining.webContents.emit("did-navigate");
    expect(pushWindows()).toEqual([joining]);
    // The new page's own loading ends later; it changes nothing and leaves no listener behind.
    joining.webContents.emit("did-stop-loading");
    expect(pushWindows()).toEqual([joining]);
    expect(joining.webContents.listenerCount("did-navigate")).toBe(0);
    expect(joining.webContents.listenerCount("did-stop-loading")).toBe(0);
  });

  it("is in pushes again when its start-over ends without the app's new page", () => {
    const stopped = pageWindow();
    all.windows = [stopped];
    startWindowsOver();
    stopped.webContents.emit("did-stop-loading");
    expect(pushWindows()).toEqual([stopped]);
  });

  it("starts over again while one is under way, and the one new page ends both", () => {
    const twice = pageWindow();
    all.windows = [twice];
    startWindowsOver();
    startWindowsOver();
    expect(twice.webContents.reload).toHaveBeenCalledTimes(2);
    expect(twice.webContents.listenerCount("did-navigate")).toBe(1);
    twice.webContents.emit("did-navigate");
    expect(pushWindows()).toEqual([twice]);
  });
});
