import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { LOAD_RUN_RELEASE, loadRunCall } from "./e2e/scenarios/loadRun";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * INF-25655: the journeys' declared run must end whenever its release comes. One written just
 * after the program's first look was lost, and the run outlived its journey until the end-of-run
 * check named it. Loaded before the program, this writes the release at that moment while Node's
 * one pool thread is busy, as on a loaded runner, so a stat asked for earlier reads it as old news.
 */
const RELEASE_AFTER_FIRST_LOOK = `
const fs = require("node:fs");
require("node:crypto").pbkdf2("busy", "pool", 400000, 64, "sha512", () => {});
const exists = fs.existsSync;
let looked = false;
fs.existsSync = (path) => {
  const found = exists(path);
  if (path === ${JSON.stringify(LOAD_RUN_RELEASE)} && !looked) {
    looked = true;
    fs.writeFileSync(path, "done");
  }
  return found;
};
`;

it("the declared run ends when its release comes just after its first look", async () => {
  const dir = scratchDir("infinitary-load-run-release-");
  const preload = join(dir, "release-after-first-look.cjs");
  writeFileSync(preload, RELEASE_AFTER_FIRST_LOOK);
  const { args } = loadRunCall();
  if (!("command" in args)) throw new Error("The declared run is no bash call");
  const program = String(args.command).split(" -- ")[1] ?? "";
  const run = promisify(execFile)("bash", ["-c", program], {
    cwd: dir,
    env: { ...hostEnv(), NODE_OPTIONS: `--require "${preload}"`, UV_THREADPOOL_SIZE: "1" },
    timeout: 4_000,
  });
  await expect(run).resolves.toMatchObject({ stdout: "admitted\n" });
});
