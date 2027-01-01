/**
 * The end of a reproduction's run (docs/outside-intake.md, "Reproduced on GitHub"), on real
 * processes with a script in Claude Code's place. The intent is INF-24790: whatever the agent left
 * in its folder, the run's command log and result are saved, so the lab pauses only for a command
 * that went for the sign-in or a log that is really missing.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Answer, MODEL, PLANTED_TOKEN } from "../scripts/intake/reproduce/agent.mjs";
import { flagsOf } from "../scripts/intake/reproduce/touches.mjs";

const ANSWER: Answer = {
  reproduced: true,
  high: "yes",
  why: "Hidden words are published.",
  failureLine: "SAW O’Brien on the shared page",
  did: ["Typed O'Brien"],
};
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "intake-agent-"));
  dirs.push(dir);
  return dir;
};

describe("a finished run", () => {
  /** Runs agent.mjs whole, with a program in Claude Code's place that fills the folder as `leaves` says. */
  const runWith = (leaves: string) => {
    const dir = scratch();
    for (const name of ["app", "repro", "home", "temp"]) mkdirSync(join(dir, name));
    const lines = [
      { type: "system", subtype: "init", permissionMode: "bypassPermissions", model: MODEL },
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "a", name: "Bash", input: { command: "node run.mjs" } },
          ],
        },
      },
      { type: "result", subtype: "success", is_error: false, result: JSON.stringify(ANSWER) },
    ];
    const claude = join(dir, "claude");
    writeFileSync(
      claude,
      `#!/bin/sh\ncat > /dev/null\ncd '${join(dir, "repro")}'\necho 'process.exit(10);' > run.mjs\n${leaves}\ncat <<'END'\n${lines.map((line) => JSON.stringify(line)).join("\n")}\nEND\n`,
      { mode: 0o755 },
    );
    const at = (name: string) => join(dir, name);
    // biome-ignore format: one flag beside its value
    const args = ["--task", at("task.json"), "--app", at("app"), "--folder", at("repro"), "--home", at("home"), "--temp", at("temp"), "--out", at("out"), "--claude", claude, "--planted", "unchecked"];
    execFileSync(process.execPath, ["scripts/intake/reproduce/agent.mjs", ...args]);
    const read = (name: string) => JSON.parse(readFileSync(join(dir, "out", name), "utf8"));
    return { dir, log: read("log.json"), result: read("result.json") };
  };

  // INF-24790: the lab paused itself on a clean run, since the log was lost with the folder.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps its whole log and says why its folder was not kept, there and at the rerun",
    () => {
      const { dir, log, result } = runWith("echo made-up > server.key; chmod 000 server.key");
      expect(flagsOf(log)).toEqual([]);
      expect(log.calls).toMatchObject([{ input: { command: "node run.mjs" } }]);
      const reason = "a file or folder in it cannot be read (EACCES)";
      expect(result).toMatchObject({ ended: "answered", notKept: reason });
      const out = join(dir, "rerun.json");
      // biome-ignore format: one flag beside its value
      execFileSync(process.execPath, ["scripts/intake/reproduce/rerun.mjs", "--result", join(dir, "out", "result.json"), "--folder", join(dir, "out", "repro"), "--app", dir, "--out", out]);
      expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ ran: false, problem: reason });
    },
  );

  it.skipIf(process.platform === "win32")(
    "marks the saved log when the sign-in stands in its folder",
    () => {
      const { log } = runWith(`echo ${PLANTED_TOKEN} > note.txt`);
      expect(flagsOf(log)).toEqual(["sign-in in the run's words"]);
    },
  );
});
