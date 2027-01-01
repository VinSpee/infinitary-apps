import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bareTaskBrowser } from "../../../tests/helpers/bareTaskBrowser";
import { clickEachRow, EACH_ROW_HEARD, serveRows } from "../../../tests/helpers/clickableRowsSite";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

/**
 * The rows a page makes clickable, clicked by their refs in the built-in
 * engine on Windows (outside issue #2065; docs/task-browser.md, "What a
 * crewmate reads" and "Input actions"). `tests/e2e/task-browser-actions.spec.ts`
 * checks the same on Linux, and `chrome/chromeRows.integration.test.ts` in the
 * installed browsers.
 */

// The bundle, Electron's start and the clicks.
vi.setConfig({ testTimeout: 120_000 });

describe.runIf(process.platform === "win32")(
  "rows a page makes clickable, in the built-in task browser on Windows",
  () => {
    it("are each clicked by their ref, never through a button or frame inside", async () => {
      const dir = scratchDir("task-browser-rows-");
      const site = await serveRows();
      const bare = await bareTaskBrowser(dir, join(dir, "evidence"));
      try {
        expect(await clickEachRow(bare.call, site.url)).toBe(EACH_ROW_HEARD);
      } finally {
        await bare.close();
        await site.close();
      }
    });
  },
);
