import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { TerminalStepRun } from "@shared/terminalStep";
import type { TerminalOpen, TerminalStart } from "@shared/terminals";
import { getWorkDisplay } from "../helper/workDisplay";
import { personEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { withoutModulePath } from "../storage/ownerOnly";
import { onPath, terminalEnv } from "../terminalStep/opener";
import { refuseUnprintable } from "../terminalStep/wrapper";
import { spawnPty } from "./pty";
import type { Terminals } from "./terminals";

const run = promisify(execFile);

/**
 * Runs a step's command in a terminal of this service's, after the person's
 * Return (docs/terminals.md, "A step in its card"): with the account this
 * service runs as, in the step's folder, through the same login shell a
 * terminal of their own would use. The folder is checked at this moment, as
 * the wrapper checks it (`../terminalStep/wrapper.ts`).
 */
export function startStepTerminal(
  terminals: Terminals,
  open: TerminalOpen,
  environment: NodeJS.ProcessEnv = personEnv(),
): Promise<TerminalStart> {
  return terminals.start(open.run.runId, () => startShell(terminals, open, environment));
}

async function startShell(
  terminals: Terminals,
  { run: step, cols, rows }: TerminalOpen,
  environment: NodeJS.ProcessEnv,
): Promise<TerminalStart> {
  refuseUnprintable(step);
  const windows = hostPlatform() === "win32";
  const env = terminalEnv(windows ? withoutModulePath(environment) : environment, getWorkDisplay());
  const refused = await folderRefusal(step, env);
  if (refused) return { status: "not-run", ...refused };
  const shell = windows ? onPath(env)("powershell.exe") : env.SHELL || "/bin/sh";
  if (!shell) return { status: "no-terminal" };
  // i18n-exempt: the shells' own arguments
  const args = windows
    ? ["-NoLogo", "-EncodedCommand", Buffer.from(step.command, "utf16le").toString("base64")]
    : ["-l", "-c", step.command];
  try {
    await terminals.open(step.runId, { cols, rows }, (size) =>
      spawnPty({ program: shell, args, cwd: step.folder ?? homedir(), env }, size),
    );
  } catch (error) {
    console.warn(`A terminal could not start: ${(error as Error).message}`);
    return { status: "no-terminal" };
  }
  return { status: "started" };
}

async function folderRefusal(
  { folder, version }: Pick<TerminalStepRun, "folder" | "version">,
  env: NodeJS.ProcessEnv,
): Promise<
  { reason: "folder-missing" | "folder-version" | "folder-edits"; head?: string } | undefined
> {
  if (!folder) return undefined;
  const there = await stat(folder).catch(() => undefined);
  if (!there?.isDirectory()) return { reason: "folder-missing" };
  if (!version) return undefined;
  const git = async (...args: string[]) =>
    (await run("git", args, { cwd: folder, env, windowsHide: true })).stdout.trim();
  const head = await git("rev-parse", "HEAD").catch(() => "");
  if (head !== version) return { reason: "folder-version", ...(head ? { head } : {}) };
  const edits = await git("status", "--porcelain").catch(() => "unreadable");
  return edits ? { reason: "folder-edits" } : undefined;
}
