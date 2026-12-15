import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { mulberry32, pick } from "../../../tests/helpers/generatedCalls";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { NotPlainCommand, shellCommands } from "./commandLine";

// Intent: INF-10069's approved plan, part `firstmate-commands`: the first mate has no shell and
// writes its commands as a shell line. Its rule: a line the app reads splits into the commands and
// words a shell splits it into, checked here against bash itself.

// Measured Mac run: 20,000 generated lines, the accepted ones through one bash, in 1.4 s.
vi.setConfig({ testTimeout: 15_000 });

describe("a command line read without a shell", () => {
  it("splits into the commands and words bash splits it into, or is refused", () => {
    const cwd = scratchDir("infinitary-seat-line-");
    const rng = mulberry32(0x1009_9002);
    const PIECES = [
      ..."ab \t'\"\\$`|&;<>()#\n=-",
      " f ",
      "; f ",
      " && f ",
      "'a b'",
      '"a \\" b"',
      "\\\n",
      "\"$(cat <<'EOF'\na 'b' $c\nEOF\n)\"",
    ];
    const read: { line: string; commands: string[][] }[] = [];
    let refused = 0;
    for (let i = 0; i < 20_000; i++) {
      const line = `f ${Array.from({ length: 1 + Math.floor(rng() * 8) }, () => pick(rng, PIECES)).join("")}`;
      try {
        const commands = shellCommands(line).map(({ words }) => words);
        // Only the function below may run in the shell this compares with.
        if (commands.every(([name]) => name === "f")) read.push({ line, commands });
      } catch (error) {
        if (!(error instanceof NotPlainCommand)) throw error;
        refused++;
      }
    }
    expect(read.length).toBeGreaterThan(3_000);
    expect(refused).toBeGreaterThan(3_000);
    const script = [
      "f() { printf 'f\\0'; [ $# -eq 0 ] || printf '%s\\0' \"$@\"; printf '\\1\\0'; }",
      ...read.map(({ line }) => `${line}\nprintf '\\2\\0'`),
    ].join("\n");
    const shell = spawnSync("/bin/bash", ["--norc", "-s"], {
      cwd,
      env: { PATH: "/bin" },
      input: script,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(shell.stderr).toBe("");
    const lines = shell.stdout.split("\u0002\0").slice(0, -1);
    const bash = lines.map((line) =>
      line
        .split("\u0001\0")
        .slice(0, -1)
        .map((command) => command.split("\0").slice(0, -1)),
    );
    expect(bash).toHaveLength(read.length);
    for (const [i, { line, commands }] of read.entries())
      expect(commands, JSON.stringify(line)).toEqual(bash[i]);
  });
});
