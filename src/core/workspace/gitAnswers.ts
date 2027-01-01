import { AsyncLocalStorage } from "node:async_hooks";

/** The commands a sharing read asks of commits and refs alone, so the same words get the same answer. */
const SHARED = new Set([
  "cat-file",
  "diff",
  "log",
  "ls-tree",
  "merge-base",
  "rev-list",
  "rev-parse",
]);

const sharing = new AsyncLocalStorage<{ shared: SharedAnswers; since: number } | undefined>();
const watching = new AsyncLocalStorage<{ whole: boolean }>();

/**
 * Git's answers, shared by reads that run beside or after one another. A read
 * takes only an answer git was asked for after the read itself was (`mark`),
 * so none is older than what a git of its own could have told it. What
 * `share` runs must read commits and refs alone: no working tree, and no ref
 * it moves itself.
 */
export class SharedAnswers {
  private readonly answers = new Map<string, { at: number; answer: Promise<string> }>();
  private marks = 0;

  /** This moment: answers asked for from now on are newer. */
  mark(): number {
    this.marks += 1;
    return this.marks;
  }

  share<T>(since: number, read: () => Promise<T>): Promise<T> {
    return sharing.run({ shared: this, since }, read);
  }

  /** Lets go of the answers that no read asked for at `since` or later can take, or of all. */
  forget(since = Number.POSITIVE_INFINITY): void {
    for (const [question, { at }] of this.answers) if (at < since) this.answers.delete(question);
  }

  answerTo(question: string, since: number, ask: () => Promise<string>): Promise<string> {
    const given = this.answers.get(question);
    if (given && given.at > since) return given.answer;
    const at = this.mark();
    const answer = sharing.run(undefined, ask);
    this.answers.set(question, { at, answer });
    answer.catch((caught: unknown) => {
      if (!isAnswer(caught) && this.answers.get(question)?.at === at) this.answers.delete(question);
    });
    return answer;
  }
}

/** Whether a failed git still answered: no (1), or that this git knows no such option (129). */
const isAnswer = (caught: unknown) =>
  [1, 129].includes(Number((caught as { code?: unknown }).code));

/**
 * What `read` answers, and whether git answered all it asked on the way: many
 * reads take a git that could not read, or never started, for a no.
 */
export async function readWhole<T>(read: () => Promise<T>): Promise<{ answer: T; whole: boolean }> {
  const watch = { whole: true };
  const answer = await watching.run(watch, read);
  return { answer, whole: watch.whole };
}

/** Runs `ask`, one call of `git`, as the reads around it want it: shared, watched or neither. */
export function asAsked(
  repoDir: string,
  args: readonly string[],
  options: { trim?: boolean },
  ask: () => Promise<string>,
): Promise<string> {
  const reader = sharing.getStore();
  const answer =
    reader && isShared(args, options)
      ? reader.shared.answerTo(
          JSON.stringify([repoDir, options.trim !== false, ...args]),
          reader.since,
          ask,
        )
      : ask();
  const watch = watching.getStore();
  if (watch)
    answer.catch((caught: unknown) => {
      if (!isAnswer(caught)) watch.whole = false;
    });
  return answer;
}

/** `symbolic-ref` also writes, which the quiet form never does here. */
const isShared = (args: readonly string[], options: object) =>
  (SHARED.has(args[0] ?? "") || (args[0] === "symbolic-ref" && args[1] === "--quiet")) &&
  Object.keys(options).every((name) => name === "trim");
