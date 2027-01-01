import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changedText } from "./shellText";

/**
 * The rule (docs/action-gate.md, "Text the shell would change"): text a crewmate writes for an app
 * command arrives as written, or its line does not run. The oracle is a real bash, and a real zsh
 * where there is one. Every text of up to four pieces stands in double quotes; each one the
 * reading lets through runs twice, once with a value behind every name, argument and command it
 * could hold and once with none, and must arrive the same both times. In single quotes each must
 * be let through and arrive character for character.
 */
const PIECES = {
  "quotes, commands and amounts": [
    ...["\\\\", '\\"', "\\$", "\\`", "'", "$", "`", "1", "a", "(", ")", "{", "}", " "],
  ],
  "the forms of a name": [
    ...["$", "${", "}", "(U)", "=", "~", "^", "+", "#", "!", ":", "a", "1", " "],
  ],
};
const SHELLS = ["/bin/bash", ...(existsSync("/bin/zsh") ? ["/bin/zsh"] : [])];
const COMMAND = "infinitary-task-axi progress --text ";

function texts(pieces: readonly string[]): string[] {
  const all = [""];
  for (let from = 0, length = 0; length < 4; length++) {
    const to = all.length;
    for (; from < to; from++) for (const piece of pieces) all.push(all[from] + piece);
  }
  return all;
}

/** What each line hands the command, with `value` behind everything the shell could fill in. */
function received(shell: string, lines: readonly string[], value: string): string[] {
  const script = [
    `infinitary-task-axi() { printf '%s\\0' "$3"; }`,
    ...(value ? ["a", "aa", "aaa", "a1"].map((name) => `${name}() { printf %s ${value}; }`) : []),
    "PATH=",
    "while IFS= read -r line; do",
    value ? `  a=${value} aa=${value} a1=${value}; set -- ${value}` : "  unset a aa a1; set --",
    `  eval "$line" 2>/dev/null || printf 'failed\\0'`,
    "done",
  ].join("\n");
  const ran = spawnSync(shell, ["-c", script], {
    input: `${lines.join("\n")}\n`,
    env: {},
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return ran.stdout.split("\0").slice(0, -1);
}

describe.skipIf(process.platform === "win32").each(SHELLS)("in %s", (shell) => {
  it.each(Object.entries(PIECES))(
    "text of %s arrives as written, or its line does not run",
    (_, pieces) => {
      const all = texts(pieces);
      const passed = all
        .map((text) => `${COMMAND}"${text}"`)
        .filter((line) => !changedText(line, "posix"));
      const one = received(shell, passed, "ONE");
      const none = received(shell, passed, "");
      expect([one.length, none.length]).toEqual([passed.length, passed.length]);
      expect(passed.filter((_, i) => one[i] !== none[i]).slice(0, 5)).toEqual([]);
      expect(passed.length).toBeGreaterThan(5_000);

      const lines = all.map((text) => `${COMMAND}'${text.replaceAll("'", "'\\''")}'`);
      expect(lines.filter((line) => changedText(line, "posix")).slice(0, 5)).toEqual([]);
      const arrived = received(shell, lines, "ONE");
      expect(all.filter((text, i) => arrived[i] !== text).slice(0, 5)).toEqual([]);
    },
    60_000,
  );
});
