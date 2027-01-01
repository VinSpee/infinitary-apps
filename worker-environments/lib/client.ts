import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type StdioOptions,
  spawn,
} from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  EnvironmentError,
  type Failure,
  type Method,
  type Methods,
  providerFailed,
  requireShape,
} from "./protocol.ts";

/** How to start a driver. `env` is the whole environment both faces get. */
export type DriverCommand = {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
};

/** One program to start, with what it needs beyond the driver's environment. */
export type Launch = {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
};

/** Says how one command starts inside, for right before it does. */
export type Launcher = (
  command: readonly string[],
  values: Readonly<Record<string, string>>,
) => Launch;

/**
 * An exec face that is called instead of started: it says which program runs
 * a command, and afterwards whose failure its end was. For a host that can
 * start no program of the driver's, or whose system would leave the command
 * running once that program was ended.
 */
export type ExecFace = {
  /** Fails when the driver has no such environment. */
  open(id: string): Promise<Launcher>;
  /** `launch` is what started the command that ended so. */
  failure(id: string, code: number | null, launch: Launch): Promise<Failure | undefined>;
};

type Waiting = { method: Method; resolve(result: never): void; reject(error: Error): void };

/** One running serve face. A driver that ends or breaks the contract fails every call it still owes. */
export class DriverConnection {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #waiting = new Map<number, Waiting>();
  readonly #ended: Promise<void>;
  #next = 1;
  #lost: EnvironmentError | undefined;

  constructor(driver: DriverCommand, onLog: (line: string) => void = () => {}) {
    this.#child = spawn(driver.command, [...driver.args, "serve"], {
      env: driver.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    createInterface({ input: this.#child.stdout }).on("line", (line) => this.#read(line));
    createInterface({ input: this.#child.stderr }).on("line", onLog);
    // A write to a driver that just ended is reported by its end, below.
    this.#child.stdin.on("error", () => {});
    this.#ended = new Promise((resolve) => {
      this.#child.once("error", (error) => {
        this.#lose(`the driver did not start: ${error.message}`);
        resolve();
      });
      this.#child.once("close", (code, signal) => {
        this.#lose(`the driver ended (${signal ?? code})`);
        resolve();
      });
    });
  }

  get lost(): boolean {
    return this.#lost !== undefined;
  }

  #lose(message: string): void {
    this.#lost ??= providerFailed(message, true);
    for (const waiting of this.#waiting.values()) waiting.reject(this.#lost);
    this.#waiting.clear();
  }

  #read(line: string): void {
    let message: { id: number; result?: never; error?: { data: Failure } };
    try {
      message = JSON.parse(line);
      requireShape(message, "driver.schema.json#/$defs/response", "response");
    } catch (error) {
      this.#lose(`the driver broke the contract: ${(error as Error).message}`);
      this.#child.kill();
      return;
    }
    const waiting = this.#waiting.get(message.id);
    if (!waiting) return;
    this.#waiting.delete(message.id);
    if (message.error) {
      waiting.reject(new EnvironmentError(message.error.data));
      return;
    }
    const shape = `driver.schema.json#/$defs/${waiting.method.replaceAll("/", "~1")}.result`;
    try {
      requireShape(message.result, shape, "result");
      waiting.resolve(message.result as never);
    } catch (error) {
      const why = (error as Error).message;
      waiting.reject(providerFailed(`the driver's answer breaks the contract: ${why}`, false));
    }
  }

  request<M extends Method>(
    method: M,
    params: Methods[M]["params"],
  ): Promise<Methods[M]["result"]> {
    if (this.#lost) return Promise.reject(this.#lost);
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { method, resolve, reject });
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  /** Lets the driver finish what it began, then waits for its end. Environments stay. */
  async close(): Promise<void> {
    this.#child.stdin.end();
    await this.#ended;
  }
}

/** The words of an exec face's command, after the driver's own. */
export function execArgs(
  id: string,
  command: readonly string[],
  names: readonly string[] = [],
  failureFile?: string,
): string[] {
  return [
    "exec",
    ...names.flatMap((name) => ["--env", name]),
    ...(failureFile === undefined ? [] : ["--failure-file", failureFile]),
    id,
    "--",
    ...command,
  ];
}

export type ExecEnd = {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set only when the command never ran or its environment went away: never the command's own failure. */
  failure?: Failure;
};

function failureIn(text: string): Failure {
  try {
    const failure = JSON.parse(text);
    requireShape(failure, "driver.schema.json#/$defs/failure", "failure");
    return failure;
  } catch (error) {
    const why = (error as Error).message;
    return providerFailed(`the driver's failure file breaks the contract: ${why}`, false).failure;
  }
}

export type Exec = { child: ChildProcess; ended: Promise<ExecEnd> };

/** A command's variables, or a function that gives them right before the command starts, and may throw to start nothing. */
export type ExecValues =
  | Readonly<Record<string, string>>
  | (() => Readonly<Record<string, string>>);

/**
 * Starts one command inside. `values` become the command's variables: they
 * travel in the exec process's own environment, so no command line holds one.
 */
export async function startExec(
  driver: DriverCommand,
  id: string,
  command: readonly string[],
  values: ExecValues = {},
  stdio: StdioOptions = "pipe",
): Promise<Exec> {
  const folder = await mkdtemp(join(tmpdir(), "workenv-exec-"));
  const file = join(folder, "failure.json");
  let given: Readonly<Record<string, string>>;
  try {
    given = typeof values === "function" ? values() : values;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  // No await from here: what `values` just decided still holds as the command starts.
  const args = [...driver.args, ...execArgs(id, command, Object.keys(given), file)];
  const child = spawn(driver.command, args, {
    env: { ...driver.env, ...given },
    stdio,
    windowsHide: true,
  });
  return watched(child, async () => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    await rm(folder, { recursive: true, force: true });
    return text ? failureIn(text) : undefined;
  });
}

function watched(
  child: ChildProcess,
  failureAfter: (code: number | null) => Promise<Failure | undefined>,
): Exec {
  let unstarted: Failure | undefined;
  child.once("error", (error) => {
    const message = `the driver did not start: ${error.message}`;
    unstarted = { kind: "provider", message, retry: true };
  });
  const ended = new Promise<ExecEnd>((resolve) => {
    // A child that never started still closes, with a negative code.
    child.once("close", async (code, signal) => {
      const told = await failureAfter(code);
      const failure = unstarted ?? told;
      resolve({ code: unstarted ? null : code, signal, ...(failure && { failure }) });
    });
  });
  return { child, ended };
}

/** `startExec` through a face that is called. `env` is the environment every driver program gets. */
export async function startThrough(
  face: ExecFace,
  env: DriverCommand["env"],
  id: string,
  command: readonly string[],
  values: ExecValues = {},
  stdio: StdioOptions = "pipe",
): Promise<Exec> {
  const launcher = await face.open(id);
  // No await from here, for `startExec`'s reason.
  const launch = launcher(command, typeof values === "function" ? values() : values);
  const child = spawn(launch.command, launch.args, {
    env: { ...env, ...launch.env },
    stdio,
    windowsHide: true,
  });
  let asked = false;
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    asked = true;
    return kill(signal);
  };
  // An end its own caller asked for is no failure of the driver's.
  return watched(child, async (code) => (asked ? undefined : face.failure(id, code, launch)));
}
