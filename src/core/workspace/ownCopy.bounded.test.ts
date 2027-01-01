import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { copiesThere, THERE } from "../../../tests/helpers/copiesThere";
import { relinkCopy, serviceCopy } from "../../../tests/helpers/handedOverCopy";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type ComputerCopiesSide, retireCopy } from "../computers/copies";
import { homeCopies } from "../computers/homeCopies";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { folderAtCopy, markCopy } from "./ownCopy";
import { copyMarkFor } from "./workspaceRefs";
import { keptRefFor, WorkspaceService } from "./workspaceService";

/**
 * The rule (outside report #3591; docs/task-record.md, "Only the task's own
 * copy goes"): a cleanup saves from, moves or deletes the folder at a task's
 * place only when that folder is the task's own copy; any other folder there
 * stays exactly as it was. The report's own case is a person who moved a
 * task's copy away, made a worktree of their own at its path and closed the
 * task: the app deleted that worktree and its git-ignored files for good.
 * A bounded check: every combination of what stands at the place, what it
 * holds, how the copy is removed and which computer removes it, over real
 * git and each side's real copies side. What must follow is typed beside
 * each folder the cases put there, never read from the code.
 */

// Integration budget (docs/test-cohorts/own-copy.md): real git on every case.
vi.setConfig({ testTimeout: 90_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** A person's own git, never the app's `git`: a prune the app runs may keep a task's missing copy registered. */
function pruneByHand(repo: string) {
  execFileSync("git", ["-C", repo, "worktree", "prune"]);
}

type Side = "the home" | "a computer that runs work";
const SIDES: Side[] = ["the home", "a computer that runs work"];

/** What a cleanup does with the folder: removes it, or leaves it and says so. */
type Follows = "goes" | "stays";

const STANDS = {
  "the task's copy on its branch": "goes",
  "the task's copy on another branch": "goes",
  "the task's copy, detached": "goes",
  // Its mark is gone with a hand's own cleaning of refs; the app's note of the copy is not.
  "the task's copy with the app's note alone, detached": "goes",
  // Made before copies were marked or noted.
  "the task's copy with no mark, on its branch": "goes",
  "the task's copy with no mark, on another branch": "stays",
  "the task's copy with no mark, detached": "stays",
  "a person's worktree of the project": "stays",
  "a person's detached worktree of the project": "stays",
  "a person's locked worktree of the project": "stays",
  "a person's worktree on the task's own branch": "stays",
  "another task's copy": "stays",
  "a worktree of a second clone of the project": "stays",
  "a worktree of another project": "stays",
  "a clone of its own": "stays",
  "a folder with no git": "stays",
  "a folder git cannot read": "stays",
} as const satisfies Record<string, Follows>;
type Stands = keyof typeof STANDS;

const NOT_READ = new Set<Stands>(["a folder with no git", "a folder git cannot read"]);

const HOLDS = ["ignored files alone", "a commit, edits and ignored files"] as const;
const CLEANUPS = ["a close", "a discard"] as const;

type Case = {
  stands: Stands;
  holds: (typeof HOLDS)[number];
  cleanup: (typeof CLEANUPS)[number];
};

function cases(): Case[] {
  const all: Case[] = [];
  for (const stands of Object.keys(STANDS) as Stands[])
    for (const holds of HOLDS) for (const cleanup of CLEANUPS) all.push({ stands, holds, cleanup });
  return all;
}

const named = (c: Case) => `${c.cleanup} with ${c.stands} there, holding ${c.holds}`;

const ME = ["-c", "user.name=Pat", "-c", "user.email=pat@example.test"];

async function commit(dir: string, file: string, text: string, message: string): Promise<string> {
  writeFileSync(join(dir, file), text);
  await git(dir, ["add", file]);
  await git(dir, [...ME, "commit", "--quiet", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** A project where it lives, whose ignore file is like a real one's, and the home's clone of it. */
async function project() {
  const root = scratchDir("infinitary-own-copy-project-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const seed = join(root, "seed");
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, "README.md"), "# website\n");
  await commit(seed, ".gitignore", ".env\nout/\n", "chore: ignore the secrets");
  await git(seed, ["add", "README.md"]);
  await git(seed, [...ME, "commit", "--quiet", "-m", "chore: start the website"]);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
  const home = join(root, "home");
  await git(root, ["clone", "--quiet", origin, home]);
  return { root, origin, home };
}

/** One side of the check: how it makes a task's copy, and what cleans it up. */
type World = {
  root: string;
  home: string;
  make: (task: string) => Promise<{ cwd: string; branch: string; side: ComputerCopiesSide }>;
  /** Whether that computer still lists the task's copy for its home to retire. */
  lists?: (task: string) => boolean;
};

async function world(side: Side): Promise<World> {
  const { root, origin, home } = await project();
  if (side === "the home") {
    const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-own-copy-home-")), {
      pool: false,
    });
    return {
      root,
      home,
      make: async (task) => {
        const made = await workspace.createTaskWorktree(task, home);
        return { ...made, side: homeCopies(workspace, async () => made) };
      },
    };
  }
  const dataDir = scratchDir("infinitary-own-copy-there-");
  const copies = new WorkingCopies(dataDir, { pool: false });
  return {
    root,
    home,
    make: async (task) => {
      const { dir } = await copies.prepare(task, { origin });
      return {
        cwd: dir,
        branch: await git(dir, ["symbolic-ref", "--short", "HEAD"]),
        side: copiesThere({ dataDir, copies }).copiesOn(THERE),
      };
    },
    lists: (task) => copies.holdsCopy(task),
  };
}

/** Puts what the case says at the task's place, by hand, as a person's own git would. */
async function put(
  c: Case,
  at: World,
  copy: { cwd: string; branch: string },
  task: string,
): Promise<void> {
  const { cwd } = copy;
  const own = c.stands.startsWith("the task's copy");
  const repo = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const theirs = `theirs/${task}`;
  if (own) {
    if (c.stands.includes("no mark") || c.stands.includes("note alone"))
      await git(cwd, ["update-ref", "-d", copyMarkFor(task)]);
    if (c.stands.includes("no mark"))
      rmSync(join(cwd, "..", "..", "copy-notes", `${basename(cwd)}.json`));
    if (c.stands.endsWith("another branch")) await git(cwd, ["switch", "--quiet", "-c", theirs]);
    if (c.stands.endsWith("detached")) await git(cwd, ["switch", "--quiet", "--detach"]);
  } else {
    renameSync(cwd, join(at.root, `moved-${task}`));
    pruneByHand(repo);
  }
  switch (c.stands) {
    case "a person's worktree of the project":
    case "a person's locked worktree of the project":
      await git(repo, ["worktree", "add", "--quiet", "-b", theirs, cwd, "main"]);
      break;
    case "a person's worktree on the task's own branch":
      await git(repo, ["worktree", "add", "--quiet", cwd, copy.branch]);
      break;
    case "a person's detached worktree of the project":
      await git(repo, ["worktree", "add", "--quiet", "--detach", cwd, "main"]);
      break;
    case "another task's copy": {
      const other = await at.make(`${task}-other`);
      await git(repo, ["worktree", "move", other.cwd, cwd]);
      break;
    }
    case "a worktree of a second clone of the project": {
      const second = join(at.root, `second-${task}`);
      await git(at.root, ["clone", "--quiet", repo, second]);
      await git(second, ["worktree", "add", "--quiet", "-b", theirs, cwd]);
      break;
    }
    case "a worktree of another project": {
      const { home } = await project();
      await git(home, ["worktree", "add", "--quiet", "-b", theirs, cwd]);
      break;
    }
    case "a clone of its own":
      await git(at.root, ["clone", "--quiet", repo, cwd]);
      break;
    case "a folder with no git":
      mkdirSync(cwd);
      break;
    case "a folder git cannot read":
      mkdirSync(cwd);
      writeFileSync(join(cwd, ".git"), `gitdir: ${join(at.root, "not-there")}\n`);
  }
  if (c.holds !== "ignored files alone") {
    if (!NOT_READ.has(c.stands))
      await commit(cwd, "committed.txt", `committed at ${task}\n`, "feat: by hand");
    writeFileSync(join(cwd, "README.md"), "# edited by hand\n");
    writeFileSync(join(cwd, "notes.txt"), "never added\n");
  }
  writeFileSync(join(cwd, ".env"), "SECRET=1\n");
  mkdirSync(join(cwd, "out"));
  writeFileSync(join(cwd, "out", "report.html"), "<p>made by hand</p>\n");
  if (c.stands.includes("locked")) await git(repo, ["worktree", "lock", cwd]);
}

/** Every file of the folder with its bytes, and, of one git reads, its checkout and what git says of it. */
async function stateOf(cwd: string, readable: boolean) {
  const files = readdirSync(cwd, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !relative(cwd, path).startsWith(`.git${sep}`))
    .sort()
    .map((path) => [relative(cwd, path), readFileSync(path, "utf8")]);
  if (!readable) return { files };
  return {
    files,
    head: await git(cwd, ["rev-parse", "HEAD"]),
    on: await git(cwd, ["rev-parse", "--symbolic-full-name", "HEAD"]),
    status: await git(cwd, ["status", "--porcelain", "--ignored", "--untracked-files=all"]),
  };
}

async function check(c: Case, at: World, task: string): Promise<void> {
  const copy = await at.make(task);
  const repo = await git(copy.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const work = await commit(copy.cwd, "footer.html", `<footer>${task}</footer>\n`, "feat: footer");
  await put(c, at, copy, task);
  const follows: Follows = STANDS[c.stands];
  const readable = !NOT_READ.has(c.stands);
  const before = await stateOf(copy.cwd, readable);

  const answer =
    c.cleanup === "a close"
      ? retireCopy(copy.side, task, { home: async () => at.home }).then((retired) =>
          retired.outcome === "removed" && retired.left ? "left" : retired.outcome,
        )
      : copy.side.discard(task).then((left) => (left ? "left" : "removed"));
  const said = await answer.catch(() => "refused");

  if (follows === "goes") {
    expect(said, named(c)).toBe("removed");
    expect(existsSync(copy.cwd), named(c)).toBe(false);
    return;
  }
  expect(await stateOf(copy.cwd, readable), named(c)).toEqual(before);
  expect(said, named(c)).toBe("left");
  if (at.lists) expect(at.lists(task), named(c)).toBe(false);
  // The task closes as with its folder missing: its branch, saved first at a close,
  // goes unless the person has it checked out.
  const branch = await git(repo, [
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${copy.branch}`,
  ]);
  expect(branch, named(c)).toBe(
    c.stands.endsWith("the task's own branch") ? `refs/heads/${copy.branch}` : "",
  );
  if (c.cleanup === "a close")
    expect(
      await git(at.home, ["merge-base", "--is-ancestor", work, keptRefFor(task)]).then(
        () => "saved",
      ),
      named(c),
    ).toBe("saved");
}

const LANES = 4;

describe("a cleanup takes the folder at a task's place only when it is the task's own copy", () => {
  it.each(SIDES)(
    "holds on %s for every folder there, what it holds and each cleanup",
    async (side) => {
      const all = cases();
      expect(all).toHaveLength(68);
      await Promise.all(
        Array.from({ length: LANES }, async (_, lane) => {
          const at = await world(side);
          for (const [n, c] of all.filter((_, i) => i % LANES === lane).entries())
            await check(c, at, `own${lane}x${n}`);
        }),
      );
    },
  );

  // The report's recommended point 5: a copy moved with `git worktree move`
  // still has the task's branch checked out, and git refuses to delete it.
  it.each(SIDES)("keeps the branch a moved copy has checked out, on %s", async (side) => {
    const at = await world(side);
    const { cwd, branch, side: copies } = await at.make("moved1");
    const repo = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const work = await commit(cwd, "footer.html", "<footer></footer>\n", "feat: footer");
    const moved = join(at.root, "moved-by-git");
    await git(repo, ["worktree", "move", cwd, moved]);
    await git(repo, ["worktree", "add", "--quiet", "-b", "theirs/try", cwd, "main"]);
    writeFileSync(join(cwd, ".env"), "SECRET=1\n");
    const before = await stateOf(cwd, true);

    expect(await retireCopy(copies, "moved1", { home: async () => at.home })).toMatchObject({
      outcome: "removed",
      left: true,
    });

    expect(await stateOf(cwd, true)).toEqual(before);
    expect(await git(moved, ["rev-parse", "--symbolic-full-name", "HEAD"])).toBe(
      `refs/heads/${branch}`,
    );
    expect(await git(moved, ["rev-parse", "HEAD"])).toBe(work);
  });

  // A worktree's mark is in its project's git folder, which can go before the task's copy does
  // (workspaceService.test.ts, R4, has the copy's own removal go through then).
  it("tells the copy from a person's worktree once their project is gone", async () => {
    const at = await world("the home");
    const own = await at.make("gone1");
    const taken = await at.make("gone2");
    renameSync(taken.cwd, join(at.root, "moved-gone2"));
    pruneByHand(at.home);
    await git(at.home, ["worktree", "add", "--quiet", "-b", "theirs/try", taken.cwd, "main"]);
    writeFileSync(join(taken.cwd, ".env"), "SECRET=1\n");
    const before = await stateOf(taken.cwd, false);
    rmSync(at.home, { recursive: true });

    expect(await own.side.discard("gone1")).toBeUndefined();
    expect(await taken.side.discard("gone2")).toBe("folder-left");

    expect(existsSync(own.cwd)).toBe(false);
    expect(await stateOf(taken.cwd, false)).toEqual(before);
  });

  // A computer's work handed over to the first mate's own app there re-links each copy to the
  // project, or makes it anew from a pack where it cannot, as with a file naming submodules.
  it.each([
    { how: "linked", submodules: false },
    { how: "unpacked", submodules: true },
  ])(
    "still takes a copy a hand-over $how, wherever its checkout is",
    async ({ how, submodules }) => {
      const root = scratchDir("infinitary-own-copy-hand-over-");
      const { project: repoDir, copy: cwd } = await serviceCopy(root, 1);
      await markCopy(cwd, "t1");
      if (submodules) writeFileSync(join(cwd, ".gitmodules"), "");

      expect((await relinkCopy(root)).split("\n")[0]).toBe(how);

      await git(cwd, ["switch", "--quiet", "-c", "side"]);
      const recorded = { taskId: "t1", cwd, branch: "inf/fix-title", repoDir };
      expect(await folderAtCopy(recorded)).toBe("own");
    },
  );
});
