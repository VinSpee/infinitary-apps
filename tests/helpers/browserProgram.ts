import { once } from "node:events";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { InstalledBrowser } from "../../src/core/host";
import { installed } from "./chromeEngineSite";

/**
 * Reads the browser's program and its version's folder once, about 550 MB
 * for Chrome and 1.2 GB for Edge. A hosted machine reads them slowly the
 * first time: Chrome's first start took 3.4 to 12.6 s on ten machines, and
 * past the engine's 20 s bound in an alpha's check, against 0.4 to 0.7 s on
 * six that had read them. The bound then times the browser's start, not the
 * machine's disk.
 */
export async function readProgram(executable: string): Promise<void> {
  const folder = dirname(executable);
  const beside = await readdir(folder, { withFileTypes: true });
  const versions = beside.filter(
    (entry) => entry.isDirectory() && /^\d+(\.\d+){3}$/.test(entry.name),
  );
  const files = [executable];
  for (const version of versions) {
    const inside = await readdir(join(folder, version.name), {
      withFileTypes: true,
      recursive: true,
    });
    for (const entry of inside) if (entry.isFile()) files.push(join(entry.parentPath, entry.name));
  }
  for (const file of files) {
    const reading = createReadStream(file, { highWaterMark: 1 << 20 }).resume();
    await once(reading, "end");
  }
}

/**
 * Whether this computer has the browser and can start it. GitHub's Ubuntu
 * image leaves Edge's sandbox helper without the set-uid mode its package
 * gives it, and that Edge ends at every start, with a window too.
 * `installed-browser-policy.yml` repairs the helper there first.
 */
export function starts(browser: InstalledBrowser): boolean {
  const executable = installed(browser);
  if (!executable || browser === "chrome" || process.platform !== "linux")
    return Boolean(executable);
  const helper = join(dirname(realpathSync(executable)), "msedge-sandbox");
  return existsSync(helper) && (statSync(helper).mode & 0o4000) !== 0;
}
