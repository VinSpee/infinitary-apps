import type { TerminalSize } from "@shared/terminals";

const ESC = "\x1b";
/** An unfinished sequence longer than this is passed on as it is: no screen program writes one. */
const HELD_CHARS = 64 * 1024;

type Reading = "text" | "escape" | "intermediate" | "control" | "string" | "string-escape";

/**
 * Passes on a shell's output only up to the end of its last whole escape
 * sequence and holds the rest for the next piece. So every point the log and
 * the kept screen share lies between sequences, and a snapshot taken there
 * goes on with plain text, never the tail of a sequence its window did not see.
 */
export class WholeSequences {
  private held = "";
  private reading: Reading = "text";

  take(piece: string): string {
    const text = this.held + piece;
    let whole = this.reading === "text" ? this.held.length : 0;
    for (let at = this.held.length; at < text.length; at++) {
      this.reading = step(this.reading, text[at] as string);
      if (this.reading === "text") whole = at + 1;
    }
    const last = text.charCodeAt(whole - 1);
    // The first half of a character past U+FFFF waits for its second half.
    if (whole === text.length && last >= 0xd800 && last <= 0xdbff) whole -= 1;
    if (text.length - whole > HELD_CHARS) return this.rest(text);
    this.held = text.slice(whole);
    return text.slice(0, whole);
  }

  /** What is still held, once the shell ended and nothing more can finish it. */
  rest(text = this.held): string {
    this.held = "";
    this.reading = "text";
    return text;
  }
}

/** One character read as a terminal's parser reads it (ECMA-48). */
function step(reading: Reading, char: string): Reading {
  const code = char.charCodeAt(0);
  // CAN and SUB end any sequence; ESC starts a new one, or ends a string with the "\" after it.
  if (code === 0x18 || code === 0x1a) return "text";
  if (char === ESC) return reading === "string" ? "string-escape" : "escape";
  switch (reading) {
    case "text":
      if (code === 0x9b) return "control";
      return code === 0x90 || code === 0x98 || (code >= 0x9d && code <= 0x9f) ? "string" : "text";
    case "string":
      return char === "\x07" || code === 0x9c ? "text" : "string";
    case "string-escape":
      if (char === "\\") return "text";
      return step("escape", char);
    case "escape":
      if (char === "[") return "control";
      if ("]PX^_".includes(char)) return "string";
      if (code >= 0x20 && code <= 0x2f) return "intermediate";
      return code < 0x20 ? "escape" : "text";
    case "intermediate":
      return code < 0x30 ? "intermediate" : "text";
    case "control":
      return code >= 0x40 && code <= 0x7e ? "text" : "control";
  }
}

type Piece = TerminalSize & { from: number; text: string };

/**
 * What a shell wrote, in order, each piece with the size it was written at,
 * counted in characters from the start. It lives in this computer's memory
 * and drops its oldest pieces past `keep` characters, a 64th of it at a time.
 */
export class TerminalLog {
  private pieces: Piece[] = [];
  private kept = 0;
  end = 0;

  constructor(private readonly keep: number) {}

  /** The oldest character still kept. */
  get start(): number {
    return this.pieces[0]?.from ?? this.end;
  }

  append(text: string, { cols, rows }: TerminalSize): void {
    if (!text) return;
    const last = this.pieces.at(-1);
    if (
      last &&
      last.cols === cols &&
      last.rows === rows &&
      last.text.length + text.length <= this.keep / 64
    )
      last.text += text;
    else this.pieces.push({ from: this.end, text, cols, rows });
    this.end += text.length;
    this.kept += text.length;
    while (this.kept > this.keep && this.pieces.length > 1)
      this.kept -= (this.pieces.shift() as Piece).text.length;
  }

  /** What follows `after`, up to `max` characters and the next change of size; `after` is kept. */
  read(after: number, max: number): (TerminalSize & { to: number; data: string }) | undefined {
    const first = this.pieces.findIndex((piece) => piece.from + piece.text.length > after);
    if (first < 0) return undefined;
    const { cols, rows } = this.pieces[first] as Piece;
    let data = "";
    for (const piece of this.pieces.slice(first)) {
      if (piece.cols !== cols || piece.rows !== rows || data.length >= max) break;
      const skip = Math.max(0, after - piece.from);
      data += piece.text.slice(skip, skip + max - data.length);
    }
    return { cols, rows, data, to: after + data.length };
  }
}
