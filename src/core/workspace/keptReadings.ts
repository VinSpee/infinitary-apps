import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { readableCommits } from "./ancestry";
import { resolveCommit } from "./changeReading";
import { readWhole } from "./gitAnswers";

/** How many readings are kept, the newest used: each open change takes two. */
const READINGS_KEPT = 1_000;

/**
 * How long one is given again. What git reads beside commits can move a count unseen, such as the
 * attributes a clone or the person's own settings name, so none stands for good.
 */
export const READING_KEPT_MS = 60 * 60 * 1000;

const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * Readings of a clone's commits, given again while all they were read from
 * stands: the minute's pass asks for every open change's lines again, and
 * counting them anew runs some fifteen gits for each (docs/card-authoring.md,
 * "The host's settle facts"). Only a reading git answered whole is kept.
 */
export class KeptReadings {
  private readonly kept = new Map<string, { at: number; answer: unknown }>();
  /** The commits found in each clone. */
  private readonly found = new Map<string, Set<string>>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Whether the commit is in this clone. One found here once is not asked about again. */
  async holds(repoDir: string, commit: string): Promise<boolean> {
    const found = this.foundIn(repoDir);
    if (found.has(commit)) return true;
    const resolved = await resolveCommit(repoDir, commit);
    if (resolved === commit) found.add(commit);
    return resolved !== null;
  }

  /** Those of `commits` in this clone (`holds`), asked about together. */
  async here(repoDir: string, commits: readonly string[]): Promise<Set<string>> {
    const found = this.foundIn(repoDir);
    const unsure = [...new Set(commits)].filter((commit) => !found.has(commit));
    for (const commit of await readableCommits(repoDir, unsure)) found.add(commit);
    return new Set(commits.filter((commit) => found.has(commit)));
  }

  private foundIn(repoDir: string): Set<string> {
    const found = this.found.get(repoDir) ?? new Set<string>();
    this.found.set(repoDir, found);
    return found;
  }

  /**
   * What `read` says of the commit `head`, or said before from the same
   * `from`: all it depends on beside them. A name that can move is read anew.
   */
  async take<T>(repoDir: string, head: string, from: unknown, read: () => Promise<T>): Promise<T> {
    if (!COMMIT_ID.test(head)) return read();
    const key = createHash("sha256")
      .update(JSON.stringify([repoDir, head, from]))
      .digest("hex");
    const kept = this.kept.get(key);
    this.kept.delete(key);
    if (kept && this.now() - kept.at < READING_KEPT_MS) {
      this.kept.set(key, kept);
      return kept.answer as T;
    }
    const { answer, whole } = await readWhole(read);
    if (whole) this.kept.set(key, { at: this.now(), answer });
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= READINGS_KEPT) break;
      this.kept.delete(oldest);
    }
    return answer;
  }
}
