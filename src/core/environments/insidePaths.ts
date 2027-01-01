import { posix, win32 } from "node:path";
import { hostPlatform } from "../platform";

/**
 * A Windows computer's paths inside a task's Linux. `C:\Users\me\x` is
 * `/c/Users/me/x` there, the name Git Bash gives it, so a crewmate reads one
 * form whether its commands run in Git Bash or inside. On a Mac and on Linux a
 * path is the same on both sides, and every function here gives it back.
 *
 * Linux allows names that Windows refuses or reads as something else, such as
 * `10:30.png`, `nul` or `notes.`. Each such letter stands here as the one
 * 0xF000 above it, as WSL and Cygwin write them on a Windows drive.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses them in a name, and Linux does not.
const REFUSED = /[\u0001-\u001f"*:<>?|\\]|[. ]$/g;
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?=\.| |:|$)/i;
const SHIFTED = /[\uf001-\uf07f]/g;
const SHIFT = 0xf000;

const shifted = (letter: string) => String.fromCharCode(letter.charCodeAt(0) + SHIFT);
const given = (letter: string) => String.fromCharCode(letter.charCodeAt(0) - SHIFT);
const nameHere = (name: string) =>
  name.replace(DEVICE, (device) => shifted(device) + device.slice(1)).replace(REFUSED, shifted);

/** Where a path of this computer is inside. */
export function insidePath(path: string, platform = hostPlatform()): string {
  if (platform !== "win32") return path;
  const whole = win32.resolve(path);
  if (!/^[A-Za-z]:\\/.test(whole)) {
    // i18n-exempt: said to the first mate and an agent
    throw new Error(`${path} is on no drive of this computer, so a task's Linux cannot hold it`);
  }
  const [drive = "", ...names] = whole.split("\\").filter(Boolean);
  const inside = names.map((name) => name.replace(SHIFTED, given));
  return `/${[drive.slice(0, -1).toLowerCase(), ...inside].join("/")}`;
}

/** Where a path inside is on this computer, or nothing when no file of this computer has that name inside. */
export function pathHere(path: string, platform = hostPlatform()): string | undefined {
  if (platform !== "win32") return path;
  const [, drive, rest = ""] = /^\/([a-z])(\/.*)?$/s.exec(path) ?? [];
  const names = rest.split("/").slice(1);
  const plain = names.every((name) => name !== "" && name !== "." && name !== "..");
  if (!drive || !(plain || rest === "/") || path.search(SHIFTED) >= 0) return undefined;
  return `${drive.toUpperCase()}:\\${names.map(nameHere).join("\\")}`;
}

/** A command's word with the path it is or ends with as it is inside, such as `--config=C:/x`. */
export const insideWord = (word: string, platform = hostPlatform()): string =>
  platform !== "win32"
    ? word
    : word.replace(
        /(^|[=:,])([A-Za-z]:[\\/].*)$/s,
        (_, before: string, path: string) => before + insidePath(path, platform),
      );

/** The file inside that a tool's words name, from the working copy: in either system's form on Windows. */
export function namedInside(words: string, cwd: string, platform = hostPlatform()): string {
  if (platform !== "win32") return posix.resolve(cwd, words);
  if (/^[A-Za-z]:[\\/]/.test(words)) return insidePath(words, platform);
  return posix.resolve(insidePath(cwd, platform), words.replaceAll("\\", "/"));
}

/** No name inside can hold the `/` this stands for, so nothing below it is a file of the computer. */
const ELSEWHERE = `C:\\${shifted("/")}`;

/**
 * The words to give Pi's file tools, which resolve a path by the computer's own
 * rules. On Windows those read `/c/x` as `C:\x` and give `/home/x` the current
 * drive, so words that would arrive as another file are given below `ELSEWHERE`.
 */
export function wordsForPi(words: string, cwd: string, platform = hostPlatform()): string {
  if (platform !== "win32") return words;
  const inside = namedInside(words, cwd, platform);
  const given = win32.resolve(cwd, words.replace(/^\/([a-z])(?=\/|$)/, "$1:/"));
  if (/^[A-Za-z]:\\/.test(given) && insidePath(given, platform) === inside) return words;
  return ELSEWHERE + inside.replaceAll("/", "\\");
}

/** The path inside that Pi resolved from `wordsForPi`. */
export function resolvedInside(path: string, platform = hostPlatform()): string {
  if (platform !== "win32") return path;
  const below = path.startsWith(ELSEWHERE) ? path.slice(ELSEWHERE.length) : undefined;
  return below === undefined ? insidePath(path, platform) : below.replaceAll("\\", "/") || "/";
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The rest of a path as text goes on with it, in either system's form. */
const REST = String.raw`(?:[\\/]+[^\s"'\`<>|*?:\\/]+)*`;
const NOT_WITHIN_A_PATH = String.raw`(?<![\w.~\\/-])`;
const ENDS_THE_NAME = String.raw`(?![\w.~-]*[\w~-])`;

/**
 * A task's folders as text names them, such as a command's words or its
 * answer, in the form the side that reads it has. Only those folders: any
 * other path in the text means what its writer meant.
 */
export class PathsInText {
  readonly #here: readonly [RegExp, string][];
  readonly #inside: readonly [RegExp, string][];

  constructor(folders: readonly string[], platform = hostPlatform()) {
    const known = platform === "win32" ? folders.map((folder) => insidePath(folder, platform)) : [];
    const longest = known.sort((a, b) => b.length - a.length);
    this.#here = longest.map((folder) => [
      new RegExp(`${NOT_WITHIN_A_PATH}${literal(folder)}${ENDS_THE_NAME}`, "g"),
      (pathHere(folder, platform) ?? folder).replaceAll("\\", "/"),
    ]);
    this.#inside = longest.map((folder) => {
      const [, drive = "", ...names] = folder.split("/");
      // JSON text doubles each backslash.
      const written = [`${drive}:`, ...names.map(literal)].join(String.raw`[\\/]+`);
      return [
        new RegExp(`${NOT_WITHIN_A_PATH}(?:file:/+)?${written}${ENDS_THE_NAME}(${REST})`, "gi"),
        folder,
      ];
    });
  }

  /** With slashes, which Windows reads too, since text that holds a path often reads a backslash as its own mark. */
  here(text: string): string {
    return this.#here.reduce((said, [form, folder]) => said.replace(form, () => folder), text);
  }

  inside(text: string): string {
    return this.#inside.reduce(
      (said, [form, folder]) =>
        said.replace(form, (_, rest: string) => folder + rest.replace(/[\\/]+/g, "/")),
      text,
    );
  }

  /** Every text in a tool's own input, in this computer's form. */
  hereIn<T>(value: T): T {
    if (typeof value === "string") return this.here(value) as T;
    if (Array.isArray(value)) return value.map((one) => this.hereIn(one)) as T;
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, one]) => [name, this.hereIn(one)]),
    ) as T;
  }
}
