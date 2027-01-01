import type { AxiCallMessage } from "./protocol";

export const TIMEOUT = Symbol("timeout");
/** Another command was reading the answer back, and is done. */
const READ = Symbol("read");

/**
 * Wait for `work` until `deadline`, or for good without one. A deadline
 * already past still lets a settled answer win: a later command in the same
 * shell shares that deadline, and a finished kept answer must not become
 * `BUSY` forever.
 */
export async function within<T>(
  work: Promise<T>,
  deadline: number | undefined,
): Promise<T | typeof TIMEOUT> {
  if (deadline === undefined) return work;
  const left = Math.max(0, deadline - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), left);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * How one command ended for its shell, told once by whichever comes first: what it printed
 * reached the shell, or its minute, its process or the shell itself ended before that.
 */
export class CommandEnd {
  over = false;
  private tell: (printed: boolean) => void = () => {};
  readonly printed = new Promise<boolean>((resolve) => {
    this.tell = resolve;
  });

  end(printed: boolean): void {
    this.over = true;
    this.tell(printed);
  }
}

export type Kept<Answer> = {
  /** The tool it is kept for. */
  tool: string;
  command: string;
  op: AxiCallMessage["op"];
  work: Promise<Answer>;
  /** Its place among the channel's operations, in the order they began. */
  place: number;
  /** The command that took the answer and has not printed it yet. */
  reader?: CommandEnd;
};

/**
 * One task's operations that ran past their shell's limit, in the order they began, each kept
 * for one later command of its tool (docs/axi-commands/kept-until-printed.md): a browser's
 * answer never reaches an integrations command, nor the other way. Overlapping commands can
 * each run past the limit, so one tool can hold several. An answer goes only once a command
 * printed it: one that ended first leaves it for the next, and one that comes meanwhile waits to see.
 */
export class KeptAnswers<Answer> {
  private kept: Kept<Answer>[] = [];

  keep(one: Kept<Answer>): void {
    this.kept.push(one);
    // Two can reach their limits in the other order than they began.
    this.kept.sort((a, b) => a.place - b.place);
  }

  drop(one: Kept<Answer>): void {
    this.kept = this.kept.filter((each) => each !== one);
  }

  forget(tool: string): void {
    this.kept = this.kept.filter((each) => each.tool !== tool);
  }

  /**
   * What `reader`'s command of `tool` reads back before it may run, waiting until `until` at
   * most: a kept operation with its answer, one without when it still runs, or nothing when
   * none is kept. A browser's stop gives the operations it `ends`.
   */
  async readBack(
    tool: string,
    reader: CommandEnd,
    until: number,
    ends?: (op: Kept<Answer>["op"]) => boolean,
  ): Promise<{ one: Kept<Answer>; answer?: Answer } | undefined> {
    for (;;) {
      // Never one this command read already.
      const mine = this.kept.filter((one) => one.tool === tool && one.reader !== reader);
      const one = ends
        ? await this.beforeStop(tool, mine, ends)
        : (mine.find((each) => !each.reader) ?? mine[0]);
      if (!one) return undefined;
      const answer = await within<Answer | typeof READ>(
        one.reader ? one.reader.printed.then((): typeof READ => READ) : one.work,
        until,
      );
      if (answer === TIMEOUT || reader.over) return { one };
      // Another later command may have taken this one while both waited.
      if (answer === READ || one.reader || !this.kept.includes(one)) continue;
      one.reader = reader;
      void reader.printed.then((printed) => {
        if (printed) this.drop(one);
        else delete one.reader;
      });
      return { one, answer };
    }
  }

  /**
   * The kept command a browser's stop reads back first: an action or a picture
   * that finished, or one still running. A stop never waits for an open or a
   * read, nor for what is queued behind one, which it ends too: past those it
   * runs, and their answers mean nothing once the browser is gone.
   */
  private async beforeStop(
    tool: string,
    kept: Kept<Answer>[],
    ends: (op: Kept<Answer>["op"]) => boolean,
  ): Promise<Kept<Answer> | undefined> {
    const settled = await Promise.all(
      kept.map(({ work }) => Promise.race([work, TIMEOUT]).then((first) => first !== TIMEOUT)),
    );
    const finished = kept.find(({ op }, at) => settled[at] && !ends(op));
    if (finished) return finished;
    const running = kept.find((_, at) => !settled[at]);
    if (running && !ends(running.op)) return running;
    this.forget(tool);
    return undefined;
  }
}
