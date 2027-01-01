/**
 * The home's wait before an act it cannot take back (docs/devices.md,
 * "Before an act that cannot be undone"): a merge, a push, a secret use, or
 * telling a computer that runs work what was kept, so it forgets it. Each
 * waits until the home's own disk and every computer in reach that keeps a
 * copy hold the record so far, so a home after a power cut, or a computer
 * that takes over, finds the act recorded and checks instead of repeating it.
 */
export class SettledBeforeAct {
  private wait: (() => Promise<void>) | null = null;
  private disk: (() => Promise<void>) | null = null;
  /**
   * Two homes answer with one number (docs/devices.md, "Two homes with one
   * number"): every act waits until the captain keeps one. This home goes on
   * with the act once kept, or stops before it once it steps down.
   */
  private held: { released: Promise<void>; release: () => void } | null = null;

  hold(on: boolean): void {
    if (on && !this.held) {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.held = { released, release };
    } else if (!on && this.held) {
      this.held.release();
      this.held = null;
    }
  }

  /** The copies' own wait while they run; null when they stop. */
  follow(wait: (() => Promise<void>) | null): void {
    this.wait = wait;
  }

  /** The wait for the home's own record on the disk (`OnDisk.saved`). */
  keptOnDisk(saved: () => Promise<void>): void {
    this.disk = saved;
  }

  /** Resolves once the disk and the copies in reach hold every change so far; never rejects. */
  async settled(): Promise<void> {
    while (this.held) await this.held.released;
    await Promise.all([this.onDisk(), this.copies()]);
  }

  private async onDisk(): Promise<void> {
    const disk = this.disk;
    if (!disk) return;
    try {
      await disk();
    } catch (error) {
      // A refusing disk logs and lets the act go on: holding every merge and push on a failing
      // disk costs more than the one a power cut right then could forget.
      console.warn(
        `[standby] the disk did not confirm the record before an act, which goes on: ${String(error)}`,
      );
    }
  }

  private async copies(): Promise<void> {
    const wait = this.wait;
    if (!wait) return;
    try {
      await wait();
    } catch (error) {
      console.warn(`[standby] the copies' wait failed before an act: ${String(error)}`);
    }
  }
}
