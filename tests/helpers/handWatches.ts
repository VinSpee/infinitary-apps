import { statSync } from "node:fs";
import { expect, onTestFinished, vi } from "vitest";
import * as folderWatch from "../../src/core/folderWatch";

/**
 * Folder watches the test speaks for until it ends. A Mac tells a new watch
 * nothing of its first moment, and a busy one holds its word back for seconds
 * or drops it, so a test that writes a file once and waits for a real watch
 * times the Mac. What a real watch tells is `folderWatch.test.ts`'s.
 */
export function handWatches() {
  const watched = new Map<string, folderWatch.FolderChanged>();
  const spy = vi.spyOn(folderWatch, "watchFolder").mockImplementation((dir, _options, changed) => {
    // Throws where the folder is missing, as the real one does.
    statSync(dir);
    watched.set(dir, changed);
    return { on: () => {}, unref: () => {}, close: () => watched.delete(dir) };
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    /** Tells the folder's watch that `name` changed there, once something watches it. */
    tell: async (dir: string, name: string): Promise<void> => {
      await expect.poll(() => watched.has(dir)).toBe(true);
      watched.get(dir)?.("change", name);
    },
  };
}
