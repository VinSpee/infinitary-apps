import { mkdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The files this app and a download's relay meet in, in one folder
 * (tailscale-helper/pace/presence.go): the relay touches `asking` every three
 * seconds while its download runs, and reads `presence` every second.
 */
const ASKING = "asking";
const PRESENCE = "presence";
/** How often the word is written; the relay reads one over six seconds old as in use. */
const SAY_MS = 2_000;
/** How many passes in a row find no new ask before the downloads count as over: ten seconds the computer was awake. */
const UNASKED_PASSES = 5;

/** What `infinitary-load-run` starts a download with: the relay's program, none where this computer has none, and the folder it hears presence in. */
export type DownloadRelay = { relay?: string; folder: string };

/**
 * Whether nobody is there, for a download: only this computer's own word that it
 * is unused, with nobody at another window or phone of the first mate's. A
 * computer that cannot tell gives undefined, which counts as someone there.
 */
export function nobodyHere(using: boolean | undefined, elsewhere = false): boolean {
  return using === false && !elsewhere;
}

/**
 * Tells the relays of this computer's paced downloads whether nobody is there
 * (docs/paced-downloads.md). It writes only while a relay asks, and an app
 * that starts beside a running download takes the telling up again, so a restart
 * never ends one. Every other state, this app gone included, leaves an old word
 * or none, which a relay reads as in use.
 */
export class DownloadPresence {
  private timer: ReturnType<typeof setInterval> | undefined;
  private saying: Promise<void> | undefined;
  /** When `asking` was last touched, as the last pass read it. */
  private asked: number | undefined;
  private unasked = 0;
  private stopped = false;

  constructor(
    private readonly options: {
      folder: string;
      /** The relay's program (`resolveTailscaleBinary`), or null where none ships. */
      relay: () => string | null;
      /** True only when nobody is known to use this computer; unknown is false. */
      away: () => boolean;
      now?: () => number;
    },
  ) {
    void this.tick();
  }

  /** Answers one run's wrapper as its program starts. */
  async forRun(): Promise<DownloadRelay> {
    const { folder } = this.options;
    const relay = this.options.relay();
    if (!relay) return { folder };
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const asking = join(folder, ASKING);
    await writeFile(asking, "", { mode: 0o600 });
    const now = new Date(this.now());
    await utimes(asking, now, now);
    // A pass under way may have read the folder before this run asked.
    await this.saying;
    await this.tick();
    return { relay, folder };
  }

  dispose(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** One word at a time, so an older one never lands over a newer. */
  private tick(): Promise<void> {
    this.saying ??= this.say().finally(() => {
      this.saying = undefined;
    });
    return this.saying;
  }

  private async say(): Promise<void> {
    const presence = join(this.options.folder, PRESENCE);
    const asked = await stat(join(this.options.folder, ASKING)).then(
      (file) => file.mtimeMs,
      () => undefined,
    );
    if (this.stopped) return;
    // Counted in passes, never by the clock: a computer that slept, or whose
    // clock was set, runs this before its relay can ask again.
    this.unasked = asked === this.asked ? this.unasked + 1 : 0;
    this.asked = asked;
    if (asked === undefined || this.unasked >= UNASKED_PASSES) {
      clearInterval(this.timer);
      this.timer = undefined;
      await rm(presence, { force: true }).catch(() => {});
      return;
    }
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), SAY_MS);
      this.timer.unref?.();
    }
    try {
      const temporary = `${presence}.new`;
      const word = this.options.away() ? "away" : "in-use";
      await writeFile(temporary, `${word} ${this.now()}\n`, { mode: 0o600 });
      await rename(temporary, presence);
    } catch {
      // The word grows old, which a relay reads as in use.
    }
  }
}
