/**
 * #2875: a project's own Git hooks run in every working copy the app
 * prepares. A made-up project sets its hooks up in its `prepare` script and,
 * as Husky's page shows, skips that under CI; its hook refuses a made-up
 * secret, and a commit by a crewmate's own git says whether it ran. Real git
 * and the real pnpm this checkout pins, with no network.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanGitEnv } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { hooksGap } from "./copyHooks";
import { WorkspaceService } from "./workspaceService";

// Integration budget (docs/test-cohorts.md): three real pnpm installs and about sixty gits a test.
vi.setConfig({ testTimeout: 60_000 });

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const PNPM = (
  JSON.parse(readFileSync(join(__dirname, "../../../package.json"), "utf8")) as {
    packageManager: string;
  }
).packageManager;

/** Reads its input to the end first, as a script that asks a question does. */
const SET_UP_HOOKS = `import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
readFileSync(0);
if (process.env.CI) process.exit(0);
mkdirSync(".hooks", { recursive: true });
writeFileSync(".hooks/pre-commit", "#!/bin/sh\\n! git diff --cached | grep -q MADE_UP_[S]ECRET\\n", { mode: 0o755 });
execFileSync("git", ["config", "core.hooksPath", ".hooks"]);
`;

const env = () => ({
  ...cleanGitEnv(),
  // cleanGitEnv drops every GIT_ variable, and git would then read the person's own settings.
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Made Up",
  GIT_AUTHOR_EMAIL: "made-up@example.invalid",
  GIT_COMMITTER_NAME: "Made Up",
  GIT_COMMITTER_EMAIL: "made-up@example.invalid",
});
const g = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: env(), encoding: "utf8", stdio: "pipe" }).trim();

beforeEach(() => {
  vi.stubEnv("CI", undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(scratchDir("infinitary-hooks-global-"), "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => vi.unstubAllEnvs());

/** The project where it lives and the person's folder of it, its hooks set up by hand. */
function project(script: "prepare" | "postinstall" = "prepare") {
  const root = scratchDir("infinitary-project-hooks-");
  const folder = join(root, "project");
  mkdirSync(folder);
  g(folder, "init", "-q", "-b", "main");
  const files = {
    ".gitignore": "node_modules/\n.hooks/\n",
    "package.json": JSON.stringify({
      name: "made-up",
      version: "1.0.0",
      private: true,
      packageManager: PNPM,
      scripts: { [script]: "node hooks.mjs" },
      dependencies: { greeting: "file:./vendor/greeting" },
    }),
    "vendor/greeting/package.json": JSON.stringify({ name: "greeting", version: "1.0.0" }),
    "hooks.mjs": SET_UP_HOOKS,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  execFileSync("pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: folder,
    stdio: "pipe",
    input: "",
  });
  g(folder, "add", "-A");
  g(folder, "commit", "-q", "-m", "chore: start");
  const origin = join(root, "origin.git");
  g(root, "clone", "-q", "--bare", folder, origin);
  g(folder, "remote", "add", "origin", origin);
  g(folder, "fetch", "-q", "origin");
  return { folder, origin };
}

/** Whether a crewmate's commit of a made-up secret goes through there. */
function commitsSecret(cwd: string): boolean {
  writeFileSync(join(cwd, "leak.txt"), "MADE_UP_SECRET=1\n");
  g(cwd, "add", "leak.txt");
  const done = spawnSync("git", ["commit", "-q", "-m", "feat: leak"], { cwd, env: env() });
  g(cwd, "reset", "-q", "--hard", "origin/main");
  return done.status === 0;
}

describe("a project's Git hooks in the working copies the app prepares (#2875)", () => {
  it.each(["prepare", "postinstall"] as const)(
    "refuse a secret in a new copy, a reused one and one an older version kept, set up by %s",
    async (script) => {
      const { folder } = project(script);
      const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")));
      const seen: unknown[] = [];
      for (const task of ["aaaa1111", "bbbb2222", "cccc3333"]) {
        const copy = await workspace.createTaskWorktree(task, folder);
        const install = await workspace.installDependencies(copy.cwd);
        seen.push({
          from: copy.acquired?.source,
          outcome: install.outcome,
          hooks: install.hooks,
          secret: commitsSecret(copy.cwd),
        });
        // The second is left as the version before this one installed it.
        if (task === "bbbb2222")
          execFileSync("pnpm", ["install", "--frozen-lockfile", "--offline"], {
            cwd: copy.cwd,
            env: { ...process.env, CI: "true" },
            stdio: "pipe",
            input: "",
          });
        await workspace.retireTaskWorktree(copy);
        await workspace.poolSettled();
        await workspace.deletionsSettled();
      }
      const ran = { outcome: "offline", hooks: { names: ["pre-commit"] }, secret: false };
      expect(seen).toEqual([
        { from: "new", ...ran },
        { from: "pool", ...ran },
        { from: "pool", ...ran },
      ]);
    },
  );

  // The review of #2875's fix: an install that deletes pnpm's records forgets the build it
  // blocked and ends well. A packed dependency, since pnpm checks a folder's afresh each time.
  it("are set up in a new and a reused copy whose install still fails on a blocked dependency build", async () => {
    const { folder } = project();
    const packed = scratchDir("infinitary-needs-build-");
    writeFileSync(
      join(packed, "package.json"),
      JSON.stringify({ name: "needs-build", version: "1.0.0", scripts: { postinstall: "exit 0" } }),
    );
    execFileSync("pnpm", ["pack", "--pack-destination", join(folder, "vendor")], {
      cwd: packed,
      stdio: "pipe",
    });
    const about = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    about.dependencies["needs-build"] = "file:./vendor/needs-build-1.0.0.tgz";
    writeFileSync(join(folder, "package.json"), JSON.stringify(about));
    execFileSync("pnpm", ["install", "--lockfile-only", "--no-frozen-lockfile"], {
      cwd: folder,
      stdio: "pipe",
      input: "",
    });
    g(folder, "add", "-A");
    g(folder, "commit", "-qm", "chore: add a dependency that builds");
    g(folder, "push", "-q", "origin", "main");
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")));
    for (const [task, from] of [
      ["aaaa1111", "new"],
      ["bbbb2222", "pool"],
    ] as const) {
      const copy = await workspace.createTaskWorktree(task, folder);
      expect(copy.acquired?.source).toBe(from);
      expect(await workspace.installDependencies(copy.cwd)).toMatchObject({
        outcome: "failed",
        hooks: { names: ["pre-commit"] },
      });
      g(copy.cwd, "reset", "-q", "--hard", "origin/main");
      await workspace.retireTaskWorktree(copy);
      await workspace.poolSettled();
      await workspace.deletionsSettled();
    }
  });

  // #2875's fix, point 2: pnpm gives a workspace project's scripts an input of its own that never
  // ends, and a script that reads it held the install to its limit of ten minutes.
  it("are set up in a project with a workspace file, by the shell it names, though its script reads its input to the end", async () => {
    const { folder } = project();
    const shell = join(scratchDir("infinitary-own-shell-"), "it's own sh");
    writeFileSync(shell, '#!/bin/sh\ntouch by-own-shell\nexec /bin/sh "$@"\n', { mode: 0o755 });
    writeFileSync(
      join(folder, "pnpm-workspace.yaml"),
      `packages:\n  - "."\nscriptShell: ${JSON.stringify(shell)}\n`,
    );
    g(folder, "add", "-A");
    g(folder, "commit", "-qm", "chore: add a workspace file");
    g(folder, "push", "-q", "origin", "main");
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")), {
      installTimeoutMs: 20_000,
    });
    const copy = await workspace.createTaskWorktree("aaaa1111", folder);
    expect(await workspace.installDependencies(copy.cwd)).toMatchObject({
      outcome: "offline",
      hooks: { names: ["pre-commit"] },
    });
    expect(existsSync(join(copy.cwd, "by-own-shell"))).toBe(true);
    expect(commitsSecret(copy.cwd)).toBe(false);
  });

  // #2875's fix, point 4: pnpm 11 ends with exit code 0 when the install's limit stops it here,
  // and waits for a script whose shell stays beside it, as Ubuntu's sh does, unless the limit ends both.
  it("are named missing, and the install failed, when the project's script outlasts the install's limit", async () => {
    const { folder } = project();
    writeFileSync(
      join(folder, "hooks.mjs"),
      'import { writeFileSync } from "node:fs";\nwriteFileSync("script-began", "");\nsetTimeout(() => writeFileSync("script-ended", ""), 20_000);\n',
    );
    const manifest = join(folder, "package.json");
    writeFileSync(
      manifest,
      readFileSync(manifest, "utf8").replace("node hooks.mjs", "node hooks.mjs && true"),
    );
    writeFileSync(join(folder, "pnpm-workspace.yaml"), 'packages:\n  - "."\n');
    g(folder, "add", "-A");
    g(folder, "commit", "-qm", "chore: hang");
    g(folder, "push", "-q", "origin", "main");
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")), {
      installTimeoutMs: 8_000,
    });
    const copy = await workspace.createTaskWorktree("aaaa1111", folder);
    expect(await workspace.installDependencies(copy.cwd)).toMatchObject({
      outcome: "failed",
      error: "timed out",
      hooks: { names: [], missing: ".hooks" },
    });
    expect(existsSync(join(copy.cwd, "script-began"))).toBe(true);
    expect(existsSync(join(copy.cwd, "script-ended"))).toBe(false);
  });

  // The review of #2875's fix: with no workspace file pnpm 9 to 11 hand their own output to the
  // project's script, and a program it leaves running holds that output after pnpm has ended.
  it("are set up, and the install ends at its limit, when the project's script leaves a program running", async () => {
    const { folder } = project();
    writeFileSync(
      join(folder, "hooks.mjs"),
      `${SET_UP_HOOKS}import { spawn } from "node:child_process";
const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, 40_000)"], { stdio: "inherit" });
writeFileSync("left-running", String(left.pid));
left.unref();
`,
    );
    g(folder, "commit", "-qam", "chore: leave a program running");
    g(folder, "push", "-q", "origin", "main");
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")), {
      installTimeoutMs: 8_000,
    });
    const copy = await workspace.createTaskWorktree("aaaa1111", folder);
    expect(await workspace.installDependencies(copy.cwd)).toMatchObject({
      outcome: "offline",
      hooks: { names: ["pre-commit"] },
    });
    // Throws when the program has ended by itself, which the install then waited for.
    process.kill(Number(readFileSync(join(copy.cwd, "left-running"), "utf8")));
    expect(commitsSecret(copy.cwd)).toBe(false);
  });

  it("refuse a secret in a computer that runs work's own copies, whose clone starts with no hooks path", async () => {
    const { origin } = project();
    const data = scratchDir("infinitary-second-computer-");
    const copies = new WorkingCopies(data);
    for (const task of ["aaaa1111", "bbbb2222"]) {
      await copies.prepare(task, { origin });
      const install = await copies.install(task);
      expect(install).toMatchObject({ outcome: "offline", hooks: { names: ["pre-commit"] } });
      expect(commitsSecret(join(data, "worktrees", task))).toBe(false);
      await copies.retire(task, null);
    }
  });

  it("are named missing when the project's script fails, on the first computer and on one whose clone has no hooks path", async () => {
    const { folder, origin } = project();
    writeFileSync(
      join(folder, "hooks.mjs"),
      'console.error("cannot set up hooks");process.exit(3);\n',
    );
    g(folder, "-c", "core.hooksPath=/dev/null", "commit", "-qam", "chore: break the script");
    g(folder, "push", "-q", "origin", "main");
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-ws-")));
    const copy = await workspace.createTaskWorktree("aaaa1111", folder);
    const copies = new WorkingCopies(scratchDir("infinitary-second-computer-"));
    await copies.prepare("bbbb2222", { origin });
    for (const [install, gap] of [
      [await workspace.installDependencies(copy.cwd), { missing: ".hooks", names: ["pre-commit"] }],
      [await copies.install("bbbb2222"), { names: ["pre-commit"] }],
    ] as const) {
      expect(install).toMatchObject({ outcome: "failed", error: "cannot set up hooks" });
      expect(install.hooks && (await hooksGap(folder, install.hooks))).toEqual(gap);
    }
  });
});
