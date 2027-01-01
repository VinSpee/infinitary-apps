/**
 * The keys a crewmate can press in its task browser (`infinitary-browser-axi press`),
 * one closed list both the command and the host read.
 */
export const BROWSER_KEYS = [
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
] as const;

export type BrowserKey = (typeof BROWSER_KEYS)[number];

/** A key as the page's key events name it: `keyCode` is the event's legacy number, `text` what it types. */
export type KeyStroke = {
  key: string;
  code: string;
  keyCode: number;
  shift?: boolean;
  text?: string;
};

/** How many characters `HostBrowserPage.typeKeys` typed, and what stopped it short of all of them. */
export type HostTyped = { typed: number; stopped?: "focus" | "password" | "time" };

/** The US layout's keys that type a character: the key, its legacy number, then what it types alone and with Shift. */
// i18n-exempt: the key events' own code names, the same in every language
const US_LAYOUT: readonly (readonly [code: string, keyCode: number, types: string])[] = [
  ["Space", 32, " "],
  ["Digit0", 48, "0)"],
  ["Digit1", 49, "1!"],
  ["Digit2", 50, "2@"],
  ["Digit3", 51, "3#"],
  ["Digit4", 52, "4$"],
  ["Digit5", 53, "5%"],
  ["Digit6", 54, "6^"],
  ["Digit7", 55, "7&"],
  ["Digit8", 56, "8*"],
  ["Digit9", 57, "9("],
  ...Array.from("abcdefghijklmnopqrstuvwxyz", (letter, at) => {
    const capital = letter.toUpperCase();
    return [`Key${capital}`, 65 + at, letter + capital] as const;
  }),
  ["Semicolon", 186, ";:"],
  ["Equal", 187, "=+"],
  ["Comma", 188, ",<"],
  ["Minus", 189, "-_"],
  ["Period", 190, ".>"],
  ["Slash", 191, "/?"],
  ["Backquote", 192, "`~"],
  ["BracketLeft", 219, "[{"],
  ["Backslash", 220, "\\|"],
  ["BracketRight", 221, "]}"],
  ["Quote", 222, "'\""],
];

const STROKES: ReadonlyMap<string, KeyStroke> = new Map(
  US_LAYOUT.flatMap(([code, keyCode, types]) =>
    Array.from(types, (key, at): [string, KeyStroke] => [
      key,
      { key, code, keyCode, text: key, ...(at === 1 ? { shift: true } : {}) },
    ]),
  ),
);

/**
 * The key that types a character. One the US layout has no key for, such as
 * é or an emoji, names no key, as from an on-screen keyboard, and still
 * types itself.
 */
export function strokeOf(character: string): KeyStroke {
  return STROKES.get(character) ?? { key: character, code: "", keyCode: 0, text: character };
}
