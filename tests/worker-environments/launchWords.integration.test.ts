import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { windowsEnterScript } from "../../src/core/environments/enterScript";
import { sshLaunch } from "../../worker-environments/drivers/windows/hyperv.ts";
import { guestCommand } from "../../worker-environments/drivers/windows/root.ts";
import { wslLaunch } from "../../worker-environments/drivers/windows/wsl.ts";
import type { Launch, Launcher } from "../../worker-environments/lib/client.ts";
import { gitAddressThrough } from "../../worker-environments/lib/git.ts";
import { awkwardWord } from "../helpers/awkwardWords";
import { mulberry32 } from "../helpers/generatedCalls";
import { scratchDir } from "../helpers/scratchDirs";

// Formal verification (property test), intent: the standard the plan of INF-18770 asks for
// (worker-environments/README.md, "The exec face"): a command's words and variables reach it as given,
// and no command line holds a variable's value.
// Rule: whatever way a command takes into a Windows PC's Linux - WSL's program, ssh, git's own start of
// a program, or the script that stands in for bash - its words and values arrive byte for byte.
// Property, not bounded: words have no length limit. Seed 18979; 400 commands through WSL's and ssh's
// words, 60 of them through a real shell, 40 git addresses and 20 commands through the real script.
// Each varies the words' quotes, spaces, line breaks, dollars, backslashes, empties and other letters.
// Not reached: how Windows joins and splits a program's words, and Git Bash's rewriting of paths, which
// `windowsLinux.integration.test.ts` tries on a real Windows with the same made-up words.

// Integration budget (docs/test-cohorts.md): some 160 short real processes.
vi.setConfig({ testTimeout: 60_000 });

const wordsFrom = (rng: () => number, most: number) =>
  Array.from({ length: 1 + Math.floor(rng() * most) }, () => awkwardWord(rng));

const NAMES = ["PATH", "LD_PRELOAD", "TOKEN", "IFS"];
const REACHES = {
  ssh: "C:\\Program Files\\Git\\usr\\bin\\ssh.exe",
  vm: "0a1b",
  key: "C:\\keys\\one two",
};
const LAUNCHES: Record<string, (whose: "task", ...rest: Parameters<Launcher>) => Launch> = {
  wsl: (whose, ...rest) => wslLaunch("0a1b", whose, ...rest),
  hyperv: (whose, ...rest) => {
    const { words, given } = guestCommand(whose, ...rest);
    return sshLaunch(REACHES, "C:\\Windows", words, given);
  },
};

/** The words after exec.pl's name, as exec.pl itself reads them (drivers/windows/guest/exec.pl, its first lines). */
function readBack(words: readonly string[], env: Readonly<Record<string, string>>) {
  const at = words.indexOf("/workenv/exec.pl");
  const [, whose, count = "", ...rest] = words.slice(at + 1);
  const names = rest.slice(0, Number(count));
  return {
    whose,
    command: rest.slice(Number(count)),
    values: Object.fromEntries(names.map((name, index) => [name, env[`WORKENV_V_${index}`]])),
  };
}

const printsWords = `printf '%s\\0' "$@"`;
const splitWords = (said: string) => said.split("\0").slice(0, -1);

describe.skipIf(process.platform === "win32")(
  "a command on its way into a Windows PC's Linux",
  () => {
    it.each(Object.keys(LAUNCHES))("keeps its words and values: %s", (runtime) => {
      const rng = mulberry32(18979);
      const launch = LAUNCHES[runtime] as (typeof LAUNCHES)[string];
      for (let turn = 0; turn < 400; turn++) {
        const command = wordsFrom(rng, 5);
        const values = Object.fromEntries(
          NAMES.filter(() => rng() < 0.5).map((name) => [name, `secret ${awkwardWord(rng)}`]),
        );
        const { args, env } = launch("task", command, values);
        for (const value of Object.values(values)) {
          expect(
            args.some((arg) => arg.includes(value)),
            JSON.stringify(args),
          ).toBe(false);
        }
        let words = args;
        if (runtime === "hyperv") {
          // ssh gives its last word to a shell at the other end.
          const line = args.at(-1) as string;
          if (turn >= 60) continue;
          const read = line.replace(/^exec /, `set -- `);
          words = splitWords(
            execFileSync("/bin/sh", ["-c", `${read}\n${printsWords}`], { encoding: "utf8" }),
          );
        }
        expect(readBack(words, env)).toEqual({ whose: "task", command, values });
      }
    });

    it("keeps its words through git, which starts it from an address", async () => {
      const folder = scratchDir("launch git-");
      const seen = join(folder, "seen");
      // Git runs the program itself, with no shell between.
      const program = join(folder, "program");
      writeFileSync(program, `#!/bin/sh\n${printsWords} >'${seen}'\n`, { mode: 0o755 });
      const rng = mulberry32(18979);
      for (let turn = 0; turn < 40; turn++) {
        const before = wordsFrom(rng, 3).filter((word) => word !== "");
        const face = {
          open: async (): Promise<Launcher> => (command) => ({
            command: program,
            args: [...before, ...command],
            env: {},
          }),
          failure: async () => undefined,
        };
        const path = `/c/Users/a b/${turn}%s`;
        const address = await gitAddressThrough(face, "e1", path);
        spawnSync("git", ["-c", "protocol.ext.allow=always", "ls-remote", address], {
          cwd: folder,
          env: { PATH: process.env.PATH },
        });
        expect(splitWords(readFileSync(seen, "utf8")), address).toEqual([
          ...before,
          ...["git", "upload-pack", path],
        ]);
      }
    });

    it("keeps a whole script and its variables through the file that stands in for bash", async () => {
      const folder = realpathSync(scratchDir("launch enter-"));
      const cwd = join(folder, "it's a folder");
      mkdirSync(cwd);
      // What `pwd -W` is to Git Bash alone.
      const gitBash = join(folder, "git-bash");
      writeFileSync(
        gitBash,
        `pwd() { if [ "$1" = -W ]; then builtin pwd -P; else builtin pwd; fi; }\n`,
      );
      const enter = join(folder, "enter");
      // Stands for the way in: gives the command its values by their numbers, as exec.pl does.
      const inside = join(folder, "inside.mjs");
      writeFileSync(
        inside,
        `import { spawnSync } from "node:child_process";
const [, , count, ...rest] = process.argv;
const env = { PATH: process.env.PATH };
rest.slice(0, count).forEach((name, at) => { env[name] = process.env["WORKENV_V_" + at] ?? ""; });
const [command, ...args] = rest.slice(count);
process.exitCode = spawnSync(command, args, { env, stdio: "inherit" }).status;\n`,
      );
      const launcher: Launcher = (command, values) => {
        const { words, given } = guestCommand("task", command, values);
        return {
          command: process.execPath,
          args: [inside, ...words.slice(words.indexOf("task") + 1)],
          env: given,
        };
      };
      writeFileSync(enter, windowsEnterScript(launcher, ["'url.a b.insteadof=it'\\''s'"]));
      const rng = mulberry32(18979);
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          const said = awkwardWord(rng);
          const author = rng() < 0.5 ? undefined : `Ann "${awkwardWord(rng)}" O'Hara`;
          const command = `printf '%s\\0' "$PWD" "\${GIT_AUTHOR_NAME-none}" "$GIT_CONFIG_PARAMETERS" "\${INFINITARY_ENTER_COMMAND-none}" '${said.replaceAll("'", "'\\''")}'; exit 37`;
          const child = spawn("bash", [enter, "-c", command], {
            cwd,
            env: {
              PATH: process.env.PATH,
              BASH_ENV: gitBash,
              ...(author && { GIT_AUTHOR_NAME: author }),
            },
          });
          let [out, err] = ["", ""];
          child.stdout.setEncoding("utf8").on("data", (text: string) => {
            out += text;
          });
          child.stderr.setEncoding("utf8").on("data", (text: string) => {
            err += text;
          });
          const code = await new Promise((done) => child.once("close", done));
          expect({ code, err, words: splitWords(out) }, command).toEqual({
            code: 37,
            err: "",
            words: [cwd, author ?? "none", "'url.a b.insteadof=it'\\''s'", "none", said],
          });
        }),
      );
    });
  },
);
