import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout } from "node:timers";
import { TurnStarts } from "../turnStarts";
import { SharedAnswers } from "../workspace/gitAnswers";

/** How many tasks' lines one computer reads at once. Each reading asks git one question after another. */
export const READINGS_AT_ONCE = 3;

/** How long a first ask waits for the others of its pass: the minute's draws every open card, one turn after another. */
const GATHER_MS = 200;

export type LinesAsked = {
  /** The computer whose git reads them. */
  computer: string;
  /** No count of this version is on the record yet: it waits for no others and goes ahead of them. */
  first: boolean;
};

type Asked = LinesAsked & {
  /** Its pass had time to ask for the others, whose answers from git it can then take. */
  gathered: boolean;
  /** When it was last asked for: git's answers from before that do not serve it. */
  since: number;
  /** It asks git now. */
  reading?: boolean;
};

/** Runs what asks git and nothing else, so that it takes the answers of the readings beside it. */
export type Sharing = <T>(read: () => Promise<T>) => Promise<T>;

/**
 * Reads the lines of many tasks' changes a few at a time. The minute's pass
 * draws every open card, which asks for each one's lines again; read
 * together, they ran a hundred gits at once over the same questions, and a
 * batch being combined waited minutes for its own (INF-25658).
 */
export class LineReadings {
  private readonly waiting = new Map<string, Asked>();
  private readonly running = new Map<string, Asked>();
  private readonly answers = new SharedAnswers();
  /** A count that is kept reads almost nothing, so many would end in one turn of the main thread. */
  private readonly starts = new TurnStarts({ sliceMs: 0 });
  /** A reading is no part of the batch's turn or the request that first asked for it. */
  private readonly outside = AsyncLocalStorage.snapshot();
  private gathering = false;

  constructor(
    /** Reads one task's lines, and answers how to ask again when their version moved meanwhile. */
    private readonly read: (taskId: string, sharing: Sharing) => Promise<LinesAsked | undefined>,
    /** Runs what it is given once a pass had time to ask for every card's lines. */
    private readonly afterPass: (run: () => void) => void = (run) =>
      void setTimeout(run, GATHER_MS).unref(),
  ) {}

  /** Asks for the task's lines, unless they are being read now. */
  ask(taskId: string, { computer, first }: LinesAsked): void {
    const since = this.answers.mark();
    const running = this.running.get(taskId);
    if (running) {
      if (!running.reading) running.since = since;
      return;
    }
    const waiting = this.waiting.get(taskId);
    this.waiting.set(taskId, {
      computer,
      first: first || (waiting?.first ?? false),
      gathered: waiting?.gathered ?? false,
      since,
    });
    if (first) this.next();
    else this.gather();
  }

  private gather(): void {
    if (this.gathering) return;
    this.gathering = true;
    this.afterPass(() => {
      this.gathering = false;
      for (const asked of this.waiting.values()) asked.gathered = true;
      this.next();
    });
  }

  private next(): void {
    for (;;) {
      const ready = [...this.waiting].filter(
        ([, { computer, first, gathered }]) => (first || gathered) && this.hasRoom(computer),
      );
      const [taskId, asked] = ready.find(([, { first }]) => first) ?? ready[0] ?? [];
      if (!taskId || !asked) return;
      this.waiting.delete(taskId);
      this.running.set(taskId, asked);
      void this.outside(() => this.run(taskId, asked));
    }
  }

  private hasRoom(computer: string): boolean {
    const there = [...this.running.values()].filter((running) => running.computer === computer);
    return there.length < READINGS_AT_ONCE;
  }

  private async run(taskId: string, asked: Asked): Promise<void> {
    const again = await this.starts
      .start(() => {
        asked.reading = true;
        return this.read(taskId, (read) => this.answers.share(asked.since, read));
      })
      // The record may have closed meanwhile.
      .catch(() => undefined);
    this.running.delete(taskId);
    if (again) this.ask(taskId, again);
    const left = [...this.running.values(), ...this.waiting.values()];
    this.answers.forget(Math.min(...left.map(({ since }) => since)));
    this.next();
  }
}
