import { createHash, randomBytes } from "node:crypto";
import { hideKeys, KEY_HIDDEN } from "../keyFormats";

/**
 * The values a task's browser has hidden from its crewmate, so each stays
 * hidden in every later answer of that browser: in words, and in an address,
 * which no shape is judged in (docs/task-browser.md, "A signed-in page").
 * One browser has one, for as long as it runs, since an address outlives the
 * words beside it: in the network list, or on the browser's other page.
 *
 * It keeps a digest of each value, keyed by a secret of its own, and never
 * the value. A value is found again only whole: between characters that are
 * no letter or digit, in any case, since a host's name is always small
 * letters.
 */

/** The shortest value kept: a shorter one is too often an ordinary number or word elsewhere. */
const VALUE_MIN = 6;
/** Values one browser keeps before its oldest go. */
const VALUES_KEPT = 20_000;
/**
 * A site chooses its values and its addresses, so what one costs to read is
 * bounded, and what lies past a bound reads hidden. A value is looked for
 * only where its first `VALUE_MIN` characters stand. One longer than
 * `WHOLE_LENGTH`, or past `LENGTHS_KEPT` lengths with one such start, is kept
 * by its first 16 to `WHOLE_LENGTH` characters, and hides all that follows
 * them up to a space: enough of it that no ordinary word starts the same.
 */
const WHOLE_LENGTH = 256;
const LENGTHS_KEPT = 16;
/** The fewest characters a value is known by when it is not kept whole; a shorter one always is. */
const HEAD_MIN = 16;
/** Layers of escapes read in an address. */
const LAYERS_READ = 5;
/** The longest address read past its site. */
const ADDRESS_LENGTH = 16_384;
/** The most digits looked for in a code written in spaced groups. */
const SPACED_LENGTH = 64;

const LEADING = /^[^A-Za-z0-9]+/;
const TRAILING = /[^A-Za-z0-9]+$/;
const TOKEN = /[^\s"'<>]+/g;
const RUN_START = /[a-z0-9]+/g;
const LETTER_OR_DIGIT = /[a-z0-9]/;
/** A code in spaced groups of digits, as `recoveryCodes.ts` reads one. */
const SPACED = /(?<![a-z0-9])\d{3,5}(?: \d{3,5})+(?![a-z0-9])/g;
const ESCAPE = /%[0-9A-Fa-f]{2}/;
/** An address that holds its own content, alone or among words. */
const DATA = /(?:^data:(?=\S)|\bdata:[^\s,"'<>]{0,200},).*/gi;
// i18n-exempt: served only to the crewmate's model
const DATA_KIND = "(data: address)";
/** An address up to its path. */
const SITE = /^[a-z][a-z0-9+.-]{0,30}:\/\/[^/?#\s]{1,255}(?=[/?#])/i;

/** In small letters, each character keeping its place, which `toLowerCase` does not promise. */
const small = (text: string) => text.replace(/[A-Z]+/g, (run) => run.toLowerCase());

/** A text with each escape, such as `%2D`, read as one character, and where each stood in it. Past `%7F` only that it is no letter or digit counts. */
function unescaped(text: string): { text: string; at: number[] } {
  let read = "";
  const at: number[] = [];
  for (let index = 0; index < text.length; ) {
    const code = ESCAPE.test(text.slice(index, index + 3));
    read += code
      ? String.fromCharCode(Number.parseInt(text.slice(index + 1, index + 3), 16))
      : text[index];
    at.push(index);
    index += code ? 3 : 1;
  }
  at.push(text.length);
  return { text: read, at };
}

type Span = { start: number; end: number };

/** The text with each span hidden, two that overlap as one. */
function covered(text: string, spans: readonly Span[]): string {
  let out = "";
  let from = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    if (start >= from) out += text.slice(from, start) + KEY_HIDDEN;
    from = Math.max(from, end);
  }
  return out + text.slice(from);
}

export class HiddenValues {
  private readonly secret = randomBytes(32);
  /** Each value's digest, with its start's digest and its length, oldest first. */
  private readonly digests = new Map<string, { start: string; length: number }>();
  /** How many kept values have each length, a head's below zero, by their start's digest. */
  private readonly starts = new Map<string, Map<number, number>>();
  /** The digests `noteForNow` alone gave. */
  private readonly passing = new Set<string>();

  note(value: string): void {
    this.keep(value, false);
  }

  /** Hide a value only until `forgetPassing`, for what a page not read yet may hold. */
  noteForNow(value: string): void {
    this.keep(value, true);
  }

  forgetPassing(): void {
    for (const digest of this.passing) this.drop(digest);
    this.passing.clear();
  }

  /** Words with every value kept here hidden. */
  hide(text: string): string {
    return covered(text, this.spans(text));
  }

  /**
   * An address with a key in a known format and every value kept here hidden,
   * written out or escaped. One that holds its content is given by its kind
   * alone, since that may be written in any way. `found` hears that a key was
   * hidden, never that the address was only cut.
   */
  hideAddress(address: string, found?: () => void): string {
    const read = address.replace(DATA, DATA_KIND).replace(TOKEN, (token) => {
      if (token.length <= ADDRESS_LENGTH) return token;
      const site = SITE.exec(token)?.[0];
      return site ? `${site}/${KEY_HIDDEN}` : KEY_HIDDEN;
    });
    const out = hideKeys(read, found);
    const spans = this.spans(out);
    // An address inside an address is escaped again, so each pass reads one layer.
    let text = out;
    let at = Array.from({ length: out.length + 1 }, (_, index) => index);
    const written = ({ start, end }: Span): Span => ({
      start: at[start] as number,
      end: at[end] as number,
    });
    for (let layer = 0; layer < LAYERS_READ && ESCAPE.test(text); layer += 1) {
      const next = unescaped(text);
      at = next.at.map((index) => at[index] as number);
      text = next.text;
      spans.push(...this.spans(text).map(written));
    }
    if (spans.length > 0) found?.();
    for (const token of text.matchAll(TOKEN))
      if (ESCAPE.test(token[0]))
        spans.push(written({ start: token.index, end: token.index + token[0].length }));
    return covered(out, spans);
  }

  private spans(text: string): Span[] {
    if (this.digests.size === 0) return [];
    const spans: Span[] = [];
    const read = small(text);
    for (const token of read.matchAll(TOKEN)) {
      const stop = token.index + token[0].length;
      let past = 0;
      for (const run of token[0].matchAll(RUN_START)) {
        const start = token.index + run.index;
        if (start < past) continue;
        const end = this.endOf(read, start, stop);
        if (end === undefined) continue;
        spans.push({ start, end });
        past = end;
      }
    }
    for (const line of read.matchAll(SPACED)) this.spaced(line[0], line.index, spans);
    return spans;
  }

  /** A value is kept without its spaces, so a code in spaced groups is looked for without them too. */
  private spaced(line: string, from: number, spans: Span[]): void {
    const groups = [...line.matchAll(/\d+/g)];
    for (const [first, { index }] of groups.entries()) {
      let code = "";
      for (const group of groups.slice(first, first + SPACED_LENGTH / 3)) {
        code += group[0];
        if (code.length > SPACED_LENGTH) break;
        if (code !== group[0] && this.endOf(code, 0, code.length) === code.length)
          spans.push({ start: from + index, end: from + group.index + group[0].length });
      }
    }
  }

  /** Where the longest value that starts here ends. */
  private endOf(read: string, start: number, stop: number): number | undefined {
    if (start + VALUE_MIN > stop) return undefined;
    const lengths = this.starts.get(this.digest(read.slice(start, start + VALUE_MIN)));
    if (!lengths) return undefined;
    // A head, kept under its length below zero, comes first: it hides the most.
    for (const length of [...lengths.keys()].sort((a, b) => Math.sign(a) - Math.sign(b) || b - a)) {
      const end = start + Math.abs(length);
      if (length < 0) {
        if (end <= stop && this.digests.has(`${this.digest(read.slice(start, end))} on`))
          return stop;
        continue;
      }
      if (end > stop || LETTER_OR_DIGIT.test(read[end] ?? "")) continue;
      if (this.digests.has(this.digest(read.slice(start, end)))) return end;
    }
    return undefined;
  }

  private digest(value: string): string {
    return createHash("sha256").update(this.secret).update(value).digest("base64");
  }

  /** Keep a value as the newest; one kept already never turns into one kept only for now. */
  private keep(value: string, forNow: boolean): void {
    const read = value
      .replace(/\s+/g, "")
      .replace(LEADING, "")
      .slice(0, WHOLE_LENGTH + 1);
    const kept = small(read.replace(TRAILING, ""));
    if (kept.length < VALUE_MIN) return;
    const start = this.digest(kept.slice(0, VALUE_MIN));
    const lengths = this.starts.get(start);
    const many = lengths && lengths.size >= LENGTHS_KEPT && !lengths.has(kept.length);
    const whole = read.length <= WHOLE_LENGTH && (kept.length < HEAD_MIN || !many);
    // A power of two, so the heads with one start have few lengths.
    const head =
      2 ** Math.floor(Math.log2(read.length > WHOLE_LENGTH ? WHOLE_LENGTH : kept.length));
    const digest = whole ? this.digest(kept) : `${this.digest(small(read).slice(0, head))} on`;
    if (this.digests.has(digest)) {
      if (forNow) return;
      this.drop(digest);
    }
    if (forNow) this.passing.add(digest);
    else this.passing.delete(digest);
    const length = whole ? kept.length : -head;
    this.digests.set(digest, { start, length });
    const counts = this.starts.get(start) ?? new Map<number, number>();
    counts.set(length, (counts.get(length) ?? 0) + 1);
    this.starts.set(start, counts);
    const [oldest] = this.digests.keys();
    if (oldest && this.digests.size > VALUES_KEPT) this.drop(oldest);
  }

  private drop(digest: string): void {
    const value = this.digests.get(digest);
    const counts = value && this.starts.get(value.start);
    if (!value || !counts) return;
    this.digests.delete(digest);
    const left = (counts.get(value.length) ?? 0) - 1;
    if (left > 0) counts.set(value.length, left);
    else counts.delete(value.length);
    if (counts.size === 0) this.starts.delete(value.start);
  }
}
