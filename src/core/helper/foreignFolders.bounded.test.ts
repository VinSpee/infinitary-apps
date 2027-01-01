import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import { JoinedHome } from "../devices/joinedHome";
import { git } from "../workspace/git";
import { markCopy } from "../workspace/ownCopy";
import { makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { copyMarkFor } from "../workspace/workspaceRefs";
import { cleanUp } from "./cleanUp";
import { PlacedTasks } from "./placedTasks";
import { WorkingCopies } from "./workingCopies";

/**
 * The rule (outside report #3591 and the plan that followed it): Infinitary
 * deletes a folder only when it can tell that it made it, or when the folder
 * is empty, which means it holds no file at any depth. Checked on the three
 * paths that reach folders a person can put beside the app's own: a
 * computer's removal, its home's order to remove a task it no longer
 * records, and a task's start on the first mate's computer.
 * A bounded check: every kind of folder below, under each kind of name and
 * on each path, over real files and real git. What must follow is typed
 * beside each folder the cases put there, never read from the code.
 */

// Integration budget (docs/test-cohorts/foreign-folders.md): real git on the cases with working copies.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

type Follows = "goes" | "stays";
const OPEN = { turn: 3, seq: 41, kept: 41, closed: false };

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Everything under a path, links as links, with each file's bytes. */
function contents(path: string): unknown {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return { link: readlinkSync(path) };
  if (!stat.isDirectory()) return readFileSync(path, "utf8");
  if ((stat.mode & 0o700) === 0) return "locked";
  return Object.fromEntries(
    readdirSync(path)
      .filter((name) => name !== ".git")
      .sort()
      .map((name) => [name, contents(join(path, name))]),
  );
}

/** Folders that hold no file, and folders of a person's own: the same answer on every path. */
const ANYONES: Record<string, [Follows, (dir: string) => void]> = {
  "an empty folder": ["goes", (dir) => mkdirSync(dir)],
  "a folder of empty folders": [
    "goes",
    (dir) => {
      mkdirSync(join(dir, "sessions"), { recursive: true });
      mkdirSync(join(dir, "a", "b"), { recursive: true });
    },
  ],
  "a folder with Finder's note alone": ["goes", (dir) => write(join(dir, ".DS_Store"), "Bud1")],
  "a person's notes": ["stays", (dir) => write(join(dir, "plan.txt"), "typed by hand\n")],
  "one hidden file, deep down": ["stays", (dir) => write(join(dir, "a", "b", ".env"), "KEY=1\n")],
  "an empty file": ["stays", (dir) => write(join(dir, "todo"), "")],
  "a link alone": [
    "stays",
    (dir) => {
      mkdirSync(dir);
      symlinkSync("/nowhere/at-all", join(dir, "photos"));
    },
  ],
  "a folder nobody can list": [
    "stays",
    (dir) => {
      write(join(dir, "private", "diary.txt"), "typed by hand\n");
      chmodSync(join(dir, "private"), 0o000);
      onTestFinished(() => {
        if (existsSync(join(dir, "private"))) chmodSync(join(dir, "private"), 0o700);
      });
    },
  ],
};

/** The app's own task folders, old and half-made ones included, and what only looks like one. */
const TASK_FOLDERS: Record<string, [Follows, (dir: string, tasks: PlacedTasks) => void]> = {
  "an open task's": ["goes", (dir, tasks) => tasks.writeState(name(dir), OPEN)],
  "a closed task's": [
    "goes",
    (dir, tasks) => tasks.writeState(name(dir), { ...OPEN, closed: true }),
  ],
  "one an older build saved, whose state names no task": [
    "goes",
    (dir) => write(join(dir, "state.json"), `${JSON.stringify(OPEN)}\n`),
  ],
  "one whose first save was cut before its move into place": [
    "goes",
    (dir) => write(join(dir, "state.json.next"), `${JSON.stringify(OPEN)}\n`),
  ],
  "one made for a task that never opened": [
    "goes",
    (dir, tasks) => write(join(tasks.ensure(name(dir)).sourceCards, "card.html"), "<p>Plan</p>"),
  ],
  "one whose state a power loss emptied, its temporary folder gone": [
    "goes",
    (dir, tasks) => {
      const { root, sessions, temp } = tasks.ensure(name(dir));
      write(join(sessions, "record.jsonl"), "{}\n");
      write(join(root, "state.json"), "");
      rmSync(temp, { recursive: true });
      rmSync(join(root, ".infinitary-temp"));
    },
  ],
  "one that kept an order before its first state": [
    "goes",
    (dir) =>
      write(join(dir, "orders.jsonl"), `${JSON.stringify({ orderId: "close:1", answer: {} })}\n`),
  ],
  "one holding the stops a moved first mate left": [
    "goes",
    (dir) =>
      write(
        join(dir, "stops.json"),
        JSON.stringify({
          next: 2,
          stops: [{ id: "s1", label: "A server", command: "kill 1", at: 1 }],
        }),
      ),
  ],
  "a person's folder with a state.json of its own": [
    "stays",
    (dir) => write(join(dir, "state.json"), '{"level":3,"closed":false}\n'),
  ],
  "a copy a person made of a task's folder": [
    "stays",
    (dir, tasks) => {
      const { root, sessions } = tasks.ensure("0f1e2d3c");
      write(join(sessions, "record.jsonl"), "{}\n");
      tasks.writeState("0f1e2d3c", OPEN);
      cpSync(root, dir, { recursive: true });
      rmSync(root, { recursive: true });
    },
  ],
};

const name = (dir: string) => dir.slice(dir.lastIndexOf("/") + 1);

/** A task's id, a name shaped like one, and a name no task has. */
const NAMES = ["a1b2c3d4", "my-notes", "my.notes"] as const;

describe("a folder goes only when the app can tell that it made it, or it is empty", () => {
  const all = Object.entries({ ...ANYONES, ...TASK_FOLDERS });

  it("holds for every folder under tasks/, at a computer's removal and at its home's order", async () => {
    let checked = 0;
    for (const [what, [follows, make]] of all)
      for (const named of NAMES)
        for (const way of ["the removal", "the home's order"] as const) {
          // The app makes no folder under such a name, and its home names none.
          if (named === "my.notes" && (what in TASK_FOLDERS || way === "the home's order"))
            continue;
          const dataDir = scratchDir("infinitary-foreign-tasks-");
          const tasks = new PlacedTasks(dataDir, join(dataDir, "worktrees"));
          mkdirSync(tasks.tasksDir);
          const dir = join(tasks.tasksDir, named);
          make(dir, tasks);
          const before = contents(dir);
          const said = `${way}: ${what}, named ${named}`;
          // A new run, as a restart reads the folders.
          const run = new PlacedTasks(dataDir, join(dataDir, "worktrees"));
          if (way === "the home's order") {
            expect(run.list(), said).toEqual(follows === "goes" ? [named] : []);
            // What a close and the removal after it write and delete.
            try {
              run.writeState(named, { ...OPEN, closed: true });
            } catch {
              expect(follows, said).toBe("stays");
            }
            run.applied(named, `close:${named}`, { ok: true });
            await run.remove(named);
          } else {
            const { left } = await cleanUp({ dataDir, background: null });
            expect(left, said).toEqual(follows === "goes" ? undefined : [dir]);
          }
          if (follows === "goes") expect(existsSync(dir), said).toBe(false);
          else expect(contents(dir), said).toEqual(before);
          checked += 1;
        }
    // Eight anyone's folders in five ways, ten of a task's in four.
    expect(checked).toBe(80);
  });

  it("holds for every folder at a task's start on the first mate's computer", async () => {
    const { paths, workspace } = await service({ pool: false });
    for (const [n, [what, [follows, make]]] of Object.entries(ANYONES).entries()) {
      const task = `5e6f7a${n}0`;
      const dir = join(paths.worktreesDir, task);
      mkdirSync(paths.worktreesDir, { recursive: true });
      make(dir);
      const before = contents(dir);
      const started = await workspace.createTaskWorktree(task).then(
        () => "started",
        (caught: Error) => caught.message,
      );
      if (follows === "goes") expect(started, what).toBe("started");
      else {
        expect(started, what).toContain(`cannot read the work history in ${dir}.`);
        expect(contents(dir), what).toEqual(before);
      }
    }
  });
});

/** What can stand among a computer's working copies, besides `ANYONES`. */
const COPIES: Record<string, Follows> = {
  "the app's copy": "goes",
  "the app's copy from before marks, on its branch": "goes",
  "the app's copy from before marks, detached, its task open here": "goes",
  "the app's copy from before marks, detached, its task closed here": "stays",
  "the app's copy from before marks, detached, with no record of its task": "stays",
  "a person's worktree of the app's clone": "stays",
  "a person's worktree of the app's clone, its name an open task's, after the copy was moved":
    "stays",
  "a person's worktree of the app's clone, on the task's own branch, after the copy was moved":
    "stays",
  "a person's worktree of a project of their own": "stays",
  "a person's worktree of a project of their own, its name an open task's": "stays",
  "a person's clone": "stays",
};

describe("a computer's removal, over every folder among its working copies", () => {
  it.each([false, true])("holds with a copy kept for its work: %s", async (withKept) => {
    const root = scratchDir("infinitary-foreign-copies-");
    const origin = join(root, "origin.git");
    const theirs = join(root, "theirs");
    await git(root, ["init", "--quiet", "--initial-branch=main", theirs]);
    writeFileSync(join(theirs, ".gitignore"), ".env\n");
    await git(theirs, ["add", "."]);
    const me = ["-c", "user.name=Pat", "-c", "user.email=pat@example.test"];
    await git(theirs, [...me, "commit", "--quiet", "-m", "chore: start"]);
    await git(root, ["clone", "--quiet", "--bare", theirs, origin]);
    const dataDir = join(root, "work");
    mkdirSync(dataDir);
    const copies = new WorkingCopies(dataDir, { pool: false });
    const tasks = new PlacedTasks(dataDir, copies.worktreesDir);
    const put: [what: string, dir: string, follows: Follows][] = [];

    for (const [n, [what, follows]] of Object.entries(COPIES).entries()) {
      const task = `c0b1a${String(n).padStart(2, "0")}0`;
      const cwd = copies.dir(task);
      if (what.startsWith("the app's copy") || what.endsWith("was moved")) {
        await copies.prepare(task, { origin });
        if (what.includes("before marks")) {
          await git(cwd, ["update-ref", "-d", copyMarkFor(task)]);
          rmSync(join(dataDir, "copy-notes", `${task}.json`));
        }
        if (what.includes("detached")) await git(cwd, ["switch", "--quiet", "--detach"]);
      }
      if (what.includes("open")) tasks.writeState(task, OPEN);
      if (what.includes("closed")) tasks.writeState(task, { ...OPEN, closed: true });
      if (what.startsWith("a person's worktree of the app's clone")) {
        const clone = join(dataDir, "repos", readdirSync(join(dataDir, "repos"))[0] ?? "");
        const on = what.includes("on the task's own branch")
          ? [await git(cwd, ["branch", "--show-current"])]
          : ["--detach", "main"];
        if (what.endsWith("was moved")) {
          const moved = join(root, `moved-${n}`);
          await git(clone, ["worktree", "move", cwd, moved]);
          await git(moved, ["switch", "--quiet", "--detach"]);
        }
        await git(clone, ["worktree", "add", "--quiet", ...on.slice(0, -1), cwd, ...on.slice(-1)]);
      } else if (what.startsWith("a person's worktree"))
        await git(theirs, ["worktree", "add", "--quiet", "-b", `my/${n}`, cwd]);
      else if (what === "a person's clone") await git(root, ["clone", "--quiet", origin, cwd]);
      // Git lists no ignored file as work, so only whose the folder is can keep it.
      writeFileSync(join(cwd, ".env"), "KEY=1\n");
      put.push([what, cwd, follows]);
    }
    for (const [n, [what, [follows, make]]] of Object.entries(ANYONES).entries())
      for (const named of [`d1c2b${n}00`, `my.${n}`]) {
        const dir = join(copies.worktreesDir, named);
        make(dir);
        put.push([`${what}, named ${named}`, dir, follows]);
      }
    const busy = withKept ? (await copies.prepare("e2d3c400", { origin })).dir : undefined;
    if (busy) writeFileSync(join(busy, "notes.md"), "unmerged\n");
    const before = new Map(put.map(([, dir]) => [dir, contents(dir)]));
    const staying = put.filter(([, , follows]) => follows === "stays").map(([, dir]) => dir);

    // The second removal has no task's record to ask any more.
    for (const time of ["first", "second"]) {
      const { kept, left, needed } = await cleanUp({ dataDir, background: null });
      for (const [what, dir, follows] of put)
        if (follows === "goes") expect(existsSync(dir), `${time}: ${what}`).toBe(false);
        else expect(contents(dir), `${time}: ${what}`).toEqual(before.get(dir));
      expect(left?.toSorted(), time).toEqual(staying.toSorted());
      expect(kept, time).toEqual(busy ? [busy] : []);
      expect(needed, time).toEqual([join(dataDir, "repos")]);
    }
    // A worktree left there still reads, so its clone stayed with it.
    for (const [what, dir] of put)
      if (what.startsWith("a person's worktree"))
        expect(await git(dir, ["status", "--porcelain"]), what).toBe("");
  });
});

/** What can stand at the place of a task's copy that is there no more, and whether it needs the app's clone. */
const PLACES: Record<string, (dir: string, clone: string, origin: string) => unknown> = {
  "no folder": () => {},
  "an empty folder": (dir) => mkdirSync(dir),
  "a person's notes": (dir) => write(join(dir, "plan.txt"), "typed by hand\n"),
  "a person's clone": (dir, _clone, origin) =>
    git(dirname(origin), ["clone", "--quiet", origin, dir]),
  // Forced, since git may still have the task's missing copy registered at this place.
  "a person's worktree of the app's clone": (dir, clone) =>
    git(clone, ["worktree", "add", "--quiet", "--force", "--detach", dir, "main"]),
  "the task's files, their .git gone": (dir) => write(join(dir, "README.md"), "# website\n"),
};

/** Where a task's commit that never merged is, once its copy is gone. */
const WORK = ["none", "on its branch", "brought home from its own clone, off its branch"] as const;

describe("a computer's removal, over a task's commits with no copy of the task's there", () => {
  // The review of the change that began to leave a person's folder: their clone went from under it.
  it("keeps the clone that holds commits that never merged, and no other", async () => {
    const root = scratchDir("infinitary-foreign-commits-");
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    const me = ["-c", "user.name=Pat", "-c", "user.email=pat@example.test"];
    await git(root, ["init", "--quiet", "--initial-branch=main", seed]);
    await git(seed, [...me, "commit", "--quiet", "--allow-empty", "-m", "chore: start"]);
    await git(root, ["clone", "--quiet", "--bare", seed, origin]);
    let checked = 0;
    for (const [place, put] of Object.entries(PLACES))
      for (const work of WORK) {
        const said = `${place}, commits: ${work}`;
        const dataDir = join(root, `work-${checked}`);
        mkdirSync(dataDir);
        const copies = new WorkingCopies(dataDir, { pool: false });
        const { dir } = await copies.prepare("a1b2c3d4", { origin });
        const clone = join(dataDir, "repos", readdirSync(join(dataDir, "repos"))[0] ?? "");
        if (work === WORK[2]) {
          const branch = await git(dir, ["branch", "--show-current"]);
          rmSync(dir, { recursive: true });
          await makeTaskClone({ cwd: dir, taskId: "a1b2c3d4", repoDir: clone, branch });
          await markCopy(dir, "a1b2c3d4");
          await git(dir, ["switch", "--quiet", "--detach"]);
        }
        if (work !== "none")
          await git(dir, [...me, "commit", "--quiet", "--allow-empty", "-m", "feat: only here"], {
            cloneOwnSettings: true,
          });
        const commit = await git(dir, ["rev-parse", "HEAD"]);
        await syncTaskClone(dir);
        rmSync(dir, { recursive: true });
        await put(dir, clone, origin);
        for (const time of ["first", "second"]) {
          const { kept } = await cleanUp({ dataDir, background: null });
          expect(kept, `${time}: ${said}`).toEqual(work === "none" ? [] : [clone]);
        }
        if (work !== "none")
          expect(await git(clone, ["log", "-1", "--format=%s", commit]), said).toBe(
            "feat: only here",
          );
        else expect(existsSync(clone), said).toBe(place.includes("worktree"));
        checked += 1;
      }
    // Six places, each with no commits, some on the branch, and some off it.
    expect(checked).toBe(18);
  });

  it("keeps a clone whose history it cannot read, but not one an earlier removal began to delete", async () => {
    for (const begun of [false, true]) {
      const dataDir = scratchDir("infinitary-foreign-unread-");
      const clone = join(dataDir, "repos", "website");
      write(join(clone, "objects", "pack", "work.pack"), "PACK\n");
      if (begun)
        new JoinedHome(dataDir, () => {}).leave(
          { name: "MacBook Pro", reason: "removed", at: 1_000 },
          [join(dataDir, "repos")],
        );
      expect(await cleanUp({ dataDir, background: null })).toEqual(
        begun ? { kept: [] } : { kept: [clone], unreadable: [clone] },
      );
      expect(existsSync(clone)).toBe(!begun);
    }
  });
});
