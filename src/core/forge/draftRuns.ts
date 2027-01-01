import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

/** The file the home keeps them in, beside when it first read each version. */
export const DRAFT_RUNS_FILE = "draft-runs.json";

/** Versions kept, the earliest kept going first. */
const KEPT_VERSIONS = 1_000;

const readyWorkflowSchema = z.object({
  path: z.string(),
  event: z.string(),
  name: z.string(),
  late: z.boolean(),
  leftOut: z.boolean(),
  skipped: z.boolean(),
});

/**
 * A workflow marking a pull request ready starts, as the draft left it: `late` where a push starts
 * it too yet the draft had no run of it, so the first new run may still be the draft's own;
 * `leftOut` where the draft had other runs of that event beside that gap, which its own paths or
 * branches explain, so it is waited for only once the version has a run of it;
 * `skipped` where a job it skipped on the draft would pass for one that ran.
 */
export type ReadyWorkflow = z.infer<typeof readyWorkflowSchema>;

const entrySchema = z.object({
  runs: z.array(z.number()),
  ready: z.object({ at: z.number(), starts: z.array(readyWorkflowSchema) }).optional(),
});

/** The runs a version had as a draft, and, once it is ready, when that was and what it starts. */
export type DraftRun = z.infer<typeof entrySchema>;

/**
 * What each pull request version ran while it was a draft, so a run marking it ready starts is
 * told from an earlier one by its id (docs/forge.md, "Checks that start on ready"). It is kept in
 * a file: a restart between the ready request and its runs must neither take the draft's skipped
 * checks for passed ones nor start the wait again.
 */
export class DraftRuns {
  private kept: Promise<Map<string, DraftRun>> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private unwritten = false;

  /** `file` absent keeps them for this process alone. */
  constructor(private readonly file?: string) {}

  async of(version: string): Promise<DraftRun | undefined> {
    this.kept ??= this.load();
    return (await this.kept).get(version);
  }

  /** Keeps `entry` for `version`; throws where it could not be written, since a merge rests on it. */
  async keep(version: string, entry: DraftRun): Promise<void> {
    this.kept ??= this.load();
    const kept = await this.kept;
    if (!this.unwritten && JSON.stringify(kept.get(version)) === JSON.stringify(entry))
      return this.saving;
    kept.delete(version);
    kept.set(version, entry);
    for (const earliest of kept.keys()) {
      if (kept.size <= KEPT_VERSIONS) break;
      kept.delete(earliest);
    }
    // One write at a time: two at once would share the file written beside.
    const saved = this.saving.catch(() => {}).then(() => this.save(kept));
    this.saving = saved;
    await saved;
  }

  private async load(): Promise<Map<string, DraftRun>> {
    if (!this.file) return new Map();
    try {
      const saved: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return new Map();
      return new Map(
        Object.entries(saved).flatMap(([version, entry]) => {
          const read = entrySchema.safeParse(entry);
          return read.success ? [[version, read.data] as const] : [];
        }),
      );
    } catch {
      return new Map();
    }
  }

  private async save(kept: Map<string, DraftRun>): Promise<void> {
    if (!this.file) return;
    this.unwritten = true;
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const beside = `${this.file}.writing`;
    await writeFile(beside, `${JSON.stringify(Object.fromEntries(kept))}\n`, { mode: 0o600 });
    await rename(beside, this.file);
    this.unwritten = false;
  }
}
