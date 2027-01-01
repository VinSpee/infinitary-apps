import type { ExecFace, Launch, Launcher } from "../../lib/client.ts";
import {
  EnvironmentError,
  type Failure,
  failureOf,
  providerFailed,
  refused,
} from "../../lib/protocol.ts";
import { type Ledger, nameOf } from "../container/ledger.ts";
import type { Runtime } from "../container/runtimes.ts";

/** A runtime whose commands start through a program of Windows, with nothing of the driver's between. */
export interface WindowsRuntime extends Runtime {
  /** What a command in this one takes to start, looked up beforehand. */
  opened(handle: string): Promise<Launcher>;
  /** Whether a command of one that runs ended so by itself. Absent, a `NO_START` alone says that it did not. */
  endedItself?(handle: string, launch: Launch): Promise<boolean>;
}

/** How a program of Windows itself ends that failed with -1, as Node reads it. No command in a Linux ends so. */
export const NO_START: ReadonlySet<number | null> = new Set([2 ** 32 - 1, -1]);
/** How ssh ends that has no connection, or lost it. A command can end so by itself too. */
export const NO_CONNECTION = 255;
/**
 * The ends that can be the way there rather than the command: 125 is the
 * guest script's word for an environment that does not run, and
 * `NO_CONNECTION` ssh's.
 */
const UNSURE = new Set<number | null>([null, 125, NO_CONNECTION, ...NO_START]);

function refuseName(name: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw refused("env", "this is not a variable's name");
  }
  if (name.startsWith("WORKENV_")) throw refused(`env.${name}`, "this name steers the driver");
}

/**
 * The exec face of a Windows runtime, called in the caller's own process.
 * Ending the program it names ends the command: Windows tells a program
 * nothing before it ends it, so what is inside notices that its stream is
 * gone (guest/exec.pl).
 */
export class WindowsExec implements ExecFace {
  readonly #runtime: WindowsRuntime;
  readonly #ledger: Ledger;

  constructor(runtime: WindowsRuntime, ledger: Ledger) {
    this.#runtime = runtime;
    this.#ledger = ledger;
  }

  async open(id: string): Promise<Launcher> {
    if ((await this.#ledger.marked(id, "destroyed")) !== undefined) {
      throw refused("id", "this environment was destroyed");
    }
    if ((await this.#ledger.marked(id, "made")) === undefined) {
      throw refused("id", "no such environment");
    }
    const launcher = await this.#runtime.opened(nameOf(id));
    return (command, values) => {
      for (const name of Object.keys(values)) refuseName(name);
      return launcher(command, values);
    };
  }

  async failure(id: string, code: number | null, launch: Launch): Promise<Failure | undefined> {
    if (!UNSURE.has(code)) return undefined;
    try {
      if ((await this.#ledger.marked(id, "destroyed")) !== undefined) {
        return refused("id", "this environment was destroyed").failure;
      }
      const found = await this.#runtime.inspect(nameOf(id));
      if (!found) return refused("id", "no such environment").failure;
      if (found.running && NO_START.has(code)) {
        return providerFailed("Windows could not run the command", true).failure;
      }
      const unsure = found.running && code === NO_CONNECTION;
      if (unsure && (await this.#runtime.endedItself?.(nameOf(id), launch)) === false) {
        return providerFailed("the connection to the command was lost", true).failure;
      }
      if (found.running) return undefined;
      return { kind: "provider", message: "the environment has stopped", retry: false };
    } catch (error) {
      if (error instanceof EnvironmentError) return error.failure;
      return failureOf(error);
    }
  }
}
