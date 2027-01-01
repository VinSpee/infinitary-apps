import { heldFile } from "@core/homeMove/heldFile";
import { finishRecordAside } from "@core/homeMove/leaveRecord";

/**
 * The record of a first mate that moved off this computer and could not be
 * set aside then (docs/devices.md, "The computer it leaves"): the window of
 * the new home tries again as it opens, as it comes back to the front and on
 * the notice's Try again, and says which file is held while one is.
 */
export class RecordLeft {
  private path: string | null = null;
  private trying: Promise<void> | null = null;

  constructor(
    private readonly options: {
      /** This computer's main data folder; none where the shell was given none. */
      dataDir: string | undefined;
      workDir: string | undefined;
      changed: () => void;
    },
  ) {}

  /** The file that keeps the record in place, as the last try found it. */
  held(): string | null {
    return this.path;
  }

  /** One try, which a second asked meanwhile joins. */
  tryAgain(): Promise<void> {
    const { dataDir, workDir, changed } = this.options;
    if (!dataDir || !workDir) return Promise.resolve();
    this.trying ??= this.look(dataDir, workDir)
      .then((path) => {
        if (path === this.path) return;
        this.path = path;
        changed();
      })
      .catch((error: unknown) =>
        console.warn(`[shell] could not look at the moved record: ${String(error)}`),
      )
      .finally(() => {
        this.trying = null;
      });
    return this.trying;
  }

  private async look(dataDir: string, workDir: string): Promise<string | null> {
    const refused = finishRecordAside(dataDir, workDir, (line) => console.warn(`[shell] ${line}`));
    return refused && heldFile(refused, this.path ?? undefined);
  }
}
