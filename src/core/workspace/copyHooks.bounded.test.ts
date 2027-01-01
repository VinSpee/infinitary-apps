/**
 * The rule of #2875's fix, point 4 ("if the hooks are still missing, the
 * timeline says so", also where a second computer's clone has no hooks path):
 * every hook file the project's own folder runs and a working copy does not
 * is named; so is a hooks folder the copy's settings name and it lacks, and
 * one the project's settings name and its folder lacks when the copy runs no
 * hook; nothing else is said. Hooks set by name (`hook.<name>.event`) are
 * outside the rule. Every way of the lists below on both sides; which hooks run is asked
 * of git itself (`git hook run`), never of the code under test.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanGitEnv } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hooksGap, readCopyHooks } from "./copyHooks";

// Integration budget (docs/test-cohorts.md): about nine hundred short gits.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const EVENTS = ["pre-commit", "pre-push"];
/** The hook files of a folder: none, one, both, and one git may not run. */
const FILES: Record<string, number>[] = [
  {},
  { "pre-commit": 0o755 },
  { "pre-commit": 0o755, "pre-push": 0o755 },
  { "pre-commit": 0o644 },
];
/** Where a checkout's hooks are: git's own folder, one its settings name, one that is gone, or off. */
const PLACES = ["default", "named", "gone", "off"] as const;

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(scratchDir("infinitary-hooks-global-"), "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => vi.unstubAllEnvs());

const run = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, {
    cwd,
    // cleanGitEnv drops every GIT_ variable, and git would then read the person's own settings.
    env: {
      ...cleanGitEnv(),
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: "1",
    },
    encoding: "utf8",
  });

function checkouts() {
  const root = scratchDir("infinitary-hooks-gap-");
  return PLACES.flatMap((place) =>
    (place === "default" || place === "named" ? FILES : [{}]).map((files, at) => {
      const dir = join(root, `${place}-${at}`);
      run(root, "init", "-q", "--template=", dir);
      const folder = join(dir, place === "default" ? ".git/hooks" : ".hooks");
      if (place !== "gone") mkdirSync(folder, { recursive: true });
      for (const [name, mode] of Object.entries(files))
        writeFileSync(join(folder, name), "#!/bin/sh\nexit 0\n", { mode });
      if (place !== "default")
        run(dir, "config", "core.hooksPath", place === "off" ? "/dev/null" : ".hooks");
      const runs = EVENTS.filter((event) => run(dir, "hook", "run", event).status === 0);
      return { dir, place, runs };
    }),
  );
}

it("names exactly the hook files git runs in the project's folder and not in the copy, and a hooks folder that is gone", async () => {
  const all = checkouts();
  expect(new Set(all.map(({ runs }) => runs.join()))).toEqual(
    new Set(["", "pre-commit", "pre-commit,pre-push"]),
  );
  for (const copy of all) {
    const hooks = await readCopyHooks(copy.dir);
    if (!hooks) throw new Error(`no reading of ${copy.dir}`);
    for (const project of all) {
      const names = project.runs.filter((event) => !copy.runs.includes(event));
      const folder = copy.place === "gone" || (project.place === "gone" && copy.runs.length === 0);
      const gap =
        names.length > 0 || folder ? { ...(folder ? { missing: ".hooks" } : {}), names } : null;
      expect(await hooksGap(project.dir, hooks), `${project.dir} -> ${copy.dir}`).toEqual(gap);
    }
  }
});

it("leaves the hooks a person set for every repository out of the project's", async () => {
  const [bare, one] = checkouts();
  if (!bare || !one) throw new Error("no checkouts");
  const everywhere = scratchDir("infinitary-hooks-everywhere-");
  writeFileSync(join(everywhere, "pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  run(bare.dir, "config", "--global", "core.hooksPath", everywhere);
  expect(await readCopyHooks(bare.dir)).toEqual({ names: ["pre-commit"] });
  expect(await hooksGap(one.dir, { names: [] })).toBeNull();
});
