import { randomBytes } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import { promisify } from "node:util";
import { inflateRaw, zstdDecompress } from "node:zlib";

const inflate = promisify(inflateRaw);
const unzstd = promisify(zstdDecompress);

const MIB = 2 ** 20;
const FOOTER = 512;

/**
 * The last 512 bytes that make a plain copy of a disk a fixed VHD, the one
 * form Windows' own tools read that needs nothing else written.
 */
export function vhdFooter(size: number, id: Buffer = randomBytes(16)): Buffer {
  const footer = Buffer.alloc(FOOTER);
  footer.write("conectix", 0, "latin1");
  footer.writeUInt32BE(2, 8);
  footer.writeUInt32BE(0x00010000, 12);
  footer.fill(0xff, 16, 24);
  footer.write("wenv", 28, "latin1");
  footer.writeUInt32BE(0x00010000, 32);
  footer.write("Wi2k", 36, "latin1");
  footer.writeBigUInt64BE(BigInt(size), 40);
  footer.writeBigUInt64BE(BigInt(size), 48);
  footer.writeUInt32BE(geometry(size / 512), 56);
  footer.writeUInt32BE(2, 60);
  id.copy(footer, 68, 0, 16);
  let sum = 0;
  for (const byte of footer) sum += byte;
  footer.writeUInt32BE(~sum >>> 0, 64);
  return footer;
}

/** Cylinders, heads and sectors, by the VHD specification's own steps. */
function geometry(all: number): number {
  const sectors = Math.min(all, 65_535 * 16 * 255);
  let perTrack = 255;
  let heads = 16;
  let tracks = Math.floor(sectors / perTrack);
  if (sectors < 65_535 * 16 * 63) {
    perTrack = 17;
    tracks = Math.floor(sectors / perTrack);
    heads = Math.max(4, Math.floor((tracks + 1023) / 1024));
    if (tracks >= heads * 1024 || heads > 16) {
      perTrack = 31;
      heads = 16;
      tracks = Math.floor(sectors / perTrack);
    }
    if (tracks >= heads * 1024) {
      perTrack = 63;
      heads = 16;
      tracks = Math.floor(sectors / perTrack);
    }
  }
  return ((Math.floor(tracks / heads) << 16) | (heads << 8) | perTrack) >>> 0;
}

export const wholeMiB = (size: number) => Math.ceil(size / MIB) * MIB;

/** Writes a stream as a fixed VHD whose disk holds it from its first byte. */
export async function streamToVhd(source: AsyncIterable<Buffer>, path: string): Promise<void> {
  const file = await open(path, "w");
  try {
    let size = 0;
    for await (const part of source) {
      await file.write(part, 0, part.length, size);
      size += part.length;
    }
    const whole = wholeMiB(size);
    await file.write(vhdFooter(whole), 0, FOOTER, whole);
  } finally {
    await file.close();
  }
}

/** Where one cluster of a qcow2 image is: nowhere, plain, or packed. */
type Place = { at: number; length: number; packed: boolean } | undefined;

/**
 * A qcow2 image, the form Linux vendors publish their machines in and Windows
 * reads nothing of. Only what a published image has: no backing file, no
 * encryption and no snapshots.
 */
export async function* readQcow2(
  file: FileHandle,
): AsyncGenerator<{ at: number; data: Buffer }, number> {
  const read = async (at: number, length: number) => {
    const data = Buffer.alloc(length);
    const { bytesRead } = await file.read(data, 0, length, at);
    return data.subarray(0, bytesRead);
  };
  const header = await read(0, 112);
  if (header.readUInt32BE(0) !== 0x514649fb) throw new Error("this is no qcow2 image");
  const version = header.readUInt32BE(4);
  const bits = header.readUInt32BE(20);
  const size = Number(header.readBigUInt64BE(24));
  const entries = header.readUInt32BE(36);
  const table = Number(header.readBigUInt64BE(40));
  // Bit 3 of these only says that the compression is named, below.
  const needs = version >= 3 ? header.readBigUInt64BE(72) & ~8n : 0n;
  if (header.readBigUInt64BE(8) !== 0n || header.readUInt32BE(32) !== 0 || needs !== 0n) {
    throw new Error("this qcow2 image needs more than its own bytes");
  }
  const zstd = version >= 3 && header.readUInt32BE(100) > 104 && header[104] === 1;
  const cluster = 2 ** bits;
  const sectorsFrom = BigInt(62 - (bits - 8));

  const place = (entry: bigint): Place => {
    if (entry & (1n << 62n)) {
      const at = Number(entry & ((1n << sectorsFrom) - 1n));
      const sectors = Number((entry & ((1n << 62n) - 1n)) >> sectorsFrom) + 1;
      return { at, length: sectors * 512 - (at % 512), packed: true };
    }
    const at = Number(entry & 0x00fffffffffffe00n);
    return at === 0 || entry & 1n ? undefined : { at, length: cluster, packed: false };
  };

  const top = await read(table, entries * 8);
  for (let index = 0; index < entries; index++) {
    const second = Number(top.readBigUInt64BE(index * 8) & 0x00fffffffffffe00n);
    if (second === 0) continue;
    const places = await read(second, cluster);
    for (let slot = 0; slot < cluster / 8; slot++) {
      const found = place(places.readBigUInt64BE(slot * 8));
      const at = (index * (cluster / 8) + slot) * cluster;
      if (!found || at >= size) continue;
      const stored = await read(found.at, found.length);
      let data = stored;
      if (found.packed) {
        // The packed bytes end inside their last sector, and what follows them is another cluster's.
        data = zstd
          ? await unzstd(stored, { maxOutputLength: cluster })
          : await inflate(stored, { maxOutputLength: cluster });
        if (data.length !== cluster) throw new Error("a part of the qcow2 image is damaged");
      }
      yield { at, data: data.subarray(0, Math.min(cluster, size - at)) };
    }
  }
  return size;
}

/** Writes a qcow2 image's disk as a fixed VHD. */
export async function qcow2ToVhd(from: string, to: string): Promise<void> {
  const image = await open(from, "r");
  const disk = await open(to, "w");
  try {
    const parts = readQcow2(image);
    for (;;) {
      const { value, done } = await parts.next();
      if (done) {
        const whole = wholeMiB(value);
        await disk.write(vhdFooter(whole), 0, FOOTER, whole);
        return;
      }
      await disk.write(value.data, 0, value.data.length, value.at);
    }
  } finally {
    await disk.close();
    await image.close();
  }
}
