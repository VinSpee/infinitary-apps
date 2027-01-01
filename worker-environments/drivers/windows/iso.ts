const SECTOR = 2048;

const both16 = (value: number) => {
  const field = Buffer.alloc(4);
  field.writeUInt16LE(value, 0);
  field.writeUInt16BE(value, 2);
  return field;
};
const both32 = (value: number) => {
  const field = Buffer.alloc(8);
  field.writeUInt32LE(value, 0);
  field.writeUInt32BE(value, 4);
  return field;
};
const sectors = (size: number) => Math.max(1, Math.ceil(size / SECTOR));
const words = (text: string, length: number) => Buffer.from(text.padEnd(length), "latin1");
const zeros = (length: number) => Buffer.alloc(length);
/** 1 January 2000: a disc made twice from the same files is the same disc. */
const DAY = Buffer.from([100, 1, 1, 0, 0, 0, 0]);
const LONG_DAY = Buffer.concat([words("2000010100000000", 16), zeros(1)]);
const NO_DAY = Buffer.concat([words("0".repeat(16), 16), zeros(1)]);

function record(name: Buffer, at: number, size: number, folder: boolean): Buffer {
  const odd = name.length % 2 === 0 ? 1 : 0;
  return Buffer.concat([
    Buffer.from([33 + name.length + odd, 0]),
    both32(at),
    both32(size),
    DAY,
    Buffer.from([folder ? 2 : 0, 0, 0]),
    both16(1),
    Buffer.from([name.length]),
    name,
    zeros(odd),
  ]);
}

/**
 * A disc with a few files at its top, for the one reader it is for: cloud-init,
 * which looks for a disc of this label. Names stay as they are, where the
 * oldest form of the standard would write them in capitals.
 */
export function isoDisc(label: string, files: Record<string, string>): Buffer {
  const first = 21;
  const root = 20;
  let next = first;
  const placed = Object.entries(files).map(([name, text]) => {
    const data = Buffer.from(text);
    const at = next;
    next += sectors(data.length);
    return { name: Buffer.from(name, "latin1"), data, at };
  });
  const folder = Buffer.concat([
    record(Buffer.from([0]), root, SECTOR, true),
    record(Buffer.from([1]), root, SECTOR, true),
    ...placed.map(({ name, data, at }) => record(name, at, data.length, false)),
  ]);
  if (folder.length > SECTOR) throw new Error("too many files for one disc");
  const table = (write: "writeUInt32LE" | "writeUInt32BE") => {
    const entry = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    entry[write](root, 2);
    if (write === "writeUInt32LE") entry.writeUInt16LE(1, 6);
    else entry.writeUInt16BE(1, 6);
    return entry;
  };
  const tableAt = (at: number, write: "writeUInt32LE" | "writeUInt32BE") => {
    const field = zeros(4);
    field[write](at, 0);
    return field;
  };
  const about = Buffer.concat([
    Buffer.from([1]),
    words("CD001", 5),
    Buffer.from([1, 0]),
    words("LINUX", 32),
    words(label, 32),
    zeros(8),
    both32(next),
    zeros(32),
    both16(1),
    both16(1),
    both16(SECTOR),
    both32(10),
    tableAt(18, "writeUInt32LE"),
    zeros(4),
    tableAt(19, "writeUInt32BE"),
    zeros(4),
    record(Buffer.from([0]), root, SECTOR, true),
    words("", 128 * 4 + 37 * 3),
    LONG_DAY,
    LONG_DAY,
    NO_DAY,
    LONG_DAY,
    Buffer.from([1]),
  ]);
  const end = Buffer.concat([Buffer.from([255]), words("CD001", 5), Buffer.from([1])]);
  const disc = zeros(next * SECTOR);
  about.copy(disc, 16 * SECTOR);
  end.copy(disc, 17 * SECTOR);
  table("writeUInt32LE").copy(disc, 18 * SECTOR);
  table("writeUInt32BE").copy(disc, 19 * SECTOR);
  folder.copy(disc, root * SECTOR);
  for (const { data, at } of placed) data.copy(disc, at * SECTOR);
  return disc;
}
