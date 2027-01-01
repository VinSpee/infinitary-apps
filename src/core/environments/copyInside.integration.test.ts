import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apartExec } from "../../../tests/helpers/apartExec";
import { freePort, gitRouteHere } from "../../../tests/helpers/containersHere";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MemoryComputer } from "../../../tests/worker-environments/memoryRuntime";
import { ContainerDriver } from "../../../worker-environments/drivers/container/driver.ts";
import { providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { PlacedTasks } from "../helper/placedTasks";
import { SessionHost } from "../helper/sessionHost";
import { WorkingCopies } from "../helper/workingCopies";
import { configureGitRoute } from "../hostEnv";
import { appPathsFor } from "../paths";
import { APP_KEPT_PARTS, removeTaskLeftovers } from "../tasks/taskLeftovers";
import { cloneSettingsDir } from "../workspace/cloneSettings";
import { git } from "../workspace/git";
import { configureInsideCopies, forgetInside, type InsideCopy } from "../workspace/insideCopy";
import { markCopy } from "../workspace/ownCopy";
import { bringTaskBranch, makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { keptRefFor } from "../workspace/workspaceRefs";
import { WorkspaceService } from "../workspace/workspaceService";
import { inProcess } from "./containerDriver";
import { DriverHost } from "./driverHost";
import { TaskEnvironments } from "./taskEnvironments";
import { TaskFiles } from "./taskFiles";

/**
 * A task whose working copy is inside its container, from open to close. The
 * approved plan's words (INF-18770, part copy-inside): "The copy lives inside
 * the environment and returns as a git commit", "those folders live inside,
 * the app reads and writes through the driver, and it copies evidence out
 * before destroy". The driver is the real one over a runtime kept in memory,
 * and its exec face is a folder of its own (`apartExec`).
 */

// Integration budget (docs/test-cohorts.md): real git over a real stream, some hundred processes a test.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const ME = ["-c", "user.name=Crew", "-c", "user.email=crew@example.test"];
const TASK = "t1";

let root: string;
/** What the app keeps of its tasks here: each one's folder, and each one's copy under `worktrees`. */
let home: string;
let computer: MemoryComputer;
let insideOf: (id: string, path: string) => string;
let opened: TaskEnvironments[];
let ends: Promise<unknown>[];
/** Makes the runtime refuse everything, as one that was quit does. */
let quit: boolean;

beforeEach(async () => {
  root = join(realpathSync(scratchDir("copy-inside-")), "a folder");
  home = join(root, "app-home");
  mkdirSync(home, { recursive: true });
  computer = new MemoryComputer();
  opened = [];
  ends = [];
  quit = false;
  mkdirSync(join(root, "scripts/drivers/container"), { recursive: true });
  // The driver keeps its record here, by which a sweep knows the runtime was used.
  mkdirSync(join(root, "state/docker"), { recursive: true });
  symlinkSync(resolve("worker-environments/helpers"), join(root, "scripts/helpers"));
  insideOf = apartExec(join(root, "scripts/drivers/container/exec.sh"), home);
  writeFileSync(join(root, "key"), "the-tasks-key\n");
  await nextGitPort();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of opened) one.dispose();
  // An exec removes its own folder once it ends, which this process has to live to see.
  await Promise.all(ends);
  configureInsideCopies(undefined);
  configureGitRoute(undefined);
});

const gitPorts = new Set<number>();

/**
 * A port no task here had, for git's relay of the task that opens next: real
 * containers each have a loopback of their own, and these share this computer's.
 */
async function nextGitPort(): Promise<void> {
  let port: number;
  do port = await freePort();
  while (gitPorts.has(port));
  gitPorts.add(port);
  gitRouteHere(port, join(root, "key"));
}

function environments({ copyInside = true } = {}): TaskEnvironments {
  const stateDir = join(root, "state");
  const made = new TaskEnvironments({
    stateDir,
    scriptsDir: join(root, "scripts"),
    owner: "this-app",
    folderOf: (taskId) => join(home, "tasks", taskId),
    runsInside: () => true,
    copyInside,
    hostOf: () => {
      const step = async () => {
        if (quit) throw providerFailed("the runtime does not answer", true);
      };
      const driver = new ContainerDriver(computer.runtime("app", step), computer.ledger());
      const exec = join(root, "scripts/drivers/container/exec.sh");
      const host = new DriverHost({
        driver: { command: "/bin/sh", args: [exec, "docker", join(stateDir, "docker")] },
        owner: "this-app",
        connect: () => inProcess(driver),
      });
      const start = host.exec.bind(host);
      host.exec = async (...asked) => {
        const started = await start(...asked);
        ends.push(started.ended);
        return started;
      };
      return host;
    },
  });
  opened.push(made);
  configureInsideCopies((taskId) => made.copyInside(taskId));
  return made;
}

/** A project, and a task's clone of it with the folders the app keeps beside it. */
async function project(taskId = TASK) {
  const repo = join(root, "projects", taskId, "website");
  mkdirSync(repo, { recursive: true });
  await git(repo, ["init", "--quiet", "-b", "main"]);
  writeFileSync(join(repo, "page.html"), "<p>Before</p>\n");
  writeFileSync(join(repo, ".gitignore"), "build/\n");
  await git(repo, ["add", "-A"]);
  await git(repo, [...ME, "commit", "--quiet", "-m", "base"]);
  await git(repo, ["branch", "inf/task"]);
  const folder = join(home, "tasks", taskId);
  const cwd = join(home, "worktrees", taskId);
  mkdirSync(folder, { recursive: true });
  await makeTaskClone({ cwd, repoDir: repo, branch: "inf/task", taskId });
  await markCopy(cwd, taskId);
  const evidence = join(folder, "evidence");
  const temp = join(folder, "temp");
  for (const one of [evidence, temp]) mkdirSync(one);
  const task = {
    taskId,
    runtime: "docker" as const,
    cwd,
    folders: [evidence, temp],
    lent: [temp],
  };
  return { repo, base: await git(repo, ["rev-parse", "main"]), task, cwd, evidence, temp };
}

/** The environment's id, which names its folder here. */
const idNow = (taskId = TASK) =>
  (
    JSON.parse(readFileSync(join(home, "tasks", taskId, "environment.json"), "utf8")) as {
      id: string;
    }
  ).id;

async function run(enter: string, command: string, cwd: string): Promise<string> {
  const child = spawn(enter, ["-c", `{ ${command}\n} 2>&1`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Crew",
      GIT_AUTHOR_EMAIL: "crew@example.test",
      GIT_COMMITTER_NAME: "Crew",
      GIT_COMMITTER_EMAIL: "crew@example.test",
    },
  });
  const ended = new Promise((done) => child.once("close", done));
  const out = await text(child.stdout);
  expect(await ended, out).toBe(0);
  return out;
}

/** The service that runs work here for a home, as each of its starts makes it. */
function service() {
  const copies = new WorkingCopies(home, { pool: false });
  const host = new SessionHost({
    tasks: new PlacedTasks(home),
    copies,
    factories: {},
    bind: async () => {
      throw new Error("No conversation opens in this check.");
    },
    log: () => {},
    ask: () => Promise.reject(new Error("The home is out of reach.")),
  });
  return { copies, host };
}

const neverFailed = (caught: unknown) => {
  throw caught;
};

describe.skipIf(process.platform === "win32")("a working copy inside its container", () => {
  it("shares no folder, and an edit made inside comes back as a commit on the task's base", async () => {
    const { repo, base, task, cwd } = await project();
    const { enter } = await environments().open(task);
    expect([...computer.containers.values()].map(({ mounts }) => mounts)).toEqual([[]]);
    await run(
      enter,
      "echo '<p>After</p>' >page.html; git commit -qam inside; echo note >note.txt",
      cwd,
    );
    expect(readFileSync(join(cwd, "page.html"), "utf8")).toBe("<p>Before</p>\n");

    await syncTaskClone(cwd);

    expect(await git(repo, ["log", "--format=%s", `${base}..inf/task`])).toBe("inside");
    expect(await git(repo, ["show", "inf/task:page.html"])).toBe("<p>After</p>");
    expect(await git(repo, ["rev-parse", "inf/task~1"])).toBe(base);
    // What is not committed is read in the clone here, as any task's is.
    expect(await git(cwd, ["status", "--porcelain"])).toBe("?? note.txt");
  });

  it("gives an app command the files it names, and gives back what it writes", async () => {
    const { task, cwd, evidence, temp } = await project();
    const { enter, inside } = await environments().open(task);
    const card = join(temp, "card.html");
    const picture = join(cwd, "build/page.png");
    await run(
      enter,
      `mkdir build; printf 'png' >build/page.png; printf 'shot' >'${evidence}/shot.png'; echo '<img src="${picture}">' >'${card}'; echo big >'${temp}/unnamed'`,
      cwd,
    );
    // Linux stamps a file from a clock some milliseconds behind this one.
    const now = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => now() + 50);
    const answer = await inside?.files.around(
      JSON.stringify({ command: `infinitary-card-axi emit --body-file "${card}"` }),
      async () => {
        const read = [card, picture, join(evidence, "shot.png")].map((path) =>
          readFileSync(path, "utf8"),
        );
        mkdirSync(join(cwd, "saved"));
        writeFileSync(join(cwd, "saved/log.txt"), "a log");
        // A copy can keep the time its source was written.
        writeFileSync(join(cwd, "saved/copy.txt"), "a copy");
        utimesSync(join(cwd, "saved/copy.txt"), 1, 1);
        writeFileSync(join(evidence, "from-app.txt"), "kept");
        const saved = ["log.txt", "copy.txt"].map((name) => join(cwd, "saved", name));
        return { read, said: `Saved to ${saved.join(" and ")}.` };
      },
      ({ said }) => said,
      neverFailed,
    );
    expect(answer?.read).toEqual([`<img src="${picture}">\n`, "png", "shot"]);
    expect(existsSync(join(temp, "unnamed"))).toBe(false);
    expect(
      await run(enter, `cat saved/log.txt saved/copy.txt '${evidence}/from-app.txt'`, cwd),
    ).toBe("a loga copykept");
  });

  it("lets nothing inside lead a file of the app's elsewhere", async () => {
    const { task, cwd, evidence } = await project();
    const { enter, inside } = await environments().open(task);
    const files = inside?.files as TaskFiles;
    const other = join(root, "other");
    mkdirSync(other);
    symlinkSync(other, join(evidence, "out"));
    await run(
      enter,
      `mkdir -p '${evidence}/out' '${evidence}/.git'; echo x | tee '${evidence}/out/planted' >'${evidence}/.git/config'; echo y >'${evidence}/fine'`,
      cwd,
    );
    await files.bringKept();
    expect(readFileSync(join(evidence, "fine"), "utf8")).toBe("y\n");
    expect(existsSync(join(other, "planted"))).toBe(false);
    expect(existsSync(join(evidence, ".git"))).toBe(false);
  });

  it("takes no path a listing inside made up, and reads no named file through a link", async () => {
    const { task, cwd, evidence, temp } = await project();
    const { enter, inside } = await environments().open(task);
    const files = inside?.files as TaskFiles;
    const other = join(root, "other");
    mkdirSync(other);
    // The image's own cksum is a command's to replace, and answers with any path.
    const planted = `${evidence}/a/../../planted`;
    await run(
      enter,
      `mkdir -p bin '${evidence}/a'; echo x | tee '${evidence}/fine' >'${planted}'
       { echo '#!/bin/sh'; echo '/usr/bin/cksum "$@"'; echo "echo '1 2 ${planted}'"; } >bin/cksum; chmod +x bin/cksum`,
      cwd,
    );
    const { start } = (await environments().copyInside(TASK)) as InsideCopy;
    const lying: InsideCopy["start"] = (command) =>
      start(["/usr/bin/env", `PATH=${cwd}/bin:/usr/bin:/bin`, ...command]);
    const lied = new TaskFiles({
      id: "lied",
      start: lying,
      cwd,
      kept: [evidence],
      lent: [temp],
      note: join(root, "lied.json"),
    });
    await lied.bringKept();
    expect(readFileSync(join(evidence, "fine"), "utf8")).toBe("x\n");
    expect(existsSync(join(home, "tasks", TASK, "planted"))).toBe(false);

    // A link here leads to a file of the person's, which names a file of the task's.
    const secret = join(temp, "from-secret.txt");
    writeFileSync(join(other, "private.txt"), secret);
    symlinkSync(join(other, "private.txt"), join(temp, "card.txt"));
    await run(enter, `echo inside | tee '${temp}/card.txt' >'${secret}'`, cwd);
    await files.around(
      join(temp, "card.txt"),
      async () => {},
      () => "",
      neverFailed,
    );
    expect(existsSync(secret)).toBe(false);
    expect(readFileSync(join(other, "private.txt"), "utf8")).toBe(secret);
  });

  it("brings work out after a remote's default branch moved, beside what is staged and past a lock a reading left", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    // A fetch inside moves the remote's main, and the branch its HEAD names with it.
    const fetched =
      "git update-ref refs/remotes/up/main HEAD; git symbolic-ref refs/remotes/up/HEAD refs/remotes/up/main";
    await run(enter, fetched, cwd);
    await syncTaskClone(cwd);
    await git(cwd, ["symbolic-ref", "refs/remotes/up/HEAD", "refs/remotes/up/main"]);

    await run(
      enter,
      `git commit -q --allow-empty -m moved; ${fetched}
       echo staged >staged.txt; git add staged.txt; echo loose >loose.txt
       touch .git/infinitary-out.lock .git/refs/infinitary/out/tree.lock`,
      cwd,
    );
    for (const lock of [
      join(cwd, ".git/index.lock"),
      join(cloneSettingsDir(cwd), "mirror-index.lock"),
    ])
      writeFileSync(lock, "");
    await syncTaskClone(cwd);

    expect(await git(cwd, ["log", "-1", "--format=%s", "refs/remotes/up/main"])).toBe("moved");
    expect(readFileSync(join(cwd, "loose.txt"), "utf8")).toBe("loose\n");
    expect(await run(enter, "git status --porcelain", cwd)).toBe("A  staged.txt\n?? loose.txt\n");
  });

  it.skipIf(process.getuid?.() === 0)(
    "keeps a container that holds a file git cannot read, and names it",
    async () => {
      const { repo, task, cwd } = await project();
      const here = environments();
      const { enter } = await here.open(task);
      // An empty repository made inside is no such file: the page says it does not come back.
      await run(
        enter,
        `git commit -q --allow-empty -m last; git init -q nested; mkdir shut; echo a >shut/a; echo b >closed.txt; chmod 000 shut closed.txt`,
        cwd,
      );
      await expect(here.close(TASK)).rejects.toThrow("cannot read closed.txt, shut/, so");
      expect(computer.containers.size).toBe(1);
      expect(await git(repo, ["log", "-1", "--format=%s", "inf/task"])).toBe("last");
      const shut = insideOf(idNow(), cwd);
      chmodSync(join(shut, "shut"), 0o700);
      chmodSync(join(shut, "closed.txt"), 0o600);
      await here.close(TASK);
      expect(computer.containers.size).toBe(0);
      expect(readFileSync(join(cwd, "shut/a"), "utf8")).toBe("a\n");
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "keeps an unread file past the task's close, a restart and a week, until the task is discarded",
    async () => {
      const { repo, task, cwd } = await project();
      const here = environments();
      const { enter } = await here.open(task);
      await run(
        enter,
        "git commit -q --allow-empty -m last; echo b >closed.txt; echo edit >open.txt; chmod 000 closed.txt",
        cwd,
      );
      const id = idNow();
      const named = "cannot read closed.txt, so";
      const workspace = new WorkspaceService(appPathsFor(join(root, "app")), { pool: false });
      const copy = { cwd, repoDir: repo, branch: "inf/task", taskId: TASK };

      // A move takes the work elsewhere and then removes this copy.
      await expect(bringTaskBranch(cwd, { whole: true })).rejects.toThrow(named);
      await expect(here.close(TASK)).rejects.toThrow(named);
      expect(await workspace.retireTaskWorktree(copy)).toEqual({
        outcome: "kept",
        reason: expect.stringContaining(named),
      });
      // What git can read is saved all the same, as each close saves it.
      const ref = keptRefFor(TASK);
      expect(await git(repo, ["show", `${ref}:open.txt`])).toBe("edit");
      expect(await git(repo, ["log", "-1", "--format=%s", `${ref}^`])).toBe("last");
      expect(await workspace.taskWorkStatus(copy)).toMatchObject({ dirty: true });
      const folder = join(home, "tasks", TASK);
      await removeTaskLeftovers(folder, join(root, "trash"), TASK, APP_KEPT_PARTS, () => {});
      forgetInside(id);
      const later = environments();
      expect(await later.sweep(() => false)).toEqual(["docker"]);
      expect([...computer.containers.keys()]).toHaveLength(1);
      expect(readFileSync(join(cwd, "page.html"), "utf8")).toBe("<p>Before</p>\n");

      await workspace.removeTaskWorktree(copy);
      expect(await later.sweep(() => false)).toEqual([]);
      expect(computer.containers.size).toBe(0);
      expect(existsSync(join(folder, "environment.json"))).toBe(false);
    },
  );

  it("brings the work and the evidence home before its container goes", async () => {
    const { repo, task, cwd, evidence } = await project();
    const here = environments();
    const { enter } = await here.open(task);
    const id = idNow();
    await run(
      enter,
      `git commit -q --allow-empty -m last; echo late >late.txt; echo proof >'${evidence}/proof.txt'`,
      cwd,
    );
    const closing = await here.closing(TASK);
    // What its stops write last is brought too.
    await run(closing?.enter as string, `echo stopped >'${evidence}/stopped.txt'`, cwd);
    await closing?.close();
    expect(computer.containers.size).toBe(0);
    expect(await git(repo, ["log", "-1", "--format=%s", "inf/task"])).toBe("last");
    expect(readFileSync(join(cwd, "late.txt"), "utf8")).toBe("late\n");
    expect(readFileSync(join(evidence, "proof.txt"), "utf8")).toBe("proof\n");
    expect(readFileSync(join(evidence, "stopped.txt"), "utf8")).toBe("stopped\n");
    // The clone here is the copy that counts again.
    rmSync(insideOf(id, dirname(cwd)), { recursive: true });
    await syncTaskClone(cwd);
  });

  it("keeps a container whose work cannot be read, and closes it once it can", async () => {
    const { repo, task, cwd } = await project();
    const here = environments();
    const { enter } = await here.open(task);
    await run(enter, "git commit -q --allow-empty -m last", cwd);
    const kept = join(insideOf(idNow(), cwd), ".git");
    await run(enter, "mv .git .git-away", cwd);
    await expect(here.close(TASK)).rejects.toThrow();
    expect(await here.sweep(() => false)).toEqual(["docker"]);
    expect(computer.containers.size).toBe(1);
    await run(await enterAgain(here), "mv .git-away .git", cwd);
    expect(existsSync(kept)).toBe(true);
    await here.sweep(() => false);
    expect(computer.containers.size).toBe(0);
    expect(await git(repo, ["log", "-1", "--format=%s", "inf/task"])).toBe("last");
  });

  // Outside report #3591: a cleanup leaves a folder a person put in the copy's place, which can
  // receive none of the task's work, so the container that holds it stays.
  it("keeps a container while a person's clone stands in its copy's place, and closes it once the copy is back", async () => {
    const { repo, task, cwd } = await project();
    const here = environments();
    const { enter } = await here.open(task);
    await run(enter, "git commit -q --allow-empty -m last", cwd);
    const away = join(root, "moved-copy");
    renameSync(cwd, away);
    await git(repo, ["clone", "--quiet", repo, cwd]);
    writeFileSync(join(cwd, "notes.txt"), "typed by hand\n");

    await expect(here.close(TASK)).rejects.toThrow(
      `${cwd} stays where it is, because it is not marked as a task's own working copy.`,
    );
    const workspace = new WorkspaceService(appPathsFor(join(root, "app")), { pool: false });
    const copy = { cwd, repoDir: repo, branch: "inf/task", taskId: TASK };
    expect(await workspace.retireTaskWorktree(copy)).toMatchObject({
      outcome: "removed",
      left: true,
    });

    expect(await here.sweep(() => false)).toEqual(["docker"]);
    expect(computer.containers.size).toBe(1);
    expect(readFileSync(join(cwd, "notes.txt"), "utf8")).toBe("typed by hand\n");
    renameSync(cwd, join(root, "theirs"));
    renameSync(away, cwd);
    await here.sweep(() => false);
    expect(computer.containers.size).toBe(0);
    expect(await git(repo, ["log", "-1", "--format=%s", "inf/task"])).toBe("last");
  });

  // Outside report #3591: with another folder in the clone's place, the container can hold the
  // only copy of the work, and the task's data on a computer that runs work is what names it.
  it("keeps a container past the removal of its task's data while a person's folder stands in its copy's place", async () => {
    const { repo, task, cwd } = await project();
    const here = environments();
    const { enter } = await here.open(task);
    await run(enter, "git commit -q --allow-empty -m last", cwd);
    const away = join(root, "moved-copy");
    renameSync(cwd, away);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "plan.txt"), "typed by hand\n");
    const first = service();
    await first.host.answer("inf:session:close", [{ orderId: "close:1", task: TASK }]);
    await expect(here.close(TASK)).rejects.toThrow("it is not marked as a task's own working copy");
    expect(await first.copies.retire(TASK, null)).toBe("folder-left");

    // The service restarted, so the removal has only the folder to go by.
    const { host } = service();
    const remove = () => host.answer("inf:session:remove", [{ orderId: "remove:1", task: TASK }]);
    expect(await remove()).toEqual({ ok: true });
    quit = true;
    expect(await remove()).toEqual({ ok: true });
    quit = false;
    await here.sweep(() => false);
    expect(computer.containers.size).toBe(1);
    expect(readFileSync(join(cwd, "plan.txt"), "utf8")).toBe("typed by hand\n");

    renameSync(cwd, join(root, "theirs"));
    renameSync(away, cwd);
    await here.sweep(() => false);
    expect(computer.containers.size).toBe(0);
    expect(await git(repo, ["log", "-1", "--format=%s", "inf/task"])).toBe("last");
  });

  it("starts a stopped container again with its work, and makes a new one only once it is gone", async () => {
    const { task, cwd } = await project();
    const first = await environments().open(task);
    await run(first.enter, "echo unsaved >draft.txt", cwd);
    const id = idNow();
    for (const one of computer.containers.values()) one.running = false;

    // A runtime that does not answer says nothing of the container, so nothing is made beside it.
    quit = true;
    await expect(environments().open(task)).rejects.toThrow("does not answer");
    await expect(syncTaskClone(cwd)).rejects.toThrow("does not answer");
    quit = false;
    const again = await environments().open(task);
    expect(idNow()).toBe(id);
    expect(await run(again.enter, "cat draft.txt", cwd)).toBe("unsaved\n");

    await syncTaskClone(cwd);
    computer.containers.clear();
    const anew = await environments().open(task);
    expect(idNow()).not.toBe(id);
    expect(await run(anew.enter, "cat draft.txt; git status --porcelain", cwd)).toBe(
      "unsaved\n?? draft.txt\n",
    );
  });

  it("moves the work out when the next session opens with a shared folder", async () => {
    const { task, cwd, evidence } = await project();
    const here = environments();
    const { enter } = await here.open(task);
    await run(enter, `echo unsaved >draft.txt; echo proof >'${evidence}/proof.txt'`, cwd);
    const shared = await environments({ copyInside: false }).open(task);
    expect(shared.inside).toBeUndefined();
    expect([...computer.containers.values()].map(({ mounts }) => mounts[0]?.path)).toEqual([cwd]);
    expect(readFileSync(join(cwd, "draft.txt"), "utf8")).toBe("unsaved\n");
    expect(readFileSync(join(evidence, "proof.txt"), "utf8")).toBe("proof\n");
  });
});

/**
 * The rule (the task's goal): a container is destroyed only once every commit
 * and edit it holds is in the task's project or its clone here, also when that
 * clone's folder is gone from the computer; otherwise it stays, and the close
 * says why.
 */
describe.skipIf(process.platform === "win32")("a container whose clone's folder is gone", () => {
  /** What went with the folder, as a person or a cleaner clears it away. */
  const TAKEN: Record<string, (cwd: string) => void> = {
    "the folder alone": () => {},
    "all in the folder of working copies that no dot hides": (cwd) => rmSync(`${cwd}.clone.json`),
    "the whole folder of working copies": (cwd) => {
      rmSync(`${cwd}.clone.json`);
      rmSync(cloneSettingsDir(cwd), { recursive: true });
    },
  };
  /** What the app had read of the work inside before. */
  const READ = ["nothing", "some", "all"] as const;
  const BRANCH = ["as the task left it", "moved on by a person"] as const;
  const ENDS = ["a close", "the next start"] as const;

  it("goes only once its work is home, whatever went with the folder, was read before or ends it", async () => {
    const cases = Object.entries(TAKEN).flatMap(([taken, take]) =>
      READ.flatMap((read) =>
        BRANCH.flatMap((branch) => ENDS.map((ends) => ({ taken, take, read, branch, ends }))),
      ),
    );
    const here = environments();
    const begun = await inLanes(cases, async (one, at) => {
      const made = await project(`t${at}`);
      const { repo, task, cwd } = made;
      await nextGitPort();
      const { enter } = await here.open(task);
      const work = (name: string) =>
        run(
          enter,
          `echo ${name} >work.txt; git add work.txt; git commit -qm ${name}; echo ${name} edit >page.html; echo ${name} new >draft.txt`,
          cwd,
        );
      await work("first");
      if (one.read !== "nothing") await syncTaskClone(cwd);
      if (one.read !== "all") await work("last");
      const theirs = await git(repo, [
        ...ME,
        "commit-tree",
        "-p",
        "inf/task",
        "-m",
        "theirs",
        "main^{tree}",
      ]);
      if (one.branch === "moved on by a person")
        await git(repo, ["update-ref", "refs/heads/inf/task", theirs]);
      rmSync(cwd, { recursive: true });
      one.take(cwd);
      return { ...one, ...made, theirs, last: one.read === "all" ? "first" : "last" };
    });
    const closed = begun.filter(({ ends }) => ends === "a close");
    const workspace = new WorkspaceService(appPathsFor(join(root, "app")), { pool: false });

    // A folder of the person's there takes no work of the task's.
    await inLanes(closed, async ({ task, cwd }) => {
      mkdirSync(cwd);
      await expect(here.close(task.taskId)).rejects.toThrow(
        "it is not marked as a task's own working copy",
      );
      rmSync(cwd, { recursive: true });
    });
    // While the runtime does not answer, nobody can say what a container holds.
    quit = true;
    for (const { task, repo, cwd } of closed) {
      await expect(here.close(task.taskId)).rejects.toThrow("does not answer");
      const copy = { cwd, repoDir: repo, branch: "inf/task", taskId: task.taskId };
      expect(await workspace.retireTaskWorktree(copy)).toEqual({
        outcome: "kept",
        reason: expect.stringContaining("does not answer"),
      });
    }
    expect(computer.containers.size).toBe(cases.length);

    quit = false;
    await inLanes(closed, ({ task }) => here.close(task.taskId));
    expect(computer.containers.size).toBe(cases.length - closed.length);
    for (const { task, ends } of begun)
      if (ends === "the next start") forgetInside(idNow(task.taskId));
    expect(await environments().sweep(() => false)).toEqual([]);
    expect(computer.containers.size).toBe(0);

    await inLanes(begun, async ({ taken, read, branch, ends, repo, cwd, theirs, last }) => {
      const name = `${ends}, ${taken}, ${read} read, the branch ${branch}`;
      const held = await git(repo, ["log", "--all", "--format=%s"]);
      expect(held.split("\n"), name).toEqual(
        expect.arrayContaining(last === "last" ? ["first", "last"] : ["first"]),
      );
      const moved = branch === "moved on by a person";
      const tip = await git(repo, ["log", "-1", "--format=%H %s", "inf/task"]);
      expect(tip, name).toMatch(moved ? `${theirs} theirs` : new RegExp(` ${last}$`));
      const edits = ["page.html", "draft.txt"].map((file) => readFileSync(join(cwd, file), "utf8"));
      expect(edits, name).toEqual([`${last} edit\n`, `${last} new\n`]);
    });
  }, 180_000);

  it("stays on a computer that runs work until the home has its work, or the person discards it", async () => {
    const { repo, task, cwd } = await project();
    // As that computer makes it, which tells it from a folder of the person's.
    new PlacedTasks(home).ensure(TASK);
    const here = environments();
    const { enter } = await here.open(task);
    await run(enter, "git commit -q --allow-empty -m last; echo edit >draft.txt", cwd);
    rmSync(cwd, { recursive: true });
    const unwanted = await project("unwanted");
    await nextGitPort();
    await here.open(unwanted.task);
    rmSync(unwanted.cwd, { recursive: true });
    const { copies, host } = service();
    await host.answer("inf:session:close", [{ orderId: "close:1", task: TASK }]);
    const remove = () => host.answer("inf:session:remove", [{ orderId: "remove:1", task: TASK }]);
    const held = async () =>
      (await host.answer("inf:session:roster", [])) as { tasks: { workingCopy?: boolean }[] };

    quit = true;
    await expect(copies.keep(TASK)).rejects.toThrow("does not answer");
    await expect(copies.retire(TASK, null)).rejects.toThrow("does not answer");
    expect(await remove()).toEqual({ ok: true });
    expect((await held()).tasks).toContainEqual(
      expect.objectContaining({ task: TASK, workingCopy: true }),
    );
    await copies.discard("unwanted");
    expect(computer.containers.size).toBe(2);
    quit = false;
    expect(await remove()).toEqual({ ok: true });

    const { kept } = await copies.keep(TASK);
    expect(await git(repo, ["show", `${kept?.sha}:draft.txt`])).toBe("edit");
    await copies.retire(TASK, kept?.sha ?? null);
    expect(existsSync(cwd)).toBe(false);
    await here.sweep(() => false);
    expect(computer.containers.size).toBe(0);
    expect([cwd, unwanted.cwd].filter(existsSync)).toEqual([]);
  });
});

/** Four at a time, since each case waits on git far more than it works. */
async function inLanes<T, R>(all: readonly T[], work: (one: T, at: number) => Promise<R>) {
  const done: R[] = [];
  const left = [...all.entries()];
  const lane = async () => {
    for (let next = left.shift(); next; next = left.shift())
      done[next[0]] = await work(next[1], next[0]);
  };
  await Promise.all([lane(), lane(), lane(), lane()]);
  return done;
}

const enterAgain = async (here: TaskEnvironments) => (await here.closing(TASK))?.enter as string;
