import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { HookEvent, SavedHooks } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { findWindowsGit } from "../windowsGit";
import { HomeHooks } from "./homeHooks";
import { keptCopyPath } from "./hookCommand";
import { afterCall, beforeCall, type CrewHooks } from "./hookStep";

/**
 * INF-23627: a hook whose command names a program under the home folder runs
 * that program where it is installed, so the hook runs and can stop a call,
 * while the scripts it names keep their kept copies. docs/hooks.md, "Kept
 * copies": the program runs only while it is the one the person approved,
 * and otherwise its call stops.
 *
 * The program is a real shell under a throwaway home. On Windows it is Git
 * for Windows' dash.exe with the msys-2.0.dll it loads from beside itself, as
 * python.org's python.exe loads its own DLL, so a copy of the program alone
 * cannot start. Elsewhere it is a link to the system's shell, as a version
 * manager links its programs: a Mac ends a copied system program at once.
 */

const windows = process.platform === "win32";
const work = scratchDir("inf-hook-program-work-");
const versions = scratchDir("inf-hook-program-versions-");

const gitBin = join(
  (windows ? await findWindowsGit(process.env) : undefined)?.root ?? "",
  "usr",
  "bin",
);
const shell = windows ? join(gitBin, "dash.exe") : "/bin/sh";
const libraries = windows ? [join(gitBin, "msys-2.0.dll")] : [];
/** Another working shell, as an update leaves in the program's place. */
const updated = windows ? join(gitBin, "bash.exe") : "/bin/bash";

/** Puts `source` where the hook's program is installed, in place of what was there. */
function install(source: string, program: string): void {
  rmSync(program, { force: true });
  if (windows) copyFileSync(source, program);
  else symlinkSync(source, program);
}

/** A file of these bytes to install in the program's place. */
function version(name: string, bytes: Buffer | string): string {
  const path = join(versions, name);
  writeFileSync(path, bytes, { mode: 0o755 });
  return path;
}

const GUARD = `IFS= read -r input
case "$input" in
  *'rm -rf'*) echo "no bulk deletes" >&2; exit 2 ;;
esac
exit 0
`;
const LETS_THROUGH = "exit 0\n";

type Setup = {
  /** The hooks as their settings hold them; a test edits them as the person would. */
  hooks: Record<string, unknown>;
  program: string;
  script: string;
  saved: SavedHooks;
  copies: string;
};

type Written = {
  /** The home folder, or the project's folder for its own hook, which holds the program and the script. */
  folder?: string;
  source?: "user" | "project";
  /** That folder as the command names it. */
  named?: string;
  /** The script is one of the hook's `args`, with no shell line. */
  args?: boolean;
};

/** A folder with the shell installed in it and a guard script it runs, both named by one hook. */
function setup(
  event: HookEvent,
  { folder, source = "user", named, args = false }: Written = {},
): Setup & { open: () => HomeHooks } {
  const root = scratchDir("inf-hook-program-");
  const holds = folder ?? join(root, "home");
  const program = join(holds, "Programs", "Shell", windows ? "dash.exe" : "guard-sh");
  const script = join(holds, ".claude", "hooks", "guard.sh");
  mkdirSync(dirname(program), { recursive: true });
  mkdirSync(dirname(script), { recursive: true });
  install(shell, program);
  for (const library of libraries) copyFileSync(library, join(dirname(program), basename(library)));
  writeFileSync(script, GUARD);
  const [runs, reads] = [program, script].map((path) =>
    join(named ?? holds, relative(holds, path)),
  );
  const at: Setup = {
    program,
    script,
    copies: join(root, "userData", "hooks", "files"),
    hooks: {
      [event]: [
        {
          matcher: "Bash",
          hooks: [
            args
              ? { type: "command", command: runs, args: [reads] }
              : { type: "command", command: `"${runs}" "${reads}"` },
          ],
        },
      ],
    },
    saved: { enabled: true, approved: [], written: [] },
  };
  const open = () => {
    if (source === "project")
      writeFileSync(join(holds, ".claude", "settings.json"), JSON.stringify({ hooks: at.hooks }));
    return new HomeHooks({
      saved: { get: () => at.saved, set: (next) => (at.saved = next) },
      copies: at.copies,
      home: source === "user" ? holds : join(root, "home"),
      projects: () => (source === "project" ? [{ id: "shop", name: "shop", path: holds }] : []),
      now: () => 1_000,
      resolve: async () => ({
        effective: {},
        provenance: {},
        sources:
          source === "user"
            ? [{ source: "user" as never, settings: { hooks: at.hooks } as never }]
            : [],
      }),
    });
  };
  return Object.assign(at, { open });
}

async function turnOn(hooks: HomeHooks): Promise<void> {
  const [row] = (await hooks.view()).rows;
  if (!row) throw new Error("no hook listed");
  await hooks.change({ kind: "on", id: row.hook.id, fingerprint: row.hook.fingerprint });
}

const crew = (hooks: HomeHooks): CrewHooks => ({
  runs: () => hooks.runsFor("shop"),
  context: { copies: hooks.copies(), owner: "task-1" },
  sessionId: () => "session-1",
});

/** Why a shell call was stopped, or its result failed, or undefined when it went through. */
async function stopped(hooks: HomeHooks, event: HookEvent, command: string) {
  if (event === "PreToolUse")
    return (await beforeCall(crew(hooks), "claude", work, "Bash", { command })).stop?.words;
  return (await afterCall(crew(hooks), "claude", work, "Bash", { command }, { stdout: "" })).fail
    ?.words;
}

/** The record an earlier version saved: no word that the file is a program, and a copy of it kept. */
function savedEarlier(at: Setup): void {
  at.saved = {
    ...at.saved,
    approved: at.saved.approved.map((hook) => ({
      ...hook,
      files: hook.files.map(({ program: _program, ...file }) => file),
    })),
  };
  const file = at.saved.approved[0]?.files[0];
  if (!file) throw new Error("no program saved");
  const copy = keptCopyPath(at.copies, { sha256: file.sha256, name: basename(file.path) });
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(at.program, copy);
}

const bytes = readFileSync(shell);
const longer = version("longer", Buffer.concat([bytes, Buffer.from("v2")]));
const sameSize = version(
  "same-size",
  Buffer.concat([bytes.subarray(0, -1), Buffer.from([(bytes.at(-1) ?? 0) ^ 1])]),
);
const script = version("script", `#!/bin/sh\n${LETS_THROUGH}`);

const CHANGES: [string, (program: string) => void][] = [
  ["a longer version", (program) => install(longer, program)],
  ["one of the same size", (program) => install(sameSize, program)],
  ["another working program", (program) => install(updated, program)],
  ["a script", (program) => install(script, program)],
  [
    "a folder",
    (program) => {
      rmSync(program);
      mkdirSync(program);
    },
  ],
  ["nothing", (program) => rmSync(program)],
];

const MOMENTS: HookEvent[] = ["PreToolUse", "PostToolUse"];
const RECORDS = ["turned on now", "turned on in an earlier version"] as const;

describe("a hook whose command names a program under the home folder", () => {
  for (const event of MOMENTS)
    for (const record of RECORDS) {
      it(`runs it where it is installed and can stop a call: ${event}, ${record}`, async () => {
        const at = setup(event);
        await turnOn(at.open());
        if (record !== "turned on now") savedEarlier(at);
        // The script's kept copy runs, whatever its source holds later.
        writeFileSync(at.script, LETS_THROUGH);
        const hooks = at.open();
        expect(await stopped(hooks, event, "rm -rf build")).toContain("no bulk deletes");
        expect(await stopped(hooks, event, "ls")).toBeUndefined();
      });

      it.each(CHANGES)(
        `stops every call once %s is in its place: ${event}, ${record}`,
        async (_what, change) => {
          const at = setup(event);
          await turnOn(at.open());
          if (record !== "turned on now") savedEarlier(at);
          change(at.program);
          const words = await stopped(at.open(), event, "ls");
          expect(words).toContain("it could not start");
          expect(words).toContain(at.program);
          // Turn on again records this computer's program, so it helps on no other one.
          expect(words).toContain("has to be installed at that path");
          expect((await at.open().view()).rows[0]?.stopsCalls).toBe(true);
        },
      );
    }

  it("shows an updated program as Changed, and runs it once turned on again", async () => {
    const at = setup("PreToolUse");
    const hooks = at.open();
    await turnOn(hooks);
    install(updated, at.program);
    expect((await hooks.view()).rows[0]?.state).toBe("changed");
    expect(await stopped(hooks, "PreToolUse", "ls")).toContain("it could not start");
    await turnOn(hooks);
    expect((await hooks.view()).rows[0]?.state).toBe("on");
    expect(await stopped(hooks, "PreToolUse", "rm -rf build")).toContain("no bulk deletes");
    expect(await stopped(hooks, "PreToolUse", "ls")).toBeUndefined();
  });

  // INF-23979's finding changed-program-words: the row says whether the
  // turned-on hook runs or stops its calls, whatever its source holds now.
  const SOURCES: [string, (at: Setup) => void, "changed" | "removed"][] = [
    [
      "its command names another program",
      (at) => {
        const next = join(dirname(at.program), windows ? "next.exe" : "next-sh");
        install(updated, next);
        at.hooks = {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: `"${next}" "${at.script}"` }] },
          ],
        };
      },
      "changed",
    ],
    ["the hook went", (at) => (at.hooks = {}), "removed"],
  ];
  it.each(SOURCES)("lists whether it stops its calls once %s", async (_what, edit, state) => {
    const at = setup("PreToolUse");
    const hooks = at.open();
    await turnOn(hooks);
    edit(at);
    const kept = (await hooks.view()).rows[0];
    expect(kept?.state).toBe(state);
    expect(kept?.stopsCalls).toBeUndefined();
    expect(await stopped(hooks, "PreToolUse", "ls")).toBeUndefined();
    rmSync(at.program);
    const gone = (await hooks.view()).rows[0];
    expect(gone?.state).toBe(state);
    expect(gone?.stopsCalls).toBe(true);
    expect(await stopped(hooks, "PreToolUse", "ls")).toContain("it could not start");
  });

  it("keeps and sends a copy of the script alone", async () => {
    const at = setup("PreToolUse");
    const hooks = at.open();
    await turnOn(hooks);
    const [program, script] = at.saved.approved[0]?.files ?? [];
    expect(hooks.setFiles().map((file) => file.path)).toEqual([
      `.infinitary-hooks/${script?.sha256}/guard.sh`,
    ]);
    expect(existsSync(join(at.copies, program?.sha256 ?? "none"))).toBe(false);
    expect(existsSync(join(at.copies, script?.sha256 ?? "none", "guard.sh"))).toBe(true);
  });
});

// A version manager's Node or Python is a link in the home folder to a
// program well over the 1 MiB a kept copy may be.
describe.skipIf(windows)("a hook that runs a version manager's Node", () => {
  it("runs, though the program is too large to copy", async () => {
    const at = setup("PreToolUse");
    install(process.execPath, at.program);
    writeFileSync(at.script, 'process.stderr.write("no bulk deletes"); process.exitCode = 2;\n');
    const hooks = at.open();
    await turnOn(hooks);
    expect(await stopped(hooks, "PreToolUse", "rm -rf build")).toContain("no bulk deletes");
  });
});

/** A name as it is, in small letters, in capitals, and with its accent as a letter of its own. */
const spellings = (name: string) => [
  ...new Set([name, name.toLowerCase(), name.toUpperCase(), name.normalize("NFD")]),
];
const ignoresCase = existsSync(work.toUpperCase());

/**
 * INF-23993: a hook "whose command names a file under the home folder or its
 * project's folder in another letter case [...] follows the rule docs/hooks.md,
 * Kept copies, sets for that file: a script runs from its kept copy and a
 * native program is checked before each run, and the Hooks row lists both".
 *
 * Formal verification, bounded check. The rule: however a hook's command
 * spells the home or project folder, while the disk opens that folder by it,
 * the row lists the script and the program there, only the script's approved
 * bytes run, and a changed program stops the call.
 *
 * A Mac and a Windows PC open the folder by another letter case themselves.
 * Where the disk does not, a link has the other name, and both lead to one
 * folder there too.
 */
describe("a hook whose command spells the folder another way", () => {
  const FOLDER = ["Users", "Zoé"] as const;
  const CASES = (["user", "project"] as const).flatMap((source) =>
    [false, true].flatMap((args) =>
      spellings(FOLDER[0]).flatMap((parent) =>
        spellings(FOLDER[1]).map((name) => ({ source, args, parent, name })),
      ),
    ),
  );

  it("covers every pair of spellings", () => expect(CASES).toHaveLength(2 * 2 * 3 * 4));

  const keeps = async (written: Written) => {
    const at = setup("PreToolUse", written);
    const hooks = at.open();
    const files = (await hooks.view()).rows[0]?.hook.files ?? [];
    expect(files.map(({ program, path }) => [basename(path), program])).toEqual([
      [basename(at.program), true],
      ["guard.sh", undefined],
    ]);
    await turnOn(hooks);
    writeFileSync(at.script, LETS_THROUGH);
    expect((await hooks.view()).rows[0]?.state).toBe("changed");
    expect(await stopped(hooks, "PreToolUse", "rm -rf build")).toContain("no bulk deletes");
    install(updated, at.program);
    expect((await hooks.view()).rows[0]?.stopsCalls).toBe(true);
    expect(await stopped(hooks, "PreToolUse", "ls")).toContain("it could not start");
  };

  it.each(CASES)(
    "keeps its files' rule: $source hook, args $args, $parent/$name",
    async ({ source, args, parent, name }) => {
      const root = scratchDir("inf-hook-spelling-");
      const folder = join(root, ...FOLDER);
      mkdirSync(folder, { recursive: true });
      for (const [link, target] of [
        [join(root, parent), join(root, FOLDER[0])],
        [join(root, parent, name), folder],
      ] as const)
        if (!existsSync(link)) symlinkSync(target, link, "junction");
      await keeps({ folder, source, named: join(root, parent, name), args });
    },
  );

  it.runIf(windows).each([
    [
      "the drive's letter in small",
      (path: string) => path.replace(/^./, (letter) => letter.toLowerCase()),
    ],
    ["all in small letters", (path: string) => path.toLowerCase()],
    ["all in capitals", (path: string) => path.toUpperCase()],
  ])("keeps its files' rule for a whole Windows path: %s", async (_what, spell) => {
    const folder = scratchDir("inf-hook-spelling-");
    for (const args of [false, true])
      await keeps({ folder, source: "user", named: spell(folder), args });
  });

  it.skipIf(ignoresCase)(
    "leaves out another person's folder on a disk that tells case apart",
    async () => {
      const root = scratchDir("inf-hook-spelling-");
      const [folder, named] = [join(root, "Zoé"), join(root, "zoé")];
      setup("PreToolUse", { folder: named });
      const hooks = setup("PreToolUse", { folder, named }).open();
      expect((await hooks.view()).rows[0]?.hook.files).toEqual([]);
    },
  );
});
