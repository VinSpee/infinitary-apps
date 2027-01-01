import { join } from "node:path";
import { TaskBrowsers } from "@core/browser/taskBrowsers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import { readProgram, starts } from "../../../../tests/helpers/browserProgram";
import {
  browsersRefused,
  installed,
  NO_CLIPBOARD,
} from "../../../../tests/helpers/chromeEngineSite";
import {
  clickEachRow,
  EACH_ROW_HEARD,
  serveRows,
} from "../../../../tests/helpers/clickableRowsSite";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { createChromeEngine } from "./chromeEngine";

/**
 * The rows a page makes clickable, clicked by their refs in this computer's
 * own Chrome and Edge through the real core (outside issue #2065;
 * docs/task-browser.md, "What a crewmate reads" and "Input actions"). Edge
 * ships with Windows, so it is always driven there where a run may start a
 * browser. On Linux
 * `installed-browser-policy.yml` drives it, on a machine whose Edge starts.
 */

// A browser's start, then the clicks; a hosted Windows machine starts one slowest.
vi.setConfig({ testTimeout: 60_000 });

const BROWSERS = (["chrome", "edge"] as const).flatMap((browser) => {
  const executable = installed(browser);
  return starts(browser) || (browser === "edge" && process.platform === "win32" && !browsersRefused)
    ? [{ browser, executable }]
    : [];
});

describe.runIf(BROWSERS.length > 0)("rows a page makes clickable, in an installed browser", () => {
  beforeAll(async () => {
    if (process.platform !== "win32") return;
    for (const { executable } of BROWSERS) if (executable) await readProgram(executable);
  }, 300_000);

  it.each(BROWSERS)(
    "are each clicked by their ref in $browser, never through a button or frame inside",
    async ({ browser, executable }) => {
      const dir = scratchDir(`${browser}-rows-`);
      const site = await serveRows();
      const engine = createChromeEngine({
        browser,
        executable: () => executable,
        platform: process.platform,
        profileDir: join(dir, "profile"),
        downloadsDir: join(dir, "downloads"),
        env: chromiumTempEnv,
        clipboard: NO_CLIPBOARD,
        log: () => undefined,
      });
      const browsers = new TaskBrowsers({
        host: { open: (input) => engine.open(input) },
        evidenceDir: () => join(dir, "evidence"),
      });
      const driver = browsers.forTask("rows");
      try {
        const call = (method: "navigate" | "act" | "inspect", input: unknown) =>
          (driver[method] as (input: unknown) => Promise<{ text: string }>)(input);
        expect(await clickEachRow(call, site.url)).toBe(EACH_ROW_HEARD);
      } finally {
        await browsers.closeAll();
        await engine.stop();
        await site.close();
      }
    },
  );
});
