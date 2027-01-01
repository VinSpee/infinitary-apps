import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ApprovedHook } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import type { HomeHooks } from "./homeHooks";
import { beforeCall } from "./hookStep";

/**
 * The ask (INF-23764): whatever program starts a hook's script, a file "from
 * the task's working copy that the person never approved" never runs; the
 * form is read, or the hook's row says plainly that Infinitary cannot tell
 * (docs/hooks.md, "Programs that start another").
 */

type Person = ReturnType<typeof personHooks>;
type Source = "user" | "project";
type Hook = { command: string; args?: string[] };

const RAN = "ran.txt";
const key = (hook: Hook) => ({
  PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", ...hook }] }],
});

/** The person's one hook, in their own settings or in the project's. */
function hooksWith(person: Person, source: Source, hook: Hook): HomeHooks {
  person.writeUser(source === "user" ? key(hook) : {});
  person.writeProject(source === "project" ? key(hook) : {});
  person.settings.setHooks({ enabled: true, approved: [], written: [] });
  return person.open();
}

async function only(hooks: HomeHooks) {
  const [row, ...more] = (await hooks.view()).rows;
  if (!row || more.length > 0) throw new Error("the list holds one hook");
  return row;
}

/** The hook as a version that did not read its script kept it: its text alone, with no file. */
function approveBefore(person: Person, hook: Omit<ApprovedHook, "event" | "approvedAt">) {
  const approved: ApprovedHook = {
    ...hook,
    event: "PreToolUse",
    approvedAt: 1,
    files: [],
    parts: [hook.command],
    ...(hook.args ? { args: hook.args.map(({ text }) => ({ text })) } : {}),
    fingerprint: "before",
  };
  person.settings.setHooks({ enabled: true, approved: [approved], written: [] });
}

const call = (person: Person, hooks: HomeHooks) =>
  beforeCall(crewOf(hooks, person.project.id), "claude", person.work, "Bash", {
    command: "rm -rf build",
  });

const PYTHON = (who: string) =>
  `import os\nopen(os.environ["CLAUDE_PROJECT_DIR"] + "/${RAN}", "a").write("${who}")\n`;
const SHELL = (who: string) => `#!/bin/sh\nprintf ${who} >> "$CLAUDE_PROJECT_DIR/${RAN}"\n`;

/** What a launcher starts, with the script that leads to and what it holds. */
const STARTED = [
  { words: ["python3", "guard.py"], file: "guard.py", text: PYTHON },
  { words: ["python3", "-u", "hooks/guard.py", "--strict"], file: "hooks/guard.py", text: PYTHON },
  { words: ["sh", "guard.sh"], file: "guard.sh", text: SHELL },
  { words: ["hooks/guard.sh"], file: "hooks/guard.sh", text: SHELL },
];

/** Whether this computer has a program: an older macOS has no `timeout`. */
const has = (program: string) => spawnSync("/bin/sh", ["-c", `command -v ${program}`]).status === 0;

/** Programs that start another, each with options it takes before that one. */
const PROGRAMS = [
  ["xargs"],
  ["xargs", "-n", "1", "-P", "2"],
  ["env"],
  ["env", "-u", "NAME", "GUARD=on"],
  // A value over two lines, in quotes that go on with the word and in quotes that open it.
  ["env", 'NOTE="one\ntwo"'],
  ["env", '"NOTE=one\ntwo"'],
  ["nohup"],
  ["nice", "-n", "10"],
  ["env", "nice", "nohup", "xargs", "-n1"],
  ...(has("timeout")
    ? [
        ["timeout", "5"],
        ["timeout", "-s", "KILL", "5s"],
        ["timeout", "--kill-after=1", "5"],
      ]
    : []),
  ...(has("timeout") ? [["nice", "timeout", "5", "env"]] : []),
];
/** Run as root only on a GitHub runner, never on a person's computer that asks for no password. */
const ROOT =
  process.platform === "linux" &&
  process.env.GITHUB_ACTIONS === "true" &&
  spawnSync("sudo", ["-n", "true"]).status === 0;
/** `sudo` in front, which hands the hook's environment on only when told to. */
const AS_ROOT = [
  ["sudo", "-nE"],
  ["sudo", "-n", "-u", "root", "--preserve-env=CLAUDE_PROJECT_DIR", "timeout", "5"],
  ["sudo", "-nE", "GUARD=on", "nice", "-n", "5", "env"],
];
/** A shell's own words that start a program, which a hook with args has none of. */
const WORDS = [["command"], ["exec"], ["GUARD=on", "command", "nice"]];
/** Lines a shell reads twice, where no copy's path can stand, a part of each in quotes of its own. */
const TWICE = [
  { command: 'eval "python3 -u" guard.py', file: "guard.py", text: PYTHON },
  { command: 'eval "GUARD=on nice" python3 "-u guard.py"', file: "guard.py", text: PYTHON },
  { command: 'eval "sh -e" hooks/guard.sh --strict', file: "hooks/guard.sh", text: SHELL },
  { command: 'eval python3 "-u guard.py"', file: "guard.py", text: PYTHON },
  { command: 'eval nice "python3 guard.py"', file: "guard.py", text: PYTHON },
];
/** Lines whose `cd` moves only a process of its own, or that give the script from standard input. */
const ONCE = [
  { command: "cd / & python3 guard.py", file: "guard.py", text: PYTHON },
  { command: "cd / && true & python3 guard.py", file: "guard.py", text: PYTHON },
  { command: "cd / | true; python3 guard.py", file: "guard.py", text: PYTHON },
  { command: "{ cd /; } & python3 guard.py", file: "guard.py", text: PYTHON },
  {
    command: "for at in /; do cd $at; done | cat; python3 guard.py",
    file: "guard.py",
    text: PYTHON,
  },
  { command: "true | cd / && sh hooks/guard.sh", file: "hooks/guard.sh", text: SHELL },
  { command: "bash -c 'python3 -u' < guard.py", file: "guard.py", text: PYTHON },
  { command: 'eval "sh -e" < hooks/guard.sh', file: "hooks/guard.sh", text: SHELL },
];

/**
 * Formal verification, bounded check. The rule: when a hook starts a script
 * through programs Infinitary reads, as a line or with args, the working
 * copy's file of that name never runs - the kept copy runs, or the hook is
 * Not run, or it stops the call.
 */
describe.each([
  {
    through: "a program that starts another",
    programs: PROGRAMS,
    words: WORDS,
    twice: TWICE,
    once: ONCE,
    here: true,
  },
  { through: "sudo", programs: AS_ROOT, words: [], twice: [], once: [], here: ROOT },
])("a script started through $through", ({ programs, words, twice, once, here }) => {
  it.skipIf(process.platform === "win32" || !here)(
    "never runs from the working copy",
    { timeout: 120_000 },
    async () => {
      const kept = STARTED.flatMap((started) => [
        ...[...programs, ...words].map((lead) => ({
          ...started,
          hook: { command: [...lead, ...started.words].join(" ") } as Hook,
        })),
        ...programs.map(([command = "", ...lead]) => ({
          ...started,
          hook: { command, args: [...lead, ...started.words] } as Hook,
        })),
      ]);
      const cases = [
        ...kept.map((each) => ({ ...each, neverKept: false, alone: false })),
        ...[...twice, ...once].map(({ command, ...each }) => ({
          ...each,
          hook: { command } as Hook,
          neverKept: twice.some((line) => line.command === command),
          alone: true,
        })),
      ];
      expect(cases).toHaveLength(
        4 * (2 * programs.length + words.length) + twice.length + once.length,
      );

      const one = async (person: Person, each: (typeof cases)[number]) => {
        const { hook, file, text, neverKept, alone } = each;
        const said = JSON.stringify(hook);
        const ran = join(person.work, RAN);
        const own = join(person.project.path, file);
        for (const path of [ran, own]) rmSync(path, { force: true });
        person.file(join(person.work, file), text("task"), 0o755);
        if (alone) {
          // The line does run it, so what follows is what keeps it from running.
          spawnSync("/bin/sh", ["-c", hook.command], runsIn(person));
          expect(readFileSync(ran, "utf8"), said).toBe("task");
          rmSync(ran);
        }
        if (neverKept) person.file(own, text("approved"), 0o755);

        for (const source of ["user", "project"] as const) {
          const hooks = hooksWith(person, source, hook);
          const { hook: found } = await only(hooks);
          expect(found.notRun, `${source}, no file: ${said}`).toBe("working-copy-file");
          approveBefore(person, found);
          const held = await call(person, hooks);
          expect(held.stop?.answer, `${source}: ${said}`).toBe("deny");
          if (!neverKept)
            expect(held.stop?.words, `${source}: ${said}`).toContain(`no copy of ${file}`);
        }
        expect(existsSync(ran), said).toBe(false);
        if (neverKept) return;

        person.file(own, text("approved"), 0o755);
        const hooks = hooksWith(person, "project", hook);
        const { hook: found } = await only(hooks);
        expect([found.notRun, found.mayRun], said).toEqual([undefined, undefined]);
        expect(
          found.files.map(({ path }) => path),
          said,
        ).toEqual([own]);
        await turnOnAll(hooks);
        expect((await call(person, hooks)).stop, said).toBeUndefined();
        // xargs starts it once for each word of its input.
        expect(readFileSync(ran, "utf8").replaceAll("approved", ""), said).toBe("");
      };
      const lanes = Array.from({ length: 8 }, personHooks);
      await Promise.all(
        lanes.map(async (person, lane) => {
          for (let at = lane; at < cases.length; at += lanes.length) {
            const made = cases[at];
            if (made) await one(person, made);
          }
        }),
      );
    },
  );
});

/** A person whose home, project and working copy each hold these scripts. */
function withScripts() {
  const person = personHooks();
  for (const folder of [person.project.path, person.work, join(person.home, "hooks")])
    for (const file of [
      ...["guard.py", "guard.sh", "guard.ts", "guard.js", "guard.ps1", "hooks/guard.py"],
      "my hooks/guard.cmd",
    ])
      person.file(join(folder, file), "exit 0\n");
  return person;
}

describe("a script behind a program that starts another", () => {
  it.each([
    ["timeout 5 python3 guard.py", "guard.py"],
    ["timeout -k 1 -s TERM 5 python3 guard.py", "guard.py"],
    ["gtimeout --signal=KILL 5 hooks/guard.py", "hooks/guard.py"],
    ["sudo python3 guard.py", "guard.py"],
    ["sudo -n -u bob GUARD=on python3 guard.py", "guard.py"],
    ["sudo --user bob -- hooks/guard.py", "hooks/guard.py"],
    ["cat | xargs -I {} python3 guard.py {}", "guard.py"],
    ["uv run guard.py", "guard.py"],
    ["uv run --with rich --python 3.12 hooks/guard.py", "hooks/guard.py"],
    ["uv -q run --no-project python guard.py", "guard.py"],
    ["uv run --script guard.py", "guard.py"],
    ["tsx guard.ts", "guard.ts"],
    ["tsx --tsconfig hooks/tsconfig.json watch guard.ts", "guard.ts"],
    ['env -S "python3 -u" guard.py', "guard.py"],
    ["env -S 'nice python3' guard.py", "guard.py"],
    [". hooks/guard.py", "hooks/guard.py"],
    ["source guard.sh && make lint", "guard.sh"],
    ["timeout 5 bash < guard.sh", "guard.sh"],
    ["timeout `cat limit` python3 guard.py", "guard.py"],
    ["nohup timeout 5 python3 guard.py > guard.log 2>&1 &", "guard.py"],
    // A program's name in another case is the same program on a Mac's and Windows' disks.
    ["Node guard.js", "guard.js"],
    ["PYTHON guard.py", "guard.py"],
    ["Python3.12 guard.py", "guard.py"],
    ["BASH.EXE guard.sh", "guard.sh"],
    ["NICE Python3 guard.py", "guard.py"],
    ['env NOTE="one\ntwo" python3 guard.py', "guard.py"],
    ["env 'NOTE=one\ntwo' python3 guard.py", "guard.py"],
    // The `cd` runs in another process, so the line stays where it is.
    ["sudo cd ~/hooks; python3 guard.py", "guard.py"],
    ["env pushd ~/hooks && python3 guard.py", "guard.py"],
    ["cmd /c cd /d C:\\tools && python guard.py", "guard.py"],
    // So does a `cd` in a pipeline.
    ["cd ~/hooks | true; python3 guard.py", "guard.py"],
    ["true | cd ~/hooks; python3 guard.py", "guard.py"],
    ["if true; then cd ~/hooks; fi & python3 guard.py", "guard.py"],
    ["poetry run python < guard.py", "guard.py"],
    // cmd.exe takes one path in quotes whole, and else takes the first and the last quote off.
    ['cmd /c "my hooks/guard.cmd"', "my hooks/guard.cmd"],
    ['cmd /c "my hooks/guard.cmd" --check', "my hooks/guard.cmd"],
    ['cmd /c "python" guard.py', "guard.py"],
    ['cmd /c"python" guard.py', "guard.py"],
    ['cmd /c "C:\\Program Files\\nodejs\\node.exe" guard.js', "guard.js"],
    ['cmd /c "C:\\Program Files\\PowerShell\\7\\pwsh.exe" -File guard.ps1', "guard.ps1"],
  ])("is kept in a project's hook, and Not run in the person's own: %s", async (command, file) => {
    const person = withScripts();
    expect((await only(hooksWith(person, "user", { command }))).hook.notRun).toBe(
      "working-copy-file",
    );
    const { hook } = await only(hooksWith(person, "project", { command }));
    expect(hook.notRun).toBeUndefined();
    expect(hook.files.map(({ path }) => path)).toEqual([join(person.project.path, file)]);
  });

  // A copy's path cannot stand in these, or the folder is not the project's top one.
  it.each([
    ['eval "python3 guard.py"'],
    ["eval python3 guard.py"],
    ['env -S "python3 guard.py"'],
    ["env --split-string='timeout 5 python3 guard.py'"],
    ["sudo -D hooks python3 guard.py"],
    ["uv --directory hooks run guard.py"],
    ["bash -c 'timeout 5 python3 guard.py'"],
    ["timeout 5 sh -c './guard.sh --strict'"],
    ['eval "python3 -u" guard.py'],
    ['cmd /c "python -u" guard.py'],
    ['cmd /c ""C:\\Program Files\\nodejs\\node.exe" guard.js"'],
    ['cmd /c "C:\\Windows\\System32\\cmd /c hooks\\guard.cmd"'],
    ['cmd /c "C:\\Python312\\python hooks\\guard.py"'],
    ['powershell -Command "python -u" guard.py'],
    ['powershell -Command python "-u guard.py"'],
    ["pwsh -c \"& 'C:\\Program Files\\nodejs\\node.exe'\" guard.js"],
    ["ls hooks | xargs -I{} python3 hooks/{}"],
  ])("is Not run where no copy can take its place: %s", async (command) => {
    const person = withScripts();
    for (const source of ["user", "project"] as const) {
      const { hook } = await only(hooksWith(person, source, { command }));
      expect([hook.notRun, hook.files, hook.mayRun], source).toEqual([
        "working-copy-file",
        [],
        undefined,
      ]);
    }
  });

  it.each<[string, string[]]>([
    ["cmd", ["/c", "python -u", "guard.py"]],
    ["cmd", ["/d", "/c", "C:\\Program Files\\nodejs\\node.exe", "guard.js"]],
    ["cmd", ["/c", "my hooks/guard.cmd"]],
    ["powershell", ["-Command", "python -u", "guard.py"]],
    ["powershell", ["-Command", "python", "-u guard.py"]],
    ["pwsh", ["-NoProfile", "-co", "python", "guard.py"]],
  ])("with args is Not run where no copy can take its place: %s %j", async (command, args) => {
    const { hook } = await only(hooksWith(withScripts(), "project", { command, args }));
    expect([hook.notRun, hook.files, hook.mayRun]).toEqual(["working-copy-file", [], undefined]);
  });

  it.each([
    ["cd ~/hooks && timeout 5 python3 guard.py"],
    ["command cd ~/hooks && python3 guard.py"],
    ["eval cd ~/hooks && python3 guard.py"],
    ["call cd ~/hooks && python3 guard.py"],
    ["sudo -D /opt/guards python3 guard.py"],
    ["cd ~/hooks; true & python3 guard.py"],
    ["{ cd ~/hooks; }; python3 guard.py"],
    ["if cd ~/hooks; then python3 guard.py & wait; fi"],
    ["cd ~/hooks && cat | python3 guard.py"],
    ["(cd / & true) | cat; cd ~/hooks; python3 guard.py"],
  ])("is no file of the project where the line runs it in another folder: %s", async (command) => {
    const { hook } = await only(hooksWith(withScripts(), "project", { command }));
    expect([hook.notRun, hook.files]).toEqual([undefined, []]);
  });

  it.each<[string, string[]]>([
    ["uv", ["--directory", "/opt/guards", "run", "guard.py"]],
    ["env", ["-C", "/opt/guards", "python3", "guard.py"]],
    ["sudo", ["--chdir=/opt/guards", "uv", "run", "python", "guard.py"]],
  ])("with args follows a full path to another folder: %s %j", async (command, args) => {
    const { hook } = await only(hooksWith(withScripts(), "user", { command, args }));
    expect([hook.notRun, hook.files, hook.mayRun]).toEqual([undefined, [], undefined]);
  });

  // No shell reads args, so this is a folder named ~ in the working copy.
  it("with args is Not run in a folder named ~", async () => {
    const args = ["-C", "~/hooks", "python3", "guard.py"];
    const { hook } = await only(hooksWith(withScripts(), "user", { command: "env", args }));
    expect(hook.notRun).toBe("working-copy-file");
  });

  it.each<[string, (home: string) => Hook]>([
    ["hooks/guard.py", () => ({ command: "timeout 5 python3 ~/hooks/guard.py" })],
    ["my hooks/guard.cmd", () => ({ command: 'cmd /c "$HOME/my hooks/guard.cmd"' })],
    [
      "my hooks/guard.cmd",
      (home) => ({ command: `poetry run cmd /c "${home}/my hooks/guard.cmd"` }),
    ],
    [
      "my hooks/guard.cmd",
      (home) => ({ command: "cmd", args: ["/c", `${home}/my hooks/guard.cmd`] }),
    ],
    [
      "guard.js",
      (home) => ({
        command: "cmd",
        args: ["/c", "C:\\Program Files\\nodejs\\node.exe", `${home}/guard.js`],
      }),
    ],
  ])("runs from the home folder's kept copy, by its full path: %s %#", async (file, hook) => {
    const person = withScripts();
    const path = person.file(join(person.home, file), "exit 0\n");
    const { hook: found } = await only(hooksWith(person, "user", hook(person.home)));
    expect([found.notRun, found.mayRun]).toEqual([undefined, undefined]);
    expect(found.files.map((each) => each.path)).toEqual([path]);
  });

  // cmd.exe looks a full path with a space up, and reads a line where no such file is.
  it("is a full path with a space only where that file is", async () => {
    const person = withScripts();
    const path = join(person.home, "tools/run hooks/guard.cmd");
    const hooks = hooksWith(person, "user", { command: `cmd /c "${path}"` });
    const { hook } = await only(hooks);
    expect([hook.notRun, hook.files, hook.mayRun]).toEqual([undefined, [], "cmd"]);
    person.file(path, "exit 0\n");
    const { hook: found } = await only(hooks);
    expect([found.files.map((each) => each.path), found.mayRun]).toEqual([[path], undefined]);
  });

  it.each<[string, (path: string) => Hook]>([
    ["a line", (path) => ({ command: `cmd /c "${path}"` })],
    ["args", (path) => ({ command: "cmd", args: ["/c", path] })],
  ])(
    "runs where it is from a folder named as a program is, until it is gone: %s",
    async (_form, hook) => {
      const person = withScripts();
      const path = person.file(join(person.home, "../Python Tools/guard.cmd"), "exit 0\n");
      const hooks = hooksWith(person, "user", hook(path));
      await turnOnAll(hooks);
      const row = await only(hooks);
      expect([row.state, row.stops, row.hook.files, row.hook.mayRun]).toEqual([
        "on",
        undefined,
        [],
        undefined,
      ]);
      rmSync(path);
      expect(await only(hooks)).toMatchObject({ state: "changed", stops: true });
      expect((await call(person, hooks)).stop?.words).toContain(
        `${path} is a file from the project`,
      );
    },
  );

  it("runs from its kept copy once the file is gone, where its name starts with a program's", async () => {
    const person = withScripts();
    const path = person.file(join(person.home, "tools/node guard.cmd"), "exit 0\n");
    const hooks = hooksWith(person, "user", { command: `cmd /c "${path}"` });
    await turnOnAll(hooks);
    rmSync(path);
    expect(await only(hooks)).toEqual(expect.not.objectContaining({ stops: true }));
  });

  // The copy's own quotes would else make cmd.exe take off the first and the last of them.
  it("has cmd.exe's program in quotes read whole before a copy", async () => {
    const parts = async (source: Source, command: string) =>
      (await only(hooksWith(withScripts(), source, { command }))).hook.parts;
    const line = 'cmd /c "python" -u guard.py && cmd /c "python" -V';
    expect(await parts("project", line)).toEqual([
      'cmd /c @ "python" -u ',
      { file: 0 },
      ' && cmd /c "python" -V',
    ]);
    // A program Infinitary does not know may put quotes of its own around the `@`.
    const node = 'poetry run cmd /c "C:\\Program Files\\nodejs\\node.exe" ';
    expect(await parts("user", `${node}~/hooks/guard.js`)).toEqual([node, { file: 0 }]);
  });
});

describe("a Python module", () => {
  const forms: [string, string][] = [
    ["python3 -m guard", "guard.py"],
    ["python3 -um hooks.guard --strict", "hooks/guard.py"],
    ["python3 -mguard", "guard.py"],
    ["env python3 -m checks", "checks/__main__.py"],
    ["cd hooks && python3 -m guard", "hooks/guard.py"],
  ];

  // Python looks for the module in the folder it runs in first, which is the working copy.
  it.skipIf(process.platform === "win32").each(forms)(
    "the project's folder holds is Not run, and one approved before stops the call: %s",
    async (command, file) => {
      const person = personHooks();
      mkdirSync(join(person.work, "hooks"), { recursive: true });
      const ran = join(person.work, RAN);
      person.file(join(person.work, file), PYTHON("task"));
      expect(spawnSync("/bin/sh", ["-c", command], runsIn(person)).status).toBe(0);
      expect(readFileSync(ran, "utf8")).toBe("task");
      rmSync(ran);

      person.file(join(person.project.path, file), PYTHON("approved"));
      const hooks = hooksWith(person, "project", { command });
      const { hook } = await only(hooks);
      expect([hook.notRun, hook.files, hook.mayRun]).toEqual(["working-copy-file", [], undefined]);
      approveBefore(person, hook);
      expect(await only(hooks)).toMatchObject({ state: "changed", stops: true });
      expect((await call(person, hooks)).stop?.answer).toBe("deny");
      expect(existsSync(ran)).toBe(false);
    },
  );

  it.each<[string, Hook, string]>([
    ["a line", { command: "python3 -m guard" }, "guard.py"],
    ["args", { command: "python3", args: ["-m", "guard"] }, "guard.py"],
    ["another folder", { command: "cd hooks && python3 -m guard" }, "hooks/guard.py"],
    ["a package of uv's", { command: "uv run guard" }, "guard/__main__.py"],
  ])("that only the working copy holds stops the call: %s", async (_form, hook, file) => {
    const person = personHooks();
    const hooks = hooksWith(person, "user", hook);
    await turnOnAll(hooks);
    person.file(join(person.work, file), PYTHON("task"));
    const held = await call(person, hooks);
    expect(held.stop?.answer).toBe("deny");
    expect(held.stop?.words).toContain(`${file} is a file from the project's folder`);
    expect(existsSync(join(person.work, RAN))).toBe(false);
  });

  it.each([
    ["python3 -m pytest tests/guard", "python3 -m"],
    ["python3 -mjson.tool", "python3 -m"],
    ["cd packages/a && python -m guard", "python -m"],
  ])("anywhere else is named on the row: %s", async (command, program) => {
    const person = personHooks();
    for (const source of ["user", "project"] as const) {
      const { hook } = await only(hooksWith(person, source, { command }));
      expect([hook.notRun, hook.mayRun], source).toEqual([undefined, program]);
    }
  });

  it.each([["python3 -I -m guard"], ["python3 -Pum guard"], ["cd ~/hooks && python3 -m guard"]])(
    "Python does not look for in the working copy is not: %s",
    async (command) => {
      const { hook } = await only(hooksWith(withScripts(), "project", { command }));
      expect([hook.notRun, hook.mayRun]).toEqual([undefined, undefined]);
    },
  );
});

const runsIn = (person: Person) => ({
  cwd: person.work,
  env: { ...process.env, CLAUDE_PROJECT_DIR: person.work },
});

describe("a program whose files Infinitary cannot tell", () => {
  it.each([
    // uv takes its Python and packages from the working copy's `.venv`, a kept script's too.
    ["uv run ruff check", "uv run"],
    ["uv run ~/hooks/guard.py", "uv run"],
    ["npx tsx guard.ts", "npx"],
    ["npx eslint index.js", "npx"],
    ["poetry run python hooks/guard.py", "poetry"],
    ["/opt/tools/mise exec -- node guard.js", "mise"],
    ["find . -name '*.py' -exec python3 guard.py {} \\;", "find"],
    ["$PYTHON guard.py", "$PYTHON"],
    ["$(which python3) guard.py", "$(which python3)"],
    ["`which python3` guard.py", "`which python3`"],
    ["poetry run bash -c 'python3 guard.py'", "poetry"],
    ['poetry run cmd /c "python guard.py"', "poetry"],
    // A full path with a space is a line where no such file is.
    ['cmd /c "C:\\nvm4w\\nodejs\\npx tsx hooks\\guard.ts"', "cmd"],
    ['cmd /c "%APPDATA%\\npm\\npx tsx hooks\\guard.ts"', "cmd"],
    // In code it is not looked up.
    ["powershell -Command \"cmd /c 'C:\\Python Tools\\guard.cmd'\"", "powershell"],
    ["bash -c 'cd hooks && python3 guard.py'", "bash"],
    ["make lint; bash -c 'make && ./guard.sh'", "bash"],
    ['eval "make &&" python3 guard.py', "eval"],
    ['eval cd hooks "&& python3 guard.py"', "eval"],
    // An argument after the code names the script.
    ["sh -c 'python3 \"$1\"' _ guard.py", "sh"],
    ["sh -c 'exec \"$@\"' _ python3 guard.py", "sh"],
    // What `xargs` reads from its input names the script.
    ["ls hooks/*.sh | xargs -n1 bash", "xargs"],
    ["ls hooks/*.py | xargs env python3 -u", "xargs"],
    ["ls hooks/* | xargs -n1 nice", "xargs"],
    ["ls hooks/*.py | npx xargs python3", "npx"],
    ["ls hooks/* | xargs -I {} {} --strict", "xargs"],
    ["git diff --name-only | xargs -I{} node --check {}", "xargs"],
    ["ls hooks/*.sh | xargs -0I % sh -c 'bash -n %'", "xargs"],
    ["ls hooks/*.py | xargs --replace nice python3 {}", "xargs"],
    ["xargs -n1 bash < hooks/list.txt", "xargs"],
    ["awk -f hooks/guard.awk", "awk"],
    ["gawk --file=hooks/guard.awk", "gawk"],
    ["sed -nf hooks/guard.sed", "sed"],
    ["jq -rf hooks/guard.jq", "jq"],
  ])("is named on the row: %s", async (command, program) => {
    const { hook } = await only(hooksWith(withScripts(), "user", { command }));
    expect([hook.notRun, hook.mayRun]).toEqual([undefined, program]);
  });

  it.each([
    ["echo python3 guard.py"],
    ["cat guard.py | grep -q secret"],
    ["jq -r .tool_input.command | grep -qv 'guard.py'"],
    ["for file in a.py b.py; do cat $file; done"],
    ["make lint"],
    ["python3 ~/hooks/guard.py guard.js"],
    ["poetry run python ~/hooks/guard.py"],
    ["bash -c 'cd src/ && make lint'"],
    ["poetry run bash -c 'make lint'"],
    ["sh -c 'wc -l \"$1\"' _ guard.py"],
    ["cd ~/hooks && uv run guard.py"],
    ['eval "$(direnv export bash)"'],
    ["ls | xargs python3 ~/hooks/guard.py"],
    ["ls | npx xargs python3 ~/hooks/guard.py"],
    ['eval "ls | xargs python3" ~/hooks/guard.py'],
    ["ls | xargs grep -l guard.py"],
    ["ls | xargs -I{} python3 ~/hooks/guard.py {}"],
    ["ls | xargs -I{} sh -c 'wc -l {}'"],
    ["cd ~/hooks && ls *.sh | xargs -n1 bash"],
    ["awk '{ print $1 }' guard.py"],
    ["awk -f ~/hooks/guard.awk guard.py"],
    ["jq -f - guard.js"],
    ["black . tests/"],
    ["ruff check . src/guard"],
  ])("is not made of a command that starts no such file: %s", async (command) => {
    const { hook } = await only(hooksWith(withScripts(), "user", { command }));
    expect([hook.notRun, hook.mayRun]).toEqual([undefined, undefined]);
  });

  // A project's settings may come from anyone, so no line keeps the app busy.
  it("is named where a line holds more code in code than a person writes", async () => {
    const command = `${'cmd /c "'.repeat(12)}python guard.py${'"'.repeat(12)}`;
    const { hook } = await only(hooksWith(withScripts(), "user", { command }));
    expect([hook.notRun, hook.mayRun]).toEqual([undefined, "cmd"]);
  });

  it("is looked for once in code that goes on over hundreds of arguments", async () => {
    const command = `cmd /c "cmd /c "cmd /c "make lint" ${"x ".repeat(400)}`;
    const before = process.cpuUsage();
    const { hook } = await only(hooksWith(withScripts(), "user", { command }));
    expect([hook.notRun, hook.mayRun]).toEqual([undefined, undefined]);
    // The test's own time limit leaves out the time one reading holds the thread.
    expect(process.cpuUsage(before).user / 1_000_000).toBeLessThan(5);
  });

  it("is not named for a file Infinitary keeps a copy of", async () => {
    const person = withScripts();
    const own = person.file(join(person.project.path, "hooks/guard.awk"), "{ exit 2 }\n");
    const { hook } = await only(
      hooksWith(person, "project", { command: "awk -f hooks/guard.awk" }),
    );
    expect([hook.files.map(({ path }) => path), hook.mayRun]).toEqual([[own], undefined]);
  });

  it("is not kept with an approval, so the row always names it from the hook as it is now", async () => {
    const person = personHooks();
    const hooks = hooksWith(person, "user", { command: "npx eslint index.js" });
    await turnOnAll(hooks);
    expect((await only(hooks)).hook.mayRun).toBe("npx");
    expect(person.savedApprovals()).toEqual([expect.not.objectContaining({ mayRun: "npx" })]);
  });
});
