import type { TerminalStepResult } from "@shared/terminalStep";
import {
  TERMINAL_KEPT_LINES,
  type TerminalChunk,
  type TerminalRead,
  type TerminalSize,
  type TerminalStart,
} from "@shared/terminals";
import type { SerializeAddon } from "@xterm/addon-serialize";
import type { Terminal } from "@xterm/headless";
import type { PtyExit, PtyProcess } from "./pty";
import { TerminalLog, WholeSequences } from "./terminalLog";
import { TypedText } from "./typedText";

/** A shell's exit status and the end of its output. */
type TerminalEnd = Extract<TerminalStepResult, { status: "ran" }>;
type Screen = { terminal: Terminal; serialize: SerializeAddon };

export type TerminalLimits = {
  /** The characters of output kept to read again; further back a window gets a snapshot. */
  logChars: number;
  /** The most one read answers. */
  chunkChars: number;
  /** Undrawn output at which the shell waits, and at which it goes on. */
  pauseAt: number;
  resumeAt: number;
  /** How long an ended terminal's screen stays for a window still reading it. */
  endedMs: number;
};

const LIMITS: TerminalLimits = {
  logChars: 4 * 1024 * 1024,
  chunkChars: 256 * 1024,
  pauseAt: 512 * 1024,
  resumeAt: 128 * 1024,
  endedMs: 10 * 60_000,
};
/** Starts and results wait for a first mate out of reach; the newest this many stay. */
const KEPT = 50;

class HeldTerminal {
  private readonly whole = new WholeSequences();
  private readonly log: TerminalLog;
  private readonly typed = new TypedText();
  /** How much of the log the kept screen has drawn. */
  private drawn = 0;
  private paused = false;
  private closed = false;
  private waiting = new Set<() => void>();

  constructor(
    private readonly process: PtyProcess,
    private readonly screen: Screen,
    private size: TerminalSize,
    private readonly limits: TerminalLimits,
    private readonly ended: (end: TerminalEnd) => void,
  ) {
    this.log = new TerminalLog(limits.logChars);
    // The kept screen alone answers what a program asks a terminal, such as where the cursor is.
    screen.terminal.onData((answer) => process.write(answer));
    process.onData((piece) => this.wrote(this.whole.take(piece)));
    process.onExit((exit) => this.exited(exit));
  }

  private wrote(text: string): void {
    if (!text) return;
    this.log.append(text, this.size);
    this.screen.terminal.write(text, () => {
      this.drawn += text.length;
      if (this.paused && this.log.end - this.drawn <= this.limits.resumeAt) {
        this.paused = false;
        this.process.resume();
      }
    });
    if (!this.paused && this.log.end - this.drawn > this.limits.pauseAt) {
      this.paused = true;
      this.process.pause();
    }
    this.wake();
  }

  private exited({ exitCode, signal }: PtyExit): void {
    this.wrote(this.whole.rest());
    this.drawnUp(() => {
      if (this.closed) return;
      this.closed = true;
      // A shell a signal ended is reported with status 0, which would read as a command that worked.
      const exit = signal ? 128 + signal : exitCode;
      this.ended({ status: "ran", exit, output: this.typed.tail(this.screen.terminal) });
      this.wake();
    });
  }

  /** Runs `then` once the kept screen has drawn everything written before this call. */
  private drawnUp(then: () => void): void {
    this.screen.terminal.write("", then);
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = new Set();
    for (const go of waiting) go();
  }

  async read(ask: TerminalRead): Promise<TerminalChunk> {
    if (this.nothingFor(ask) && ask.waitMs > 0)
      await new Promise<void>((resolve) => {
        const go = () => {
          clearTimeout(timer);
          this.waiting.delete(go);
          resolve();
        };
        const timer = setTimeout(go, ask.waitMs);
        this.waiting.add(go);
      });
    return this.answer(ask);
  }

  private nothingFor({ after, cols, rows }: TerminalRead): boolean {
    return (
      !this.closed && after === this.log.end && cols === this.size.cols && rows === this.size.rows
    );
  }

  private answer({ after }: TerminalRead): TerminalChunk {
    const { terminal, serialize } = this.screen;
    // Further back than the log goes, or past its end: a window from another run of this number.
    if (after < this.log.start || after > this.log.end)
      return {
        state: this.stateAt(this.drawn),
        snapshot: true,
        from: 0,
        to: this.drawn,
        data: serialize.serialize({ scrollback: TERMINAL_KEPT_LINES }),
        cols: terminal.cols,
        rows: terminal.rows,
      };
    const next = this.log.read(after, this.limits.chunkChars) ?? {
      data: "",
      to: after,
      ...this.size,
    };
    return { state: this.stateAt(next.to), snapshot: false, from: after, ...next };
  }

  private stateAt(to: number): "open" | "ended" {
    return this.closed && to === this.log.end ? "ended" : "open";
  }

  type(data: string): boolean {
    if (this.closed) return false;
    this.drawnUp(() => {
      if (this.closed) return;
      this.typed.note(this.screen.terminal, data);
      this.process.write(data);
    });
    return true;
  }

  resize({ cols, rows }: TerminalSize): boolean {
    if (this.closed) return false;
    if (cols === this.size.cols && rows === this.size.rows) return true;
    try {
      this.process.resize(cols, rows);
    } catch {
      // The shell ended a moment before its exit was heard.
      return false;
    }
    this.size = { cols, rows };
    this.drawnUp(() => this.screen.terminal.resize(cols, rows));
    this.wake();
    return true;
  }

  kill(): void {
    if (!this.closed) this.process.kill();
  }

  dispose(): void {
    this.closed = true;
    this.screen.terminal.dispose();
    this.wake();
  }
}

/**
 * The terminals this computer's service runs (docs/terminals.md). Each
 * shell's pseudoterminal and its kept screen live here, so a window that
 * closes, reloads or loses its link ends nothing, and everything typed or
 * shown stays in this program's memory.
 */
export class Terminals {
  private readonly held = new Map<string, HeldTerminal>();
  /** What each start became, from the moment it was asked. */
  private readonly starts = new Map<string, Promise<TerminalStart>>();
  private readonly ends = new Map<string, TerminalEnd>();
  private readonly listening = new Map<string, ((end: TerminalStepResult) => void)[]>();
  private disposed = false;
  private readonly limits: TerminalLimits;

  constructor(limits: Partial<TerminalLimits> = {}) {
    this.limits = { ...LIMITS, ...limits };
  }

  /** Starts `run` with `begin`, once however often it is asked. */
  start(run: string, begin: () => Promise<TerminalStart>): Promise<TerminalStart> {
    const asked = this.starts.get(run);
    if (asked) return asked;
    const start = begin();
    keep(this.starts, run, start);
    return start;
  }

  /**
   * Waits out a start under way, which a dropped link can part from its
   * answer: until it is done, no shell held says nothing about the run.
   */
  private started(run: string): Promise<TerminalStart | undefined> {
    return Promise.resolve(this.starts.get(run)).catch(() => undefined);
  }

  /** Starts a shell with `spawn` and keeps its screen as `run`. */
  async open(
    run: string,
    size: TerminalSize,
    spawn: (size: TerminalSize) => PtyProcess | Promise<PtyProcess>,
  ): Promise<void> {
    const screen = await keptScreen(size);
    const process = await spawn(size);
    if (this.disposed) {
      process.kill();
      screen.terminal.dispose();
      throw new Error("The service is going.");
    }
    this.held.set(
      run,
      new HeldTerminal(process, screen, size, this.limits, (end) => this.end(run, end)),
    );
  }

  private end(run: string, end: TerminalEnd): void {
    keep(this.ends, run, end);
    for (const hear of this.listening.get(run) ?? []) hear(end);
    this.listening.delete(run);
    setTimeout(() => {
      this.held.get(run)?.dispose();
      this.held.delete(run);
    }, this.limits.endedMs).unref();
  }

  async read(ask: TerminalRead): Promise<TerminalChunk> {
    await this.started(ask.run);
    return (await this.held.get(ask.run)?.read(ask)) ?? { state: "gone" };
  }

  type(run: string, data: string): { ok: boolean } {
    return { ok: this.held.get(run)?.type(data) ?? false };
  }

  resize(run: string, size: TerminalSize): { ok: boolean } {
    return { ok: this.held.get(run)?.resize(size) ?? false };
  }

  /** How `run` ended, once it has, or why its start ran nothing; unknown when nothing tells. */
  async ended(run: string): Promise<TerminalStepResult> {
    const start = await this.started(run);
    if (start && start.status !== "started") return start;
    const end = this.ends.get(run);
    if (end || !this.held.has(run)) return end ?? { status: "unknown" };
    return new Promise((hear) => {
      this.listening.set(run, [...(this.listening.get(run) ?? []), hear]);
    });
  }

  /** The service is going: every shell hears its terminal close, as when a window of one closes. */
  dispose(): void {
    this.disposed = true;
    for (const held of this.held.values()) {
      held.kill();
      held.dispose();
    }
    this.held.clear();
    for (const hearing of this.listening.values())
      for (const hear of hearing) hear({ status: "unknown" });
    this.listening.clear();
  }
}

function keep<T>(kept: Map<string, T>, run: string, value: T): void {
  kept.set(run, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
}

async function keptScreen(size: TerminalSize): Promise<Screen> {
  // Loaded with the first terminal, so a service that opens none starts no slower.
  const [{ default: headless }, { default: addon }] = await Promise.all([
    import("@xterm/headless"),
    import("@xterm/addon-serialize"),
  ]);
  const terminal = new headless.Terminal({
    ...size,
    scrollback: TERMINAL_KEPT_LINES,
    allowProposedApi: true,
  });
  const serialize = new addon.SerializeAddon();
  terminal.loadAddon(serialize as never);
  return { terminal, serialize };
}
