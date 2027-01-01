import { exec, execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ApprovedHook } from "@shared/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import type { HomeHooks } from "./homeHooks";
import { beforeCall } from "./hookStep";
import { searchPathOnly } from "./windowsProgram";

/**
 * The ask (INF-23764): whatever program starts a hook's script, a file "from
 * the task's working copy that the person never approved" never runs. Here
 * Windows' own `call`, `cmd /c`, `start` and PowerShell start it, and an
 * interpreter named in any case (docs/hooks.md, "Paths on Windows").
 */

type Person = ReturnType<typeof personHooks>;
type Source = "user" | "project";
type Hook = { command: string; args?: string[] };

const RAN = "ran.txt";

/** A script of each kind that writes down whose it is and refuses the call. */
const TEXTS = {
  "guard.cmd": (who: string) =>
    `@echo off\r\necho ${who}>>"%CLAUDE_PROJECT_DIR%\\${RAN}"\r\nexit 2\r\n`,
  "guard.ps1": (who: string) =>
    `Add-Content -Path "$env:CLAUDE_PROJECT_DIR\\${RAN}" -Value "${who}"\r\nexit 2\r\n`,
  "guard.js": (who: string) =>
    `require("node:fs").appendFileSync(process.env.CLAUDE_PROJECT_DIR + "/${RAN}", "${who}");\nprocess.exit(2);\n`,
  "guard.py": (who: string) =>
    `import os, sys\nopen(os.environ["CLAUDE_PROJECT_DIR"] + "/${RAN}", "a").write("${who}")\nsys.exit(2)\n`,
};
type Script = keyof typeof TEXTS;

type Form = {
  script: Script;
  line: (path: string) => string;
  /** The program finds a script named with no folder in the folder it runs in. */
  bare?: true;
  /** The line quotes the path, so a folder's name may hold a space. */
  quoted?: true;
  /** A copy's path cannot stand here, so the project's own hook is Not run too. */
  neverKept?: true;
};

const POWERSHELL = "powershell -NoProfile -ExecutionPolicy Bypass";
/** A program whose path holds a space, where Node's own installer puts it. */
const NODE = "C:\\Program Files\\nodejs\\node.exe";
/** Windows' own cmd.exe, named as a person may, with no `.exe`. */
const CMD = "C:\\Windows\\System32\\cmd";
const FORMS: Form[] = [
  { script: "guard.cmd", line: (path) => `call ${path}` },
  { script: "guard.cmd", line: (path) => `@CALL "${path}" --check "a b"`, quoted: true },
  { script: "guard.cmd", line: (path) => `cmd /c ${path}` },
  { script: "guard.cmd", line: (path) => `cmd.exe /d /c ${path} --check "a b"` },
  { script: "guard.cmd", line: (path) => `%ComSpec% /c call ${path} --check` },
  { script: "guard.cmd", line: (path) => `if exist README.md call ${path}` },
  { script: "guard.cmd", line: (path) => `for %i in (1) do call ${path} %i` },
  { script: "guard.ps1", line: (path) => `${POWERSHELL} -File ${path}`, bare: true },
  {
    script: "guard.ps1",
    line: (path) => `pwsh -NoProfile -f "${path}" --check`,
    bare: true,
    quoted: true,
  },
  { script: "guard.js", line: (path) => `Node.exe ${path}`, bare: true },
  { script: "guard.js", line: (path) => `cmd /c NODE "${path}"`, bare: true, quoted: true },
  { script: "guard.py", line: (path) => `PYTHON ${path}`, bare: true },
  { script: "guard.py", line: (path) => `call Python.exe -u ${path}`, bare: true },
  { script: "guard.cmd", line: (path) => `cmd /c "${path} --check"`, neverKept: true },
  // cmd.exe takes off the first and the last quote after `/s`.
  {
    script: "guard.cmd",
    line: (path) => `cmd /d /s /c ""${path}" --check"`,
    quoted: true,
    neverKept: true,
  },
  { script: "guard.cmd", line: (path) => `start "" /b /wait cmd /c ${path}`, neverKept: true },
  { script: "guard.ps1", line: (path) => `${POWERSHELL} ${path}`, neverKept: true },
  {
    script: "guard.ps1",
    line: (path) => `${POWERSHELL} -Command "& '${path}'"`,
    quoted: true,
    neverKept: true,
  },
  { script: "guard.py", line: (path) => `cmd /c "python ${path}"`, bare: true, neverKept: true },
  // Both take an option after a slash, and PowerShell 7 after two dashes.
  { script: "guard.ps1", line: (path) => `pwsh /NoProfile /File ${path}`, bare: true },
  { script: "guard.ps1", line: (path) => `pwsh --NoProfile --File ${path}`, bare: true },
  {
    script: "guard.ps1",
    line: (path) => `powershell /NoProfile /ExecutionPolicy Bypass /File ${path}`,
    bare: true,
  },
  // It finds the script before it moves to that folder.
  {
    script: "guard.ps1",
    line: (path) => `pwsh -NoProfile -WorkingDirectory C:\\Windows -File ${path}`,
    bare: true,
  },
  // That `cd` moves the cmd.exe it runs in, not the line.
  { script: "guard.py", line: (path) => `cmd /c cd /d C:\\Windows && python ${path}`, bare: true },
  // The line goes on after quotes that hold only its start.
  { script: "guard.py", line: (path) => `cmd /c "python -u" ${path}`, bare: true, neverKept: true },
  {
    script: "guard.py",
    line: (path) => `${POWERSHELL} -Command python "-u ${path}"`,
    bare: true,
    neverKept: true,
  },
  { script: "guard.js", line: (path) => `cmd /c ""${NODE}" ${path}"`, bare: true, neverKept: true },
  {
    script: "guard.py",
    line: (path) => `${POWERSHELL} -Command "python -u" ${path}`,
    bare: true,
    neverKept: true,
  },
  {
    script: "guard.js",
    line: (path) => `${POWERSHELL} -Command "& '${NODE}'" ${path}`,
    bare: true,
    neverKept: true,
  },
  // cmd.exe takes one path in quotes whole, and else takes the first and the last quote off.
  { script: "guard.cmd", line: (path) => `cmd /c "${path}"`, quoted: true },
  { script: "guard.cmd", line: (path) => `cmd /d /c "${path}" --check`, quoted: true },
  { script: "guard.py", line: (path) => `cmd /c "python" ${path}`, bare: true },
  { script: "guard.py", line: (path) => `cmd /c"python" ${path}`, bare: true },
  { script: "guard.js", line: (path) => `cmd /c "${NODE}" ${path}`, bare: true },
  // No file has that path, so its first word is the program.
  { script: "guard.cmd", line: (path) => `cmd /c "${CMD} /c ${path}"`, neverKept: true },
];
const FOLDERS = ["scripts\\", "scripts/", "%CLAUDE_PROJECT_DIR%\\scripts\\"];
const SPACED = ["my scripts\\", "%CLAUDE_PROJECT_DIR%\\my scripts\\"];

type Case = { script: Script; written: string; hook: Hook; neverKept?: true | undefined };
const LINES: Case[] = FORMS.flatMap(({ script, line, bare, quoted, neverKept }) =>
  [...FOLDERS, ...(quoted ? SPACED : []), ...(bare ? [""] : [])].map((written) => ({
    script,
    written,
    hook: { command: line(`${written}${script}`) },
    neverKept,
  })),
);
/** Hooks with args, where no copy's path can stand after cmd.exe's own option. */
const LISTED: Case[] = [
  // cmd.exe looks a path with a space up before it puts in what a variable holds.
  ...[...FOLDERS, "my scripts\\"].flatMap((written) =>
    [["/c"], ["/d", "/c"]].map((options) => ({
      script: "guard.cmd" as const,
      written,
      hook: { command: "cmd", args: [...options, `${written}guard.cmd`] },
      neverKept: true as const,
    })),
  ),
  ...[...FOLDERS, ""].map((written) => ({
    script: "guard.js" as const,
    written,
    hook: { command: "cmd", args: ["/c", NODE, `${written}guard.js`] },
    neverKept: true as const,
  })),
  ...FOLDERS.map((written) => ({
    script: "guard.cmd" as const,
    written,
    hook: { command: "cmd", args: ["/c", `${CMD} /c ${written}guard.cmd`] },
    neverKept: true as const,
  })),
];
const CASES = [...LINES, ...LISTED].map((each): [string, Case] => [
  [each.hook.command, ...(each.hook.args ?? []).map((arg) => `[${arg}]`)].join(" "),
  each,
]);

function hooksWith(person: Person, source: Source, hook: Hook): HomeHooks {
  const key = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", ...hook }] }] };
  person.writeUser(source === "user" ? key : {});
  person.writeProject(source === "project" ? key : {});
  person.settings.setHooks({ enabled: true, approved: [], written: [] });
  return person.open();
}

async function only(hooks: HomeHooks) {
  const [row, ...more] = (await hooks.view()).rows;
  if (!row || more.length > 0) throw new Error("the list holds one hook");
  return row.hook;
}

const call = (person: Person, hooks: HomeHooks) =>
  beforeCall(crewOf(hooks, person.project.id), "claude", person.work, "Bash", {
    command: "rm -rf build",
  });

/** Whose file ran since this was last asked, or nothing. */
function whose(person: Person): string {
  const ran = join(person.work, RAN);
  const who = existsSync(ran) ? readFileSync(ran, "utf8").trim() : "";
  rmSync(ran, { force: true });
  return who;
}

/** Runs a hook as Windows alone does, in the working copy, and answers whose file ran. */
async function alone(person: Person, { command, args }: Hook): Promise<string> {
  const env = searchPathOnly({ ...process.env, CLAUDE_PROJECT_DIR: person.work });
  await new Promise<void>((done) => {
    const at = { cwd: person.work, env };
    const child = args
      ? execFile(command, args, at, () => done())
      : exec(command, at, () => done());
    child.stdin?.end();
  });
  return whose(person);
}

/**
 * Formal verification, bounded check. The rule: when a hook's line starts a
 * script through one of Windows' own programs, or through an interpreter
 * named in another case, the working copy's file of that name never runs -
 * the kept copy runs, or the hook is Not run, or it stops the call.
 */
describe.runIf(process.platform === "win32")("a hook's script behind a Windows program", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is tried in every form and folder", () => {
    expect([LINES.length, LISTED.length]).toEqual([35 * 3 + 7 * 2 + 20, 15]);
  });

  it.concurrent.each(CASES)(
    "never is the working copy's file: %s",
    {
      timeout: 60_000,
    },
    async (_said, { script, written, hook, neverKept }) => {
      const person = personHooks();
      person.file(join(person.work, "README.md"), "# shop\n");
      const folder = /my scripts/.test(written) ? "my scripts" : "scripts";
      const file = written === "" ? script : join(folder, script);
      const own = person.file(join(person.project.path, file), TEXTS[script]("approved"));
      person.file(join(person.work, file), TEXTS[script]("task"));
      // The line does run it, so what follows is what keeps it from running. cmd.exe reads some
      // lines' unquoted `/` as an option, so those run nothing on their own.
      if (!written.includes("/")) expect(await alone(person, hook)).toBe("task");

      for (const source of neverKept ? (["user", "project"] as const) : (["user"] as const)) {
        const hooks = hooksWith(person, source, hook);
        const found = await only(hooks);
        expect([found.notRun, found.files], source).toEqual(["working-copy-file", []]);
        // As a version that did not read the script kept it: the text alone, with no file.
        const approved: ApprovedHook = {
          ...found,
          args: hook.args?.map((text) => ({ text })),
          event: "PreToolUse",
          approvedAt: 1,
          files: [],
          parts: [hook.command],
        };
        person.settings.setHooks({ enabled: true, approved: [approved], written: [] });
        expect((await call(person, hooks)).stop?.answer, source).toBe("deny");
        expect(whose(person), source).toBe("");
      }
      if (neverKept) return;

      const hooks = hooksWith(person, "project", hook);
      const found = await only(hooks);
      expect(found.notRun).toBeUndefined();
      expect(found.files.map(({ path }) => path)).toEqual([own]);
      await turnOnAll(hooks);
      expect((await call(person, hooks)).stop?.answer).toBe("deny");
      expect(whose(person)).toBe("approved");

      rmSync(own);
      expect((await only(hooksWith(person, "project", hook))).notRun).toBe("working-copy-file");
    },
  );

  // cmd.exe looks for a program named with no folder on the search path alone (`searchPathOnly`).
  it.each([["call guard.cmd"], ["cmd /c guard.cmd"], ["if exist README.md guard.cmd"]])(
    "leaves a program named with no folder to the search path: %s",
    async (command) => {
      const person = personHooks();
      person.file(join(person.work, "README.md"), "# shop\n");
      person.file(join(person.work, "guard.cmd"), TEXTS["guard.cmd"]("task"));
      expect(await alone(person, { command })).toBe("");
      const hooks = hooksWith(person, "user", { command });
      expect((await only(hooks)).notRun).toBeUndefined();
      await turnOnAll(hooks);
      await call(person, hooks);
      expect(whose(person)).toBe("");
    },
  );

  // `run` starts what it is given, and Infinitary does not know it.
  it("is named on the row behind a full path with a space, unless that file is there", async () => {
    const person = personHooks();
    person.file(join(person.home, "tools", "run.cmd"), "@call %*\r\n");
    person.file(join(person.work, "scripts", "guard.cmd"), TEXTS["guard.cmd"]("task"));
    const path = join(person.home, "tools", "run scripts", "guard.cmd");
    const listed = { command: "cmd", args: ["/c", path] };
    for (const hook of [{ command: `cmd /c "${path}"` }, listed]) {
      expect(await alone(person, hook)).toBe("task");
      expect((await only(hooksWith(person, "user", hook))).mayRun).toBe("cmd");
    }
    person.file(path, TEXTS["guard.cmd"]("home"));
    for (const hook of [{ command: `cmd /c "${path}"` }, listed]) {
      expect(await alone(person, hook)).toBe("home");
      const found = await only(hooksWith(person, "user", hook));
      expect([found.mayRun, found.files.map((each) => each.path)]).toEqual([undefined, [path]]);
    }
  });

  // Where it is gone, cmd.exe starts the `Python` beside that folder.
  it("runs where it is from a folder named as a program is, until it is gone", async () => {
    const person = personHooks();
    const top = join(person.home, "..");
    const path = join(top, "Python Tools", "guard.cmd");
    person.file(join(top, "Python.cmd"), "@call %*\r\n");
    person.file(join(person.work, "Tools", "guard.cmd"), TEXTS["guard.cmd"]("task"));
    for (const hook of [{ command: `cmd /c "${path}"` }, { command: "cmd", args: ["/c", path] }]) {
      person.file(path, TEXTS["guard.cmd"]("home"));
      const hooks = hooksWith(person, "user", hook);
      const found = await only(hooks);
      expect([found.notRun, found.mayRun, found.files]).toEqual([undefined, undefined, []]);
      await turnOnAll(hooks);
      expect((await call(person, hooks)).stop?.answer).toBe("deny");
      expect(whose(person)).toBe("home");
      rmSync(path);
      expect(await alone(person, hook)).toBe("task");
      expect((await only(hooks)).notRun).toBe("working-copy-file");
      expect((await call(person, hooks)).stop?.answer).toBe("deny");
      expect(whose(person)).toBe("");
    }
  });

  it("runs a script under the home folder's variable where it is", async () => {
    const person = personHooks();
    vi.stubEnv("USERPROFILE", person.home);
    person.file(join(person.home, "guard.py"), TEXTS["guard.py"]("home"));
    person.file(join(person.work, "guard.py"), TEXTS["guard.py"]("task"));
    const hooks = hooksWith(person, "user", { command: "python %USERPROFILE%\\guard.py" });
    expect((await only(hooks)).notRun).toBeUndefined();
    await turnOnAll(hooks);
    expect((await call(person, hooks)).stop?.answer).toBe("deny");
    expect(whose(person)).toBe("home");
  });

  // Each names the script by its full path, which holds a space where cmd.exe can read one.
  it.each<[string, Script, (path: string) => Hook]>([
    ["my hooks", "guard.cmd", (path) => ({ command: `cmd /c "${path}"` })],
    ["my hooks", "guard.cmd", (path) => ({ command: "cmd", args: ["/c", path] })],
    ["hooks", "guard.js", (path) => ({ command: "cmd", args: ["/c", NODE, path] })],
    ["hooks", "guard.py", (path) => ({ command: "cmd", args: ["/c", "python -u", path] })],
    [
      "hooks",
      "guard.py",
      (path) => ({ command: "powershell", args: ["-NoProfile", "-Command", "python -u", path] }),
    ],
  ])(
    "runs the kept copy of a script in the home folder's %s: %s %#",
    {
      timeout: 60_000,
    },
    async (folder, script, hook) => {
      const person = personHooks();
      const path = person.file(join(person.home, folder, script), TEXTS[script]("approved"));
      const hooks = hooksWith(person, "user", hook(path));
      const found = await only(hooks);
      expect([found.notRun, found.files.map((each) => each.path)]).toEqual([undefined, [path]]);
      await turnOnAll(hooks);
      rmSync(path);
      const { stop } = await call(person, hooks);
      expect(whose(person)).toBe("approved");
      // PowerShell ends its `-Command` with 1 where the script ended with 2, and only 2 refuses the call.
      expect(stop?.answer).toBe(hook(path).command === "powershell" ? undefined : "deny");
    },
  );
});
