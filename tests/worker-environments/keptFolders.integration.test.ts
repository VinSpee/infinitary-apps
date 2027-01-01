import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { KeptFolders } from "../../worker-environments/drivers/windows/kept.ts";
import { scratchDir } from "../helpers/scratchDirs";

// Bug: a create or a destroy waited for good on a lock whose process had ended, once another
// program had its number.

const NAME = "workenv-1";
const more = async () => ({});
const nothing = async () => {};
const KEPT = pathToFileURL(resolve("worker-environments/drivers/windows/kept.ts")).href;

/** Another process of the driver, in the middle of a create that never ends. */
async function halfMade(folder: string) {
  const script = `import { KeptFolders } from ${JSON.stringify(KEPT)};
setInterval(() => {}, 1000);
await new KeptFolders(${JSON.stringify(folder)}).make("${NAME}", {}, () => new Promise(() => {}), async () => {});`;
  const maker = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const ended = new Promise((done) => maker.once("close", done));
  await vi.waitFor(() => expect(existsSync(join(folder, NAME, "begun"))).toBe(true), 20_000);
  return { kill: () => maker.kill("SIGKILL") && ended };
}

// macOS has no name to listen at that goes with its process, and this driver never runs there.
describe.skipIf(process.platform === "darwin")("an environment another process is making", () => {
  it("is left alone while that one lives, and cleared and made again once it was killed", async () => {
    const folder = scratchDir("kept-folders-");
    const maker = await halfMade(folder);
    const cleared = vi.fn(nothing);
    const kept = new KeptFolders(folder, 300);
    await kept.clearHalfMade(NAME, cleared);
    await expect(kept.make(NAME, {}, more, cleared)).rejects.toMatchObject({
      failure: { kind: "provider", retry: true },
    });
    expect(cleared).not.toHaveBeenCalled();
    await maker.kill();
    await kept.make(NAME, { owner: "me" }, more, cleared);
    expect(cleared).toHaveBeenCalledOnce();
    expect(await kept.read(NAME)).toEqual({ labels: { owner: "me" }, more: {} });
  });

  it("is made by one of all that come at once", async () => {
    const folder = scratchDir("kept-folders-");
    const make = vi.fn(more);
    const all = Array.from({ length: 6 }, () =>
      new KeptFolders(folder).make(NAME, {}, make, nothing),
    );
    const ends = await Promise.allSettled(all);
    expect(ends.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(make).toHaveBeenCalledOnce();
  });
});
