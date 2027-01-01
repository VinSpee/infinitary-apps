import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { providerFailed } from "../../lib/protocol.ts";
import type { Found } from "../container/runtimes.ts";

/** What the driver keeps of an environment whose maker has no place for it. `more` is the runtime's own. */
export type Kept<More> = { labels: Record<string, string>; more: More };

/** Making or removing one takes minutes at most, so a wait past this is for a process that hangs. */
const WAIT_MS = 15 * 60_000;

/**
 * Where a process listens while it has an environment to itself. The system
 * takes that away as the process ends, however it ends, so nothing is left
 * behind that a later process could take for a living one's.
 */
function lockAt(folder: string): string {
  const name = `workenv-${createHash("sha256").update(folder).digest("hex").slice(0, 16)}`;
  if (process.platform === "win32") return `\\\\.\\pipe\\${name}`;
  // Only tests come here on another system, and macOS has no such name without a file.
  return process.platform === "linux" ? `\0${name}` : `/tmp/${name}`;
}

/** Listens there, or gives nothing when another one does. */
function takenAt(at: string): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const lock = createServer((caller) => caller.destroy());
    lock.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(undefined);
      else reject(providerFailed(`its lock: ${error.message}`, true));
    });
    lock.listen(at, () => resolve(lock));
  });
}

/**
 * One folder for each environment, beside the ledger's own files: its disks,
 * and a record that is there from when it is whole until it is removed.
 * Neither WSL nor Hyper-V keeps labels, and neither makes an environment in
 * one step, which a second process could then meet half made.
 */
export class KeptFolders<More> {
  readonly #folder: string;
  readonly #waitMs: number;

  constructor(folder: string, waitMs = WAIT_MS) {
    this.#folder = folder;
    this.#waitMs = waitMs;
  }

  at(name: string, file: string): string {
    return join(this.#folder, name, file);
  }

  async read(name: string): Promise<Kept<More> | undefined> {
    const text = await readFile(this.at(name, "kept.json"), "utf8").catch(() => undefined);
    return text === undefined ? undefined : JSON.parse(text);
  }

  /** One caller at a time, in this process or another. After `waitMs` it gives up, and `work` is not begun. */
  async alone<T>(name: string, work: () => Promise<T>): Promise<T> {
    const at = lockAt(this.at(name, "lock"));
    const deadline = Date.now() + this.#waitMs;
    for (;;) {
      const lock = await takenAt(at);
      if (lock) {
        try {
          return await work();
        } finally {
          await new Promise((closed) => lock.close(closed));
        }
      }
      if (Date.now() >= deadline) {
        throw providerFailed("another process has been busy with this environment", true);
      }
      await setTimeout(100);
    }
  }

  /** Makes what `kept` tells of, all of it or, once cleared, nothing. */
  async make(
    name: string,
    labels: Record<string, string>,
    make: () => Promise<More>,
    clear: () => Promise<void>,
  ): Promise<void> {
    await mkdir(this.at(name, "disk"), { recursive: true });
    await this.alone(name, async () => {
      if (await this.read(name)) throw providerFailed("another process made it first", true);
      const begun = this.at(name, "begun");
      if (await stat(begun).catch(() => undefined)) await clear();
      await writeFile(begun, "");
      let more: More;
      try {
        more = await make();
      } catch (error) {
        await this.#clear(name, clear);
        throw error;
      }
      const draft = this.at(name, "kept.new");
      await writeFile(draft, JSON.stringify({ labels, more } satisfies Kept<More>));
      await rename(draft, this.at(name, "kept.json"));
      await rm(begun, { force: true });
    });
  }

  async #clear(name: string, clear: () => Promise<void>): Promise<void> {
    await clear();
    // Windows holds a disk's file for a moment after its machine is gone.
    await rm(this.at(name, "disk"), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
    // The record goes last, so a removal cut short is found and done again.
    for (const file of ["begun", "kept.json"]) await rm(this.at(name, file), { force: true });
  }

  remove(name: string, clear: () => Promise<void>): Promise<void> {
    return this.alone(name, async () => {
      if (await this.read(name)) await this.#clear(name, clear);
    });
  }

  /** Clears what a create that was killed part way left behind, which nothing else would find. */
  async clearHalfMade(name: string, clear: () => Promise<void>): Promise<void> {
    if (!(await stat(this.at(name, "begun")).catch(() => undefined))) return;
    const lock = await takenAt(lockAt(this.at(name, "lock")));
    // Its maker is at it still.
    if (!lock) return;
    try {
      if (!(await this.read(name))) await this.#clear(name, clear);
    } finally {
      await new Promise((closed) => lock.close(closed));
    }
  }

  /** The names whose record has this label. */
  async labelled(label: string, value: string): Promise<string[]> {
    const names = await readdir(this.#folder).catch(() => []);
    const kept = await Promise.all(names.map((name) => this.read(name)));
    return names.filter((_, index) => kept[index]?.labels[label] === value);
  }

  /** Whether any is left here, whole or half made. This asks nothing of the runtime, which may be gone or refuse. */
  async holdsAny(): Promise<boolean> {
    const names = await readdir(this.#folder).catch(() => []);
    const files = names.flatMap((name) => [this.at(name, "kept.json"), this.at(name, "begun")]);
    const found = await Promise.all(files.map((file) => stat(file).catch(() => undefined)));
    return found.some(Boolean);
  }

  /** Whether it ever started, and when. */
  async startedAt(name: string): Promise<string | undefined> {
    const started = await stat(this.at(name, "started")).catch(() => undefined);
    return started?.mtime.toISOString();
  }

  /** It outlasts a power cut that what runs from here on outlasts, since one never started is made anew. */
  async markStarted(name: string): Promise<void> {
    await writeFile(this.at(name, "started"), "", { flush: true });
  }
}

export const foundIn = (
  name: string,
  labels: Record<string, string>,
  running: boolean,
  startedAt: string | undefined,
): Found => ({ handle: name, labels, running, ...(startedAt && { startedAt }) });
