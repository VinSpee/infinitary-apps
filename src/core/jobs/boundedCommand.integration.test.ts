import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { hostEnv } from "../hostEnv";
import { runBoundedCommand } from "./boundedCommand";

/**
 * The bounded runner a saved command goes through (docs/quota.md, "An
 * allowance reader"; docs/custom-api.md, "Token commands"; docs/usage.md,
 * "Headers"), whose contract says it never rejects. Real parts: Node's spawn,
 * which refuses a command holding a NUL before any process starts, and the
 * system shell.
 */
const limits = { timeLimitMs: 5_000, outputLimit: 1_024 };

describe("a saved command that cannot start", () => {
  it("ends as failed, never a rejection, with or without a caller's signal", async () => {
    await expect(runBoundedCommand("hub\0usage", limits)).resolves.toEqual({ kind: "failed" });
    await expect(
      runBoundedCommand("hub\0usage", { ...limits, signal: new AbortController().signal }),
    ).resolves.toEqual({ kind: "failed" });
  });
});

// On Windows the command is cmd.exe's own line.
describe.runIf(process.platform !== "win32")("a saved command on macOS or Linux", () => {
  const printed = async (command: string, env?: NodeJS.ProcessEnv) => {
    const ran = await runBoundedCommand(command, { ...limits, ...(env ? { env } : {}) });
    return ran.kind === "exited" ? ran.output.trim() : ran.kind;
  };

  it("starts the shell with the same line whatever the command says", async () => {
    const own = "ps -ww -o args= -p $$";
    const line = await printed(own);
    expect(line).toMatch(/sh -c eval /);
    expect(await printed(`${own}; : first-words`)).toBe(line);
    expect(await printed(`: other words | cat\n${own}`, hostEnv())).toBe(line);
  });

  it("gives what the command starts the environment it was handed, and nothing more", async () => {
    expect(await printed("env | grep -c INFINITARY_SAVED_COMMAND")).toBe("0");
    expect(await printed("env | grep ^KEPT=", hostEnv({ KEPT: "as given" }))).toBe("KEPT=as given");
  });

  // The rule: a saved command does what the shell does with it given whole.
  // Every one of these pieces alone, and every two in either order after a program's words.
  it("runs every command as the shell would run it given whole", async () => {
    const pieces = [
      "echo a  b",
      ` 'c  "d"' `,
      ` "e '$HOME'" `,
      " \\$HOME\\ f ",
      " $(echo g) ",
      " `echo h` ",
      " %s /bi* é漢 ",
      "\n",
      " ; ",
      " | cat ",
      " && ",
      " # i",
      "cat <<END\nj $0 $#\nEND\n",
      "'",
      '"',
      "\\",
      "exit 3",
      "return 4",
      "missing-program",
      "trap 'echo k' EXIT",
    ];
    const commands = pieces.flatMap((first) => [
      first,
      ...pieces.map((next) => `printf '<%s>' a${first}${next}`),
    ]);
    const wrong: unknown[] = [];
    let endedWell = 0;
    for (const command of commands) {
      const whole = spawnSync("/bin/sh", ["-c", command], {
        cwd: homedir(),
        env: hostEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const ran = await runBoundedCommand(command, limits);
      if (whole.status === 0) endedWell++;
      // A caller reads what a command printed only when it ended well, and
      // `eval` may give a line the shell cannot read another failing code.
      const same =
        ran.kind === "exited" &&
        (whole.status === 0
          ? ran.code === 0 && ran.output === whole.stdout
          : ran.code !== 0 && ran.code !== null);
      if (!same) wrong.push({ command, whole: [whole.status, whole.stdout], ran });
    }
    expect(wrong).toEqual([]);
    expect(commands).toHaveLength(420);
    expect(endedWell, "commands that end well").toBeGreaterThan(200);
  }, 60_000);
});
