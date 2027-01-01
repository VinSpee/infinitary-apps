import { KEY_FORMATS } from "@shared/keyFormats";

/** What a key a signed-in task browser hides reads as, in place. */
export const KEY_HIDDEN = "[key hidden]";

/** The text with each key in a known format hidden; `found` hears each one. */
export function hideKeys(text: string, found?: (key: string) => void): string {
  let out = text;
  for (const pattern of Object.values(KEY_FORMATS))
    out = out.replace(pattern, (key) => {
      found?.(key);
      return KEY_HIDDEN;
    });
  return out;
}
