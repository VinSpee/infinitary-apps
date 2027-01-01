import { constants, deflateRawSync } from "node:zlib";
import type { PerMessageDeflateOptions } from "ws";

/** The shortest message worth compressing: a shorter one saves too little for the trouble. */
const LEAST_BYTES = 1024;

/**
 * How messages between computers are compressed (docs/connection.md,
 * "Compression"): both ends offer it, and a connection either end does not
 * offer it on carries messages as they are, so an older version needs
 * nothing.
 *
 * Nothing is kept between messages, on either side. A message packed
 * against the ones before it is shorter when it repeats them, so its length
 * would tell someone watching the encrypted link what they held.
 *
 * Level 1 is zlib's fastest, since every long message waits for its packing.
 * The local door (`localDoor.ts`) never leaves its computer and standby
 * copies (`standby/peers.ts`) are packed already, so neither uses this.
 */
export const MESSAGE_COMPRESSION = {
  threshold: LEAST_BYTES,
  zlibDeflateOptions: { level: constants.Z_BEST_SPEED },
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
} satisfies PerMessageDeflateOptions;

/**
 * The longest piece of a frame on a connection that compresses, before
 * compression. Long enough that packing each by itself costs a long frame
 * little, and short enough to pack a second time for its length
 * (`sizeOnWire`).
 */
export const PACKED_PIECE_BYTES = 16 * 1024;

/**
 * The most that goes ahead of an answer on a connection that compresses, in
 * bytes before compression. All of it may go in one turn of the thread that
 * also takes clicks, and packing it for its length takes that thread about
 * 7 ms where it packs badly, against 117 ms for the 16 MiB a home lets go
 * ahead otherwise; a push to several windows pays that for each.
 */
export const PACKED_AHEAD_BYTES = 1024 * 1024;

/**
 * How many bytes `data` takes on a connection that compresses, for pacing:
 * the socket packs it later and never says how long it came out. Packed
 * whole, never judged by samples: those pack worse than the piece does, so
 * text would read as a faster link than it is, and a click sent once pictures
 * follow it would wait behind too many of them.
 */
export function sizeOnWire(data: Buffer): number {
  if (data.length < LEAST_BYTES) return data.length;
  return Math.min(data.length, deflateRawSync(data, MESSAGE_COMPRESSION.zlibDeflateOptions).length);
}
