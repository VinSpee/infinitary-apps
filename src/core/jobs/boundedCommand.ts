import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { killTree } from "./killTree";

/**
 * How a command the person saved ended: it exited with what it printed, it
 * could not start, it ran past its time limit, it printed past its output
 * limit, or its caller gave up on it.
 */
export type BoundedOutcome =
  | { kind: "exited"; code: number | null; output: string }
  | { kind: "failed" }
  | { kind: "timeout" }
  | { kind: "too-much" }
  | { kind: "aborted" };

const SAVED_COMMAND_ENV = "INFINITARY_SAVED_COMMAND";

/**
 * The one line the system shell is given on macOS and Linux. `eval` reads the
 * command as `-c` would, and the shell fills the command in before `unset`
 * runs, so what the command starts never inherits the variable.
 */
// i18n-exempt: a shell line the app runs, never shown to a person.
const SAVED_COMMAND_LINE = `eval "unset ${SAVED_COMMAND_ENV}; $${SAVED_COMMAND_ENV}"`;

/**
 * Runs a command the person saved (a custom connection's token command, an
 * allowance reader, a reporting setup's header command) once, taking no input
 * and discarding standard error. It runs from their home folder with
 * `hostEnv()`, or with `env` in the folder the app runs in. On macOS and
 * Linux the shell takes it from its environment, through one fixed line. On
 * Windows it is the shell's own line, since `cmd.exe` expands variables once:
 * those a command names would stay as written if it came out of another.
 *
 * Its time and output are bounded: at either limit, or on `signal`,
 * everything it started is stopped - its process group, or on Windows its
 * whole tree through taskkill, since killing cmd.exe alone leaves the program
 * it started running - and the run ends then, even while a program that left
 * the group still holds the output open. It never rejects.
 */
export function runBoundedCommand(
  command: string,
  limits: {
    timeLimitMs: number;
    outputLimit: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
  },
): Promise<BoundedOutcome> {
  return new Promise((settle) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Declared before `done`, which removes it, since a spawn that throws
    // settles before anything else here runs.
    let aborted = () => {};
    const done = (outcome: BoundedOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener("abort", aborted);
      settle(outcome);
    };
    const windows = hostPlatform() === "win32";
    let child: ReturnType<typeof spawn>;
    try {
      const env = limits.env ?? hostEnv();
      child = spawn(windows ? command : SAVED_COMMAND_LINE, [], {
        shell: true,
        cwd: limits.env ? undefined : homedir(),
        env: windows ? env : { ...env, [SAVED_COMMAND_ENV]: command },
        detached: !windows,
        // A program run every few minutes must not flash a console window.
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      done({ kind: "failed" });
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    const stop = (outcome: BoundedOutcome) => {
      chunks.length = 0;
      killTree({ child, windows }, "SIGKILL");
      child.stdout?.destroy();
      done(outcome);
    };
    aborted = () => stop({ kind: "aborted" });
    timer = setTimeout(() => stop({ kind: "timeout" }), limits.timeLimitMs);
    limits.signal?.addEventListener("abort", aborted, { once: true });
    if (limits.signal?.aborted) aborted();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > limits.outputLimit) stop({ kind: "too-much" });
      else chunks.push(chunk);
    });
    child.once("error", () => done({ kind: "failed" }));
    child.once("close", (code) => {
      const output = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      done({ kind: "exited", code, output });
    });
  });
}
