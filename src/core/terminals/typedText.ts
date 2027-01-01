import { outputTail, TERMINAL_OUTPUT_LINES } from "@shared/terminalStep";
import type { IBuffer, IMarker, Terminal } from "@xterm/headless";

/** A typed line shorter than this is a word any output may hold, such as "yes". */
const WORD_CHARS = 4;
const TYPED_LINES = 200;
/** What stands where a command printed back a whole line the person typed. */
const HIDDEN = "•••";

/** Where on the kept screen the person began typing a line, and the characters they typed on it. */
type Typed = { line: IMarker; column: number; chars: Set<string> };

/**
 * What the person typed into one terminal, held in memory only so that it
 * never reaches the step's thread with the output (docs/terminals.md, "What
 * is kept"): an echoed line goes from where its typing began, and a line the
 * command prints back whole is hidden where it stands.
 */
export class TypedText {
  private readonly typed: Typed[] = [];
  private readonly lines = new Set<string>();
  private current = "";

  /** Called with the screen drawn up to now and before `data` reaches the shell. */
  note(screen: Terminal, data: string): void {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the keys a terminal sends
    const plain = data.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|.)/g, "");
    for (const char of plain) {
      if (char === "\r" || char === "\n") this.endLine();
      else if (char === "\x7f" || char === "\b")
        this.current = [...this.current].slice(0, -1).join("");
      else if (char === "\x15" || char === "\x03") this.current = "";
      else if (char >= " ") {
        this.current += char;
        this.mark(screen)?.chars.add(char);
      }
    }
  }

  private endLine(): void {
    const line = this.current.trim();
    this.current = "";
    if (line.length < WORD_CHARS) return;
    this.lines.add(line);
    if (this.lines.size > TYPED_LINES)
      this.lines.delete(this.lines.values().next().value as string);
  }

  private mark(screen: Terminal): Typed | undefined {
    const buffer = screen.buffer.active;
    // A program that takes the whole screen leaves nothing of it in the output.
    if (buffer.type !== "normal") return undefined;
    const cursor = buffer.baseY + buffer.cursorY;
    const row = firstRow(buffer, cursor);
    const column = (cursor - row) * screen.cols + buffer.cursorX;
    const known = this.typed.find(({ line }) => !line.isDisposed && line.line === row);
    if (known) {
      known.column = Math.min(known.column, column);
      return known;
    }
    const line = screen.registerMarker(row - cursor);
    if (!line) return undefined;
    const typed = { line, column, chars: new Set<string>() };
    this.typed.push(typed);
    if (this.typed.length > TYPED_LINES) this.typed.shift()?.line.dispose();
    return typed;
  }

  /** The last lines of the output as a person reads them, without what was typed. */
  tail(screen: Terminal): string {
    const buffer = screen.buffer.normal;
    const lines: string[] = [];
    let row = buffer.length - 1;
    while (row >= 0 && lines.length <= TERMINAL_OUTPUT_LINES) {
      const first = firstRow(buffer, row);
      let text = this.withoutTyped(buffer, first, row, screen.cols);
      for (const typed of this.lines) text = text.replaceAll(typed, HIDDEN);
      if (text || lines.length) lines.unshift(text);
      row = first - 1;
    }
    return outputTail(lines.join("\n"));
  }

  private withoutTyped(buffer: IBuffer, first: number, last: number, cols: number): string {
    const upTo = (rows: number, column: number) => {
      let text = "";
      for (let at = first; at < first + rows; at++)
        text += buffer.getLine(at)?.translateToString(false) ?? "";
      return text + (buffer.getLine(first + rows)?.translateToString(false, 0, column) ?? "");
    };
    const whole = upTo(last - first, cols).trimEnd();
    const typed = this.typed.find(({ line }) => !line.isDisposed && line.line === first);
    if (!typed) return whole;
    const before = upTo(Math.floor(typed.column / cols), typed.column % cols);
    // A hidden prompt echoes nothing, so what follows it there is the command's own.
    const echoed = whole.at(before.length);
    return echoed !== undefined && typed.chars.has(echoed) ? before.trimEnd() : whole;
  }
}

/** The row a line that wrapped onto `row` starts on. */
function firstRow(buffer: IBuffer, row: number): number {
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
  return first;
}
