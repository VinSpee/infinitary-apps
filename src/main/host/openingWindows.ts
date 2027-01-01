import type { BrowserWindow } from "electron";

/**
 * The windows one browser's pages are opening in the built-in engine, until
 * each has its page guard or is gone (docs/task-browser.md, "A second page").
 * Every page of the browser shares them: any of them may reach a new window
 * by its name, and a page that opened one waits for all of them
 * (`ProtocolPage.windowsReady`), as the window's own first document waits
 * for its guard (`./firstDocument.ts`).
 */
export class OpeningWindows {
  private readonly waits = new Map<
    BrowserWindow,
    { guarded: Promise<boolean>; end: (guarded: boolean) => void }
  >();

  opened(win: BrowserWindow): void {
    let end = (_guarded: boolean): void => undefined;
    const guarded = new Promise<boolean>((resolve) => {
      end = resolve;
    });
    this.waits.set(win, { guarded, end });
    win.once("closed", () => this.end(win, false));
    // A page whose process ended answers nothing more, so its window goes with it.
    win.webContents.once("render-process-gone", () => {
      if (this.waits.has(win) && !win.isDestroyed()) win.destroy();
    });
  }

  guarded(win: BrowserWindow): void {
    this.end(win, true);
  }

  /** Whether a window being opened gets its guard before it is gone; a browser's first page is never being opened. */
  guardOf(win: BrowserWindow): Promise<boolean> | undefined {
    return this.waits.get(win)?.guarded;
  }

  /** Settles once every window being opened now is guarded or gone. */
  allReady(): Promise<unknown> {
    return Promise.all([...this.waits.values()].map((wait) => wait.guarded));
  }

  private end(win: BrowserWindow, guarded: boolean): void {
    this.waits.get(win)?.end(guarded);
    this.waits.delete(win);
  }
}
