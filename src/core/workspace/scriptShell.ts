import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostPlatform } from "../platform";
import { shellQuote } from "../terminalStep/wrapper";
import { git } from "./git";

/** pnpm's words for the shell a project's scripts run in, and what removes that shell after the install. */
export type ScriptShell = { args: string[]; done: () => Promise<void> };

/**
 * The shell an install's scripts run in, so that each starts with an empty
 * input. An empty input to pnpm itself is not enough: pnpm 9 to 11 give a
 * script a pipe of their own that never ends, such as in any project with a
 * pnpm-workspace.yaml, and a script that waits for an answer holds the install
 * to its limit (#2875). No setting closes that pipe, but `script-shell` names
 * the shell that reads it. `configured` runs pnpm with the words it is given
 * and answers what pnpm printed: the shell set there, which still runs each
 * script, or "undefined". pnpm 12 closes the input itself and ignores the word.
 *
 * It lies in the copy's own Git folder: one install a copy, on a disk that
 * runs programs, which a temporary folder may not, and never in the tree.
 * Windows takes only an .exe there, so its installs, like one outside Git,
 * keep the limit alone.
 */
export async function scriptShell(
  cwd: string,
  configured: (words: string[]) => Promise<string>,
  platform: string = hostPlatform(),
): Promise<ScriptShell> {
  const none = { args: [], done: async () => {} };
  if (platform === "win32") return none;
  const gitDir = await git(cwd, ["rev-parse", "--absolute-git-dir"]).catch(() => null);
  if (!gitDir) return none;
  // pnpm 11 writes a project's missing configDependencies into its lockfile while it answers, unless frozen.
  const said = await configured(["config", "get", "script-shell", "--config.frozen-lockfile=true"]);
  // The answer is the last line: pnpm prints messages of its own before it, such as those dependencies' install.
  const own = said.trim().split("\n").at(-1) ?? "";
  const shell = own === "" || own === "undefined" ? "sh" : own;
  const file = join(gitDir, "infinitary-script-shell");
  // i18n-exempt: a program for the shell, which no one reads
  await writeFile(file, `#!/bin/sh\nexec ${shellQuote(shell)} "$@" </dev/null\n`);
  await chmod(file, 0o755);
  return { args: [`--config.script-shell=${file}`], done: () => rm(file, { force: true }) };
}
