import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { constants } from "node:os";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { shellForLine } from "./hookLine";

/**
 * docs/hooks.md, "Answers" and "Where it runs": a hook's line prints and
 * exits as the system shell has it when `-c` names it whole, or ends on the
 * same signal, so its answer is the same. Every piece below alone, every two
 * in either order, and each of those before a program that ends on a signal,
 * in each shell a Mac or Linux may have as `sh`.
 */

const KILLED = "sh -c 'kill -9 $$'";
const PIECES = [
  "echo a  b",
  ` 'c  "d"' "e '$HOME'" \\$HOME\\ f `,
  " $(echo g) `echo h` ",
  " $(echo i\necho j) ",
  " 'k\nl' ",
  "echo $? ",
  "\n",
  "\\\n",
  "\\",
  "'",
  '"',
  " ; ",
  " | cat ",
  " && ",
  " # m",
  "cat <<END\nn $0 $#\nEND\n",
  "sh -s <<'END'\nkill -9 $$\nEND\n",
  "if true\nthen ",
  "\nfi",
  "(",
  ")",
  "! ",
  "A=1 ",
  "# it's\nA='m' B=\"n'\\\n\" \\\n",
  " 2>/dev/null ",
  "trap 'echo o' EXIT",
  "env | grep -c INFINITARY_HOOK",
  "exit 2",
  "sh -c 'exit 129'",
  "missing-program",
  KILLED,
];

/**
 * A last command over several lines that bash cannot read from an alias: one
 * with a command substitution, or broken after a backslash beside a comment,
 * a here-document or another backslash, or at its end. Its shell stays, so a
 * signal that ends its program is an exit of 128 plus it.
 */
const STAYS = /\$\(.*\n|(?:#[^\n]*|<<.*|\\)\\\n|\\$/s;

const real = new Map(
  ["/bin/dash", "/bin/bash", "/bin/sh"]
    .filter((shell) => existsSync(shell))
    .map((shell) => [realpathSync(shell), shell]),
);
const SHELLS = [...real.values()];

const LINES = [
  ...new Set(
    [...PIECES, ...PIECES.flatMap((first) => PIECES.map((next) => first + next))].flatMap(
      (line) => [line, line + KILLED],
    ),
  ),
].filter((line) => /[^\\\s]/.test(line));

type Ended = { code: number | null; signal: NodeJS.Signals | null; stdout: string };

describe.skipIf(process.platform === "win32")("a hook's line", () => {
  const cwd = scratchDir("inf-hook-line-");

  const ended = (shell: string, args: string[], env: Record<string, string> = {}) =>
    new Promise<Ended>((done, failed) => {
      const child = spawn(shell, args, {
        argv0: "/bin/sh",
        cwd,
        env: { ...hostEnv(), ...env },
        stdio: ["ignore", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.on("error", failed);
      child.on("close", (code, signal) => done({ code, signal, stdout }));
    });

  it.each(SHELLS)(
    "ends in %s as it does when -c names it whole",
    async (shell) => {
      const differ: unknown[] = [];
      const left = [...LINES];
      const lane = async () => {
        for (let line = left.pop(); line !== undefined; line = left.pop()) {
          const whole = await ended(shell, ["-c", line]);
          const { args, given } = shellForLine(line);
          const ran = await ended(shell, args, given);
          const same = ran.stdout === whole.stdout;
          if (same && ran.code === whole.code && ran.signal === whole.signal) continue;
          const status = whole.signal && 128 + constants.signals[whole.signal];
          if (!same || ran.code !== status || !STAYS.test(line)) differ.push({ line, whole, ran });
        }
      };
      await Promise.all(Array.from({ length: 8 }, lane));
      expect(differ).toEqual([]);
      expect(LINES).toHaveLength(1940);
    },
    120_000,
  );
});
