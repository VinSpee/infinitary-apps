export type TaskAnswer = Record<string, unknown>;
/** An item a round owed nothing, the pull request that holds it, whether its review is still owed, and since when a change on it counts. */
export type Quiet = { number: number; holder: number | null; review: boolean; since: number };
/** The crew's reviews of outside pull requests: those open, and when the others ended. */
export type Reviews = { live: number[]; ended: Record<number, number> };
/** One row of the record's lists, reads, rounds, finished steps, steps that merged or were dropped (`ended`) and reviews; times in milliseconds, null while a review is open. */
export type RoundRow = {
  step: "list" | "read" | "round" | "finished" | "ended" | "review";
  at: number | null;
  key: string;
  /** A list's, read's or round's own status. */
  status?: string | null;
  goal?: string | null;
  said_at?: number | null;
  line?: string | null;
  number?: number | null;
};
/**
 * One live task's hold on one item: when it was marked, in milliseconds, or null when the record
 * shows no marking, and whether that task is the item's waiting task.
 */
export type Hold = { number: number; key: string; markedAt: number | null; waiting: boolean };
export type InFlight = {
  items: number[];
  holds: Hold[];
  tasks: { key: string; title: string; items: number[] }[];
  news: { number: number; at: string }[];
  waiting: number[];
  unnamed: string[];
  /** The accepted items asked about that no live task holds or names. */
  unheld: number[];
  quiet: Quiet[];
  reviews: Reviews;
  roundsUnread: boolean;
  /** `rows` names the file a read's `--out` writes beside its answer. */
  reads: { file: string; command: string; rows?: string }[];
};
export function roundsFrom(rows: RoundRow[]): { quiet: Quiet[]; reviews: Reviews };
export function parseTaskAnswer(text: string, file?: string): TaskAnswer;
export type TaskRow = { key: string; status: string; title: string; waiting?: string };
export function waitingRows(answers: Record<string, TaskAnswer | unknown[]>, file: string): { rows: TaskRow[]; read?: { file: string; command: string } };
export function inFlightFrom(answers: Record<string, TaskAnswer>, options?: { newsSince?: string | null; waitingTasks?: boolean; markings?: boolean; rounds?: boolean; accepted?: number[] | null }): InFlight;
export function readTaskAnswers(dir: string): Record<string, TaskAnswer>;
/** How much earlier a list or a round counts as started, since the record's clock and GitHub's differ. */
export const CLOCK_MARGIN: number;
export function rowsAnswer(dir: string, file: string): { rows: Record<string, unknown>[] | null };
export function savedRounds(dir: string): RoundRow[] | null;
