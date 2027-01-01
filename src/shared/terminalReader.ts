import type { TerminalRead, TerminalScreen, TerminalSize } from "./terminals";

/** What a window draws next: its terminal takes this size, then these characters. */
export type TerminalDraw = TerminalSize & { data: string };

/**
 * Clears a terminal from inside the characters it draws (RIS), so it also
 * ends a sequence the last answer stopped in the middle of.
 */
const CLEAR = "\x1bc";

/**
 * How far one window got through what a shell wrote (docs/terminals.md,
 * "Nothing lost, nothing twice"). A window asks for what follows, so a link
 * that drops, an answer that never came or one that came late costs only
 * another ask: an answer that does not start where this window stands draws
 * nothing.
 */
export class TerminalReader {
  private at = 0;
  private size: TerminalSize;

  constructor(size: TerminalSize) {
    this.size = size;
  }

  next(run: string, waitMs: number): TerminalRead {
    return { ...this.size, run, after: this.at, waitMs };
  }

  take(answer: TerminalScreen): TerminalDraw | undefined {
    const fits = answer.snapshot ? answer.to > this.at : answer.from === this.at;
    if (!fits) return undefined;
    this.at = answer.to;
    this.size = { cols: answer.cols, rows: answer.rows };
    return { data: answer.snapshot ? CLEAR + answer.data : answer.data, ...this.size };
  }
}
