import { createHash } from "node:crypto";

/**
 * Text as long as `bytes` that stays most of its size on a connection that
 * compresses, as a picture inside a card does: base64 of bytes with no
 * pattern, the same ones for one `seed`. A repeated line packs to almost
 * nothing, so a slow link would carry any length of it at once.
 */
export function denseText(bytes: number, seed = "harbour"): string {
  return createHash("shake256", { outputLength: Math.ceil((bytes * 3) / 4) })
    .update(seed)
    .digest("base64")
    .slice(0, bytes);
}
