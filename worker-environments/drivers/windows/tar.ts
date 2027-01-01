/**
 * The few tar forms image layers and Linux root folders use. A name in an
 * archive is bytes, so every path here is a string with one character for
 * each byte ("latin1"), and comes out as the bytes it came in as.
 */

export type EntryType = "file" | "link" | "symlink" | "char" | "block" | "folder" | "fifo";

export type Entry = {
  path: string;
  type: EntryType;
  mode: number;
  uid: number;
  gid: number;
  mtime: number;
  /** Bytes of a file's content; 0 for every other type. */
  size: number;
  /** Where a link or a symlink leads. */
  target: string;
  major: number;
  minor: number;
  /** Extended attributes by name, such as a program's capabilities. */
  attributes: Record<string, string>;
};

const BLOCK = 512;
const TYPES: Record<string, EntryType> = {
  "\0": "file",
  "0": "file",
  "7": "file",
  "1": "link",
  "2": "symlink",
  "3": "char",
  "4": "block",
  "5": "folder",
  "6": "fifo",
};
const FLAGS = Object.fromEntries(
  Object.entries(TYPES).map(([flag, type]) => [type, flag]),
) as Record<EntryType, string>;
FLAGS.file = "0";
const ATTRIBUTE = "SCHILY.xattr.";
/** Names and attributes are short; a header that claims more is not an image's. */
const LONGEST_HEADER = 2 ** 20;

/** Reads a stream in exact lengths. */
class Bytes {
  readonly #source: AsyncIterator<Buffer>;
  #held: Buffer = Buffer.alloc(0);

  constructor(source: AsyncIterable<Buffer>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  /** The next bytes, `length` at most, or undefined at the end. */
  async some(length: number): Promise<Buffer | undefined> {
    while (this.#held.length === 0) {
      const { value, done } = await this.#source.next();
      if (done) return undefined;
      this.#held = value;
    }
    const part = this.#held.subarray(0, length);
    this.#held = this.#held.subarray(part.length);
    return part;
  }

  async exactly(length: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let left = length; left > 0; ) {
      const part = await this.some(left);
      if (!part) throw new Error("the archive ends early");
      parts.push(part);
      left -= part.length;
    }
    return Buffer.concat(parts);
  }
}

const text = (block: Buffer, at: number, length: number) => {
  const field = block.subarray(at, at + length);
  const end = field.indexOf(0);
  return field.toString("latin1", 0, end < 0 ? length : end);
};

/** Octal digits, or a big-endian number where they were too few for it. */
function number(block: Buffer, at: number, length: number): number {
  const first = block[at] as number;
  if (first & 0x80) {
    let value = first & 0x7f;
    for (let index = at + 1; index < at + length; index++)
      value = value * 256 + (block[index] as number);
    return value;
  }
  return Number.parseInt(text(block, at, length).trim() || "0", 8);
}

function checksum(block: Buffer): number {
  let sum = 0;
  for (let index = 0; index < BLOCK; index++) {
    sum += index >= 148 && index < 156 ? 32 : (block[index] as number);
  }
  return sum;
}

/** A pax header's records: "<length> <name>=<value>\n", the length counting itself. */
function records(data: Buffer): Map<string, string> {
  const found = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at);
    const length = Number(data.toString("latin1", at, space));
    if (space < 0 || !(length > 0)) throw new Error("an archive's header cannot be read");
    const record = data.toString("latin1", space + 1, at + length - 1);
    const equals = record.indexOf("=");
    found.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return found;
}

export type Read = {
  entry: Entry;
  /** The file's content. What is not read of it is passed over. */
  content: AsyncIterable<Buffer>;
};

/** The entries of an archive, in its order. */
export async function* readTar(source: AsyncIterable<Buffer>): AsyncGenerator<Read> {
  const bytes = new Bytes(source);
  let everywhere = new Map<string, string>();
  let next = new Map<string, string>();
  for (;;) {
    const first = await bytes.some(BLOCK);
    if (!first) return;
    const block =
      first.length === BLOCK
        ? first
        : Buffer.concat([first, await bytes.exactly(BLOCK - first.length)]);
    if (block.every((byte) => byte === 0)) {
      // Read to the end, so that whoever writes the stream is not left waiting.
      while (await bytes.some(2 ** 20));
      return;
    }
    if (number(block, 148, 8) !== checksum(block)) throw new Error("the archive is damaged");
    const flag = String.fromCharCode(block[156] as number);
    const own = number(block, 124, 12);

    if ("xgLK".includes(flag)) {
      if (own > LONGEST_HEADER) throw new Error("an archive's header is too long");
      const data = (await bytes.exactly(Math.ceil(own / BLOCK) * BLOCK)).subarray(0, own);
      if (flag === "x") next = new Map([...next, ...records(data)]);
      else if (flag === "g") everywhere = new Map([...everywhere, ...records(data)]);
      else next.set(flag === "L" ? "path" : "linkpath", text(data, 0, own));
      continue;
    }

    const said = new Map([...everywhere, ...next]);
    next = new Map();
    const type = TYPES[flag];
    if (!type) throw new Error(`the archive holds an entry of an unknown type (${flag})`);
    const size = Number(said.get("size") ?? own);
    // Only the POSIX form has a prefix; the GNU form keeps times there.
    const prefix = block.toString("latin1", 257, 263) === "ustar\0" ? text(block, 345, 155) : "";
    const name = text(block, 0, 100);
    const entry: Entry = {
      path: said.get("path") ?? (prefix ? `${prefix}/${name}` : name),
      type: type === "file" && name.endsWith("/") ? "folder" : type,
      mode: number(block, 100, 8) & 0o7777,
      uid: Number(said.get("uid") ?? number(block, 108, 8)),
      gid: Number(said.get("gid") ?? number(block, 116, 8)),
      mtime: Math.floor(Number(said.get("mtime") ?? number(block, 136, 12))),
      size: type === "file" ? size : 0,
      target: said.get("linkpath") ?? text(block, 157, 100),
      major: number(block, 329, 8),
      minor: number(block, 337, 8),
      attributes: Object.fromEntries(
        [...said]
          .filter(([record]) => record.startsWith(ATTRIBUTE))
          .map(([record, value]) => [record.slice(ATTRIBUTE.length), value]),
      ),
    };
    // A hard link can name a size and still carry no content.
    let left = type === "link" || type === "symlink" ? 0 : size;
    const padding = (BLOCK - (left % BLOCK)) % BLOCK;
    const content = async function* () {
      while (left > 0) {
        const part = await bytes.some(left);
        if (!part) throw new Error("the archive ends early");
        left -= part.length;
        yield part;
      }
    };
    yield { entry, content: content() };
    for (;;) {
      if (left === 0) break;
      const part = await bytes.some(left);
      if (!part) throw new Error("the archive ends early");
      left -= part.length;
    }
    await bytes.exactly(padding);
  }
}

function putNumber(block: Buffer, at: number, length: number, value: number): void {
  const digits = Math.max(0, value).toString(8);
  if (digits.length < length) {
    block.write(digits.padStart(length - 1, "0"), at, "latin1");
    return;
  }
  let left = value;
  for (let index = at + length - 1; index > at; index--) {
    block[index] = left % 256;
    left = Math.floor(left / 256);
  }
  block[at] = 0x80;
}

function header(flag: string, entry: Entry, size: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(entry.path.slice(0, 100), 0, "latin1");
  putNumber(block, 100, 8, entry.mode);
  putNumber(block, 108, 8, entry.uid);
  putNumber(block, 116, 8, entry.gid);
  putNumber(block, 124, 12, size);
  putNumber(block, 136, 12, entry.mtime);
  block.write(flag, 156, "latin1");
  block.write(entry.target.slice(0, 100), 157, "latin1");
  block.write("ustar  \0", 257, "latin1");
  putNumber(block, 329, 8, entry.major);
  putNumber(block, 337, 8, entry.minor);
  block.write(`${checksum(block).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}

const padded = (data: Buffer) =>
  Buffer.concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);

/** A record's length counts its own digits. */
function record(name: string, value: string): string {
  const rest = ` ${name}=${value}\n`;
  let length = rest.length;
  while (`${length}${rest}`.length !== length) length = `${length}${rest}`.length;
  return `${length}${rest}`;
}

const EXTRA: Omit<Entry, "path"> = {
  type: "file",
  mode: 0o644,
  uid: 0,
  gid: 0,
  mtime: 0,
  size: 0,
  target: "",
  major: 0,
  minor: 0,
  attributes: {},
};

/**
 * One entry's header, and what must stand before it. A long name takes GNU's
 * form, which holds plain bytes: the POSIX one is text, and a reader in the C
 * locale, as WSL's import is, cannot convert it.
 */
export function entryHeader(entry: Entry): Buffer {
  const before = (flag: string, path: string, data: Buffer) => [
    header(flag, { ...EXTRA, path }, data.length),
    padded(data),
  ];
  const long = (flag: string, name: string) =>
    name.length > 100 ? before(flag, "././@LongLink", Buffer.from(`${name}\0`, "latin1")) : [];
  const attributes = Object.entries(entry.attributes)
    .map(([name, value]) => record(`${ATTRIBUTE}${name}`, value))
    .join("");
  return Buffer.concat([
    ...(attributes ? before("x", "attributes", Buffer.from(attributes, "latin1")) : []),
    ...long("K", entry.target),
    ...long("L", entry.path),
    header(FLAGS[entry.type], entry, entry.size),
  ]);
}

export const contentPadding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
export const ARCHIVE_END = Buffer.alloc(BLOCK * 2);

/** A file, folder or symlink of our own to put in an archive. */
export const ownEntry = (path: string, more: Partial<Entry> = {}): Entry => ({
  ...EXTRA,
  path,
  ...more,
});
