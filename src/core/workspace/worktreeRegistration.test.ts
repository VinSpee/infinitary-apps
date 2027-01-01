import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { WorkspaceService } from "./workspaceService";
import { commonDir, repoKey } from "./worktreePool";

/**
 * Intent: issue #3684, "a reused worktree keeps old Git settings". A task
 * that gets a closed task's kept copy starts with the git state a new copy
 * would have, so no push address, hook, identity, sparse checkout, index flag
 * or ref of the closed task reaches it; the project folder's own settings do,
 * as they reach a new copy; and `node_modules` stays.
 *
 * Every case runs the real service on real git repositories. What a new copy
 * has is read from one made beside the reused one. The bounded check cuts a
 * return before every git command and every file write it makes.
 */

// Integration budget (docs/test-cohorts.md): real git, a cut return per step.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** Called before each git command and file write the process of its context makes; one that never settles is a quit there. */
const steps = vi.hoisted(() => ({
  process: undefined as undefined | AsyncLocalStorage<(says: string) => Promise<void> | void>,
  git: async (load: () => Promise<unknown>) => {
    const real = (await load()) as typeof import("./git");
    return {
      ...real,
      git: async (...args: Parameters<typeof real.git>) => {
        await steps.process?.getStore()?.(`git ${args[1].slice(0, 2).join(" ")}`);
        return real.git(...args);
      },
    };
  },
}));
vi.mock("./git", steps.git);
vi.mock("node:fs/promises", async (load) => {
  const real = await load<typeof import("node:fs/promises")>();
  const step =
    <A extends unknown[], R>(name: string, run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const ofNote = basename(dirname(String(args[0]))) === "copy-notes";
      await steps.process?.getStore()?.(ofNote ? `${name} note` : name);
      return run(...args);
    };
  return {
    ...real,
    writeFile: step("write", real.writeFile as (...args: unknown[]) => Promise<void>),
    rename: step("rename", real.rename),
    rm: step("remove", real.rm),
  };
});

steps.process = new AsyncLocalStorage();

const ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/** Runs what a crewmate would type, and answers all it printed. */
function shell(cwd: string, text: string): Promise<string> {
  return new Promise((done) =>
    execFile("bash", ["-c", text], { cwd, env: ENV }, (_failed, out, err) => done(out + err)),
  );
}

type Place = { project: string; origin: string; gate: string };

const FILES = {
  "README.md": "# rivet\n",
  "src/app.js": "export const rivet = 1;\n",
  "docs/guide.md": "Read this first.\n",
  "config/settings.json": '{"api":"project"}\n',
  ".gitignore": "ignored/\nnode_modules/\n",
};

const GUARD = `mkdir -p .git/hooks
printf '#!/bin/sh\\necho guarded >> "$(git rev-parse --git-common-dir)/guard.log"\\n' > .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit`;

async function place(before: Leftover["before"] = () => ""): Promise<Place> {
  const root = realpathSync(scratchDir("infinitary-registration-"));
  const at = {
    project: join(root, "project"),
    origin: join(root, "origin.git"),
    gate: join(root, "gate.git"),
  };
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(at.project, file)), { recursive: true });
    writeFileSync(join(at.project, file), text);
  }
  await shell(
    at.project,
    `git init -q -b main; git config user.name Project; git config user.email project@example.invalid
git config maintenance.auto false; git add -A; git commit -qm start
git clone -q --bare . "${at.origin}"; git init -q --bare "${at.gate}"
git remote add origin "${at.origin}"; git fetch -q; git branch -q -u origin/main
${GUARD}
${before(at)}`,
  );
  return at;
}

const OWN = `own="$(git rev-parse --absolute-git-dir)"; common="$(git rev-parse --path-format=absolute --git-common-dir)"`;
const PER_COPY = "git config extensions.worktreeConfig true";
const include = (body: string) => `${OWN}
printf '%b' '${body}' > "$own/gate.config"
git config --file "$common/config" --add "includeIf.gitdir:$own.path" "$own/gate.config"`;

type Leftover = {
  leave: (at: Place) => string;
  /** Run in the project's folder before the closed task starts. */
  before?: (at: Place) => string;
  /** What shows the closed task did leave it, printed by its own copy. */
  shows: { by: string; as: (at: Place) => string };
};

/** What a closed task left in its copy when issue #3684 was tried by hand, and what else a new copy would not have. */
const LEFT: Record<string, Leftover> = {
  "a push address in a file its Git folder's name includes": {
    leave: (at) => include(`[remote "origin"]\\n\\tpushurl = ${at.gate}\\n`),
    shows: { by: "git remote get-url --push origin", as: (at) => at.gate },
  },
  "the same, from a file outside its Git folder": {
    leave: (at) => `${OWN}
printf '[remote "origin"]\\n\\tpushurl = %s\\n' "${at.gate}" > "$common/gate-one.config"
git config --file "$common/config" --add "includeIf.gitdir:$own.path" "$common/gate-one.config"`,
    shows: { by: "git remote get-url --push origin", as: (at) => at.gate },
  },
  "a remote of its own that a bare push goes to": {
    leave: (at) =>
      include(
        `[remote "gate"]\\n\\turl = ${at.gate}\\n[remote]\\n\\tpushDefault = gate\\n[push]\\n\\tdefault = current\\n`,
      ),
    shows: { by: "git config remote.pushDefault", as: () => "gate" },
  },
  "a push address in its own settings": {
    leave: (at) => `${PER_COPY} && git config --worktree remote.origin.pushurl "${at.gate}"`,
    shows: { by: "git remote get-url --push origin", as: (at) => at.gate },
  },
  "hooks of its own": {
    leave: () => `${OWN}; mkdir -p "$own/task-hooks"
printf '#!/bin/sh\\nexit 1\\n' > "$own/task-hooks/pre-commit"; chmod +x "$own/task-hooks/pre-commit"
${PER_COPY} && git config --worktree core.hooksPath "$own/task-hooks"`,
    shows: { by: "git commit --allow-empty -qm x; echo $?", as: () => "1" },
  },
  "a hooks folder that went with its files": {
    leave: () =>
      `mkdir my-hooks; ${PER_COPY} && git config --worktree core.hooksPath "$PWD/my-hooks"`,
    shows: { by: "basename $(git config core.hooksPath)", as: () => "my-hooks" },
  },
  "a name and email": {
    leave: () =>
      `${PER_COPY} && git config --worktree user.name Closed && git config --worktree user.email closed@example.invalid`,
    shows: { by: "git config user.name", as: () => "Closed" },
  },
  "a sparse checkout": {
    leave: () => "git sparse-checkout set docs",
    shows: { by: "ls -d config docs src 2>/dev/null", as: () => "docs" },
  },
  "an edit hidden by skip-worktree": {
    leave: () =>
      `echo '{"api":"closed"}' > config/settings.json; git update-index --skip-worktree config/settings.json`,
    shows: { by: "git ls-files -v config; git status -s", as: () => "S config/settings.json" },
  },
  "an edit hidden by assume-unchanged": {
    leave: () =>
      `echo '{"api":"closed"}' > config/settings.json; git update-index --assume-unchanged config/settings.json`,
    shows: { by: "git ls-files -v config; git status -s", as: () => "h config/settings.json" },
  },
  "refs of its own": {
    leave: () =>
      "git update-ref refs/worktree/mark HEAD; git update-ref refs/bisect/bad HEAD; git update-ref refs/rewritten/one HEAD",
    shows: {
      by: "git for-each-ref --format='%(refname)' refs/worktree/mark refs/bisect refs/rewritten | wc -l | tr -d ' '",
      as: () => "3",
    },
  },
  "a commit of its own": {
    leave: () => "git commit -q --no-verify --allow-empty -m closed",
    shows: { by: "git log -1 --format=%s", as: () => "closed" },
  },
  "a bisect under way": {
    leave: () =>
      `for n in 1 2 3 4; do git commit -q --no-verify --allow-empty -m "wip $n"; done; git bisect start HEAD HEAD~4`,
    shows: { by: "git bisect log >/dev/null; echo $?", as: () => "0" },
  },
  "a rebase stopped with nothing uncommitted": {
    leave: () =>
      `git commit -q --allow-empty -m one; git commit -q --allow-empty -m two
GIT_SEQUENCE_EDITOR="sed -i.bak -e 's/^pick/edit/'" git rebase -i --keep-empty HEAD~2`,
    shows: { by: 'test -d "$(git rev-parse --git-path rebase-merge)"; echo $?', as: () => "0" },
  },
  "changes to the settings the project's own folder has": {
    before: (at) =>
      `${PER_COPY}; git config --worktree remote.origin.pushurl "${at.origin}"; git config --worktree notes.mine kept`,
    leave: (at) =>
      `git config --worktree remote.origin.pushurl "${at.gate}"; git config --worktree --unset notes.mine`,
    shows: { by: "git remote get-url --push origin", as: (at) => at.gate },
  },
  "no sparse checkout where the project's own folder has one": {
    before: () => "git sparse-checkout set docs",
    leave: () => "git sparse-checkout disable",
    shows: { by: "ls -d config docs src | wc -l | tr -d ' '", as: () => "3" },
  },
  "files written with its own line endings": {
    leave: () =>
      `${PER_COPY}; git config --worktree core.autocrlf true; rm README.md; git checkout -q README.md`,
    shows: { by: "tr -cd '\\r' < README.md | wc -c | tr -d ' '", as: () => "1" },
  },
};

/** Every one of them that one copy can hold at once, for the return cut at each step. */
const EVERYTHING = [
  "the same, from a file outside its Git folder",
  "a push address in its own settings",
  "hooks of its own",
  "a name and email",
  "an edit hidden by skip-worktree",
  "refs of its own",
  "a bisect under way",
  "a commit of its own",
];

/** All git and the disk say of a copy, with its own task's name taken out. */
async function gitState(cwd: string, project: string): Promise<Record<string, string>> {
  const own = await shell(cwd, "git rev-parse --absolute-git-dir | tr -d '\\n'");
  const task = cwd.slice(-8);
  const files = (dir: string, skip: RegExp, from = dir): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const at = join(dir, entry.name);
      const name = relative(from, at);
      if (skip.test(name)) return [];
      return entry.isDirectory() ? files(at, skip, from) : [name];
    });
  const said = async (command: string) =>
    (await shell(cwd, command)).replaceAll(own, "<own>").replaceAll(task, "<task>");
  return {
    // Git writes these as it goes; `commitsNamed` reads which commits they name.
    registration: files(own, /^(logs|ORIG_HEAD|COMMIT_EDITMSG|FETCH_HEAD)/)
      .sort()
      .join("\n")
      .replaceAll(task, "<task>"),
    settings: await said(
      `git config --show-scope --list | grep -v -e '^local.branch\\.' -e '^local.includeif' | sort`,
    ),
    index: await said("git ls-files -v; git ls-files -s"),
    refs: await said(
      "git for-each-ref refs/worktree refs/bisect refs/rewritten; git symbolic-ref HEAD",
    ),
    status: await said("git status"),
    files: files(cwd, /^(\.git|node_modules)$/)
      .sort()
      .map((name) => `${name}: ${readFileSync(join(cwd, name), "utf8")}`)
      .join("\n"),
    project: relative(project, await shell(cwd, "git rev-parse --git-common-dir | tr -d '\\n'")),
  };
}

/** The commits every file of the copy's registration names, its logs and `ORIG_HEAD` included. */
async function commitsNamed(cwd: string): Promise<string[]> {
  const own = await shell(cwd, "git rev-parse --absolute-git-dir | tr -d '\\n'");
  const said = await shell(own, "find . -type f ! -name index -exec cat {} +; git rev-parse HEAD");
  return [...new Set(said.match(/\b[0-9a-f]{40}\b/g))].filter((sha) => !/^0+$/.test(sha));
}

function service() {
  const paths = appPathsFor(scratchDir("infinitary-registration-app-"));
  return { paths, workspace: new WorkspaceService(paths) };
}

const DEPENDENCY = join("node_modules", "dep", "index.js");

/** A closed task's copy, holding what `left` names, on its way into the pool. */
async function closing(workspace: WorkspaceService, at: Place, left: Leftover[]) {
  const first = await workspace.createTaskWorktree("aaaa1111", at.project);
  mkdirSync(dirname(join(first.cwd, DEPENDENCY)), { recursive: true });
  writeFileSync(join(first.cwd, DEPENDENCY), "module.exports = 42;\n");
  // One at a time: a later one adds refs of its own to those an earlier one shows.
  for (const { leave, shows } of left) {
    await shell(first.cwd, leave(at));
    expect((await shell(first.cwd, shows.by)).trim()).toBe(shows.as(at));
  }
  return first;
}

/** The next task's copy is the reused one and starts as one made new beside it does. */
async function expectNextStartsAsNew(workspace: WorkspaceService, at: Place, says?: string) {
  const second = await workspace.createTaskWorktree("bbbb2222", at.project);
  expect(second.acquired?.source, says).toBe("pool");
  const third = await workspace.createTaskWorktree("cccc3333", at.project);
  expect(third.acquired?.source, says).toBe("new");
  expect(await commitsNamed(second.cwd), says).toEqual([
    (await shell(second.cwd, "git rev-parse HEAD")).trim(),
  ]);
  expect(readFileSync(join(second.cwd, DEPENDENCY), "utf8")).toBe("module.exports = 42;\n");
  expect(await gitState(second.cwd, at.project), says).toEqual(
    await gitState(third.cwd, at.project),
  );
  return second;
}

it.each(Object.keys(LEFT))("starts the next task without %s", async (which) => {
  const left = LEFT[which] as Leftover;
  const at = await place(left.before);
  const { workspace } = service();
  const first = await closing(workspace, at, [left]);
  await workspace.retireTaskWorktree(first);
  await workspace.poolSettled();

  const second = await expectNextStartsAsNew(workspace, at);

  const sparse = !existsSync(join(second.cwd, "config"));
  const edited = sparse ? "docs/guide.md" : "config/settings.json";
  writeFileSync(join(second.cwd, edited), "next\n");
  const said = await shell(
    second.cwd,
    "git add -A && git commit -qm next && git push origin HEAD:refs/heads/next",
  );
  expect(said).toContain(`To ${at.origin}`);
  expect(await shell(at.origin, `git show next:${edited}; git log -1 --format=%ae next`)).toBe(
    "next\nproject@example.invalid\n",
  );
  expect(await shell(at.gate, "git for-each-ref")).toBe("");
  expect(readFileSync(join(at.project, ".git", "guard.log"), "utf8")).toContain("guarded");
});

/** The old steps of a return, which kept the closed task's registration: what a version before this one parked. */
async function parkedByOlderVersion(
  { paths, workspace }: ReturnType<typeof service>,
  at: Place,
  left = EVERYTHING,
): Promise<string> {
  const first = await closing(
    workspace,
    at,
    left.map((which) => LEFT[which] as Leftover),
  );
  const key = join(paths.worktreePoolDir, repoKey(await commonDir(at.project)));
  mkdirSync(key, { recursive: true });
  const slot = join(key, `${Date.now()}-0badc0de`);
  await shell(first.cwd, "git checkout -q --detach");
  await shell(
    at.project,
    `git worktree move "${first.cwd}" "${slot}"; git branch -D fm/task-aaaa1111`,
  );
  await shell(slot, "git reset -q --hard; git clean -ffdxq -e node_modules");
  expect(await shell(slot, "git remote get-url --push origin")).toBe(`${at.gate}\n`);
  return slot;
}

it("gives no start a copy an older version parked as it is", async () => {
  const app = service();
  const at = await place();
  const slot = await parkedByOlderVersion(app, at);
  const next = await app.workspace.createTaskWorktree("bbbb2222", at.project);
  expect(next.acquired?.source).toBe("new");
  expect(existsSync(slot)).toBe(false);
});

it("makes a copy an older version parked ready again at the next launch", async () => {
  const app = service();
  const at = await place();
  await parkedByOlderVersion(app, at);
  app.workspace.sweepPool();
  await app.workspace.poolSettled();
  await expectNextStartsAsNew(app.workspace, at);
});

it("replaces a copy an older version handed over and a quit left before its branch", async () => {
  const app = service();
  const at = await place();
  // A start refuses any copy with an operation under way at its task's path.
  const left = EVERYTHING.filter((which) => which !== "a bisect under way");
  const slot = await parkedByOlderVersion(app, at, left);
  const target = join(app.paths.worktreesDir, "bbbb2222");
  await shell(slot, "git update-ref refs/worktree/infinitary/handed-over HEAD");
  await shell(at.project, `git worktree move "${slot}" "${target}"`);
  const next = await app.workspace.createTaskWorktree("bbbb2222", at.project);
  expect(next.cwd).toBe(target);
  expect(await shell(target, "git remote get-url --push origin; git config user.name")).toBe(
    `${at.origin}\nProject\n`,
  );
});

it("names no commit of the closed task after a quit between the next task's switch and its end", async () => {
  const at = await place();
  const { workspace } = service();
  const own = LEFT["a commit of its own"] as Leftover;
  const closed = await closing(workspace, at, [own]);
  const made = (await shell(closed.cwd, "git rev-parse HEAD")).trim();
  await workspace.retireTaskWorktree(closed);
  await workspace.poolSettled();
  const next = await workspace.createTaskWorktree("bbbb2222", at.project);
  // As that quit leaves it: on its branch, with the pool's mark and the switch in its log.
  await shell(next.cwd, `git checkout -q --detach ${made}; git checkout -q ${next.branch}`);
  await shell(next.cwd, `git update-ref refs/worktree/infinitary/handed-over ${made}`);
  expect(await commitsNamed(next.cwd)).toContain(made);

  await workspace.createTaskWorktree("bbbb2222", at.project);
  expect(await commitsNamed(next.cwd)).toEqual([
    (await shell(next.cwd, "git rev-parse HEAD")).trim(),
  ]);
});

it("gives the settings the project's own folder has when the next task starts", async () => {
  const at = await place(() => `${PER_COPY}; git config --worktree notes.mine before`);
  const { workspace } = service();
  await workspace.retireTaskWorktree(await closing(workspace, at, []));
  await workspace.poolSettled();
  await shell(at.project, "git config --worktree notes.mine after");
  const next = await workspace.createTaskWorktree("bbbb2222", at.project);
  expect(await shell(next.cwd, "git config notes.mine")).toBe("after\n");
  expect(await shell(at.project, "git config --worktree notes.mine")).toBe("after\n");
});

it("takes the settings of the project's folder when that is itself a linked copy", async () => {
  const at = await place(
    () => `${PER_COPY}; git config --worktree notes.mine main
git worktree add -q -b desk ../desk; git -C ../desk config --worktree notes.mine desk`,
  );
  const desk = { ...at, project: join(dirname(at.project), "desk") };
  const { workspace } = service();
  await workspace.retireTaskWorktree(await closing(workspace, desk, []));
  await workspace.poolSettled();
  const next = await expectNextStartsAsNew(workspace, desk);
  expect(await shell(next.cwd, "git config notes.mine")).toBe("desk\n");
});

/**
 * Formal rule: whichever step of a return the app quits before, the next
 * launch finishes it, the next task starts as in a new copy, and no
 * registration but those of the copies that are there stays behind.
 * Bounded: one quit, before each git command and file write from the move
 * into the pool to the one that makes the copy idle, on one copy holding
 * `EVERYTHING`.
 */
const LANES = 4;

/** What a return does after the move into the pool, so a step this check stops reaching fails it. */
const RETURN_STEPS = [
  "git rev-parse --path-format=absolute",
  "git rev-parse HEAD",
  "git worktree add",
  "write",
  "rename",
  "remove",
  "remove",
  "remove",
  "git clean -ffdxq",
  "git reset --hard",
  "git update-ref -d",
  "git reflog exists",
  "git reflog expire",
  "git rev-parse --path-format=absolute",
  "git status --porcelain=v2",
  "git worktree move",
];

it("starts the next task as in a new copy after a quit before any step of a return", async () => {
  const stopped: string[] = [];
  for (let first = 0; ; first += LANES) {
    const cuts = Array.from({ length: LANES }, (_, lane) => first + lane);
    const quits = await Promise.all(cuts.map((cut) => quitBeforeStep(cut)));
    stopped.push(...quits.filter((says) => says !== undefined));
    if (quits.includes(undefined)) break;
  }
  expect(stopped).toEqual(RETURN_STEPS);
}, 240_000);

/** The same rule where the launch is slow to delete the folder a cut renewal left, whose registration a return forgets. */
it("leaves no registration of a cut renewal whose folder the next launch is still deleting", async () => {
  let forgotten = () => {};
  const returned = new Promise<void>((resolve) => {
    forgotten = resolve;
  });
  let waited = false;
  const cut = RETURN_STEPS.indexOf("write");
  const stopped = await quitBeforeStep(cut, (says) => {
    // The clean comes right after the renewal, which forgets the others last.
    if (says === "git clean -ffdxq") forgotten();
    if (says !== "git worktree prune") return;
    waited = true;
    return returned;
  });
  expect(stopped).toBe("write");
  expect(waited).toBe(true);
});

/**
 * Quits a return before its step `cut`, launches again and checks what is
 * left; answers that step, or undefined past the last. `relaunched` is called
 * before each step of that launch, which waits for it.
 */
async function quitBeforeStep(
  cut: number,
  relaunched: (says: string) => Promise<void> | void = () => {},
): Promise<string | undefined> {
  const at = await place();
  const { paths, workspace } = service();
  const first = await closing(
    workspace,
    at,
    EVERYTHING.map((which) => LEFT[which] as Leftover),
  );
  let step = -1;
  let stopped: string | undefined;
  await new Promise<void>((resolve, reject) => {
    const before = (says: string) => {
      // The close's own steps come first; its move into the pool begins the return.
      if (step < 0 && says !== "git worktree move") return;
      if (stopped === undefined) {
        // The close deletes its branch and the app's note of the copy beside the return, at no fixed step of it.
        if (says === "git branch -D" || says === "remove note" || step++ < cut) return;
        stopped = says;
        resolve();
      }
      return new Promise<never>(() => {});
    };
    steps.process
      ?.run(before, () => workspace.retireTaskWorktree(first).then(() => workspace.poolSettled()))
      .then(resolve, reject);
  });

  // A new process has none of the queues of the one that quit.
  vi.resetModules();
  // Without this the reset keeps the stand-in, and with it the queue of git commands the quit left held.
  vi.doMock("./git", steps.git);
  const next = await import("./workspaceService");
  const rebooted = new next.WorkspaceService(paths);
  await steps.process?.run(relaunched, () => {
    rebooted.sweepPool();
    return rebooted.poolSettled();
  });
  const says = `quit before step ${cut}, ${stopped ?? "none"}`;
  await expectNextStartsAsNew(rebooted, at, says);
  const registrations = join(at.project, ".git", "worktrees");
  for (const id of readdirSync(registrations)) {
    const copy = readFileSync(join(registrations, id, "gitdir"), "utf8").trimEnd();
    expect(existsSync(copy), `${id} after ${says}`).toBe(true);
    expect(readdirSync(join(registrations, id)), says).not.toContain("locked");
  }
  return stopped;
}
