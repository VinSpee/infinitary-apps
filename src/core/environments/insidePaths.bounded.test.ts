import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { mulberry32, pick } from "../../../tests/helpers/generatedCalls";
import {
  insidePath,
  insideWord,
  PathsInText,
  pathHere,
  resolvedInside,
  wordsForPi,
} from "./insidePaths";

// Formal verification (property test), intent: INF-18979's goal - "a project on a Windows PC can run
// a task in a Linux environment with the working copy inside. Paths differ between Windows and Linux".
// Rule 1: a file's path inside names one file on Windows and that file's path names it back, so work
// read out never lands on another file, and every name that Linux allows and Windows refuses still has one.
// Rule 2: words that name a task's folder come back unchanged from one side and the other, and a path of
// no task folder is never touched.
// Rule 3: a path a file tool is given reaches the file inside that Linux would find by it.
// Property, not bounded: names have no useful length limit. Seed 18979, 4,000 paths, 4,000 tool paths and 1,000 texts; each
// varies the drive, the depth and names built from Windows' refused letters, its devices and dots.
// Not reached: two names that differ in their letters' case alone, which are one file on Windows
// (`taskFiles.ts` lets the first cross), and paths past Windows' own length limit.

const PIECES = [
  ...["a", "B", "é", "日", " ", ".", "..", "-", "~1", "'", "$HOME", "%", "&", "(1)"],
  ...[":", "*", "?", '"', "<", ">", "|", "\\", "\n", "\u0001"],
  ...["con", "NUL", "com1", "lpt¹", ".git", ".txt"],
];
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses control characters in a name.
const REFUSED = /[\u0001-\u001f"*:<>?|/\\]|[. ]$/;
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.| |$)/i;

function nameFrom(rng: () => number): string {
  const name = Array.from({ length: 1 + Math.floor(rng() * 4) }, () => pick(rng, PIECES)).join("");
  return name === "." || name === ".." ? "dots" : name;
}

describe("a path of a Windows computer and the one inside", () => {
  it("name the same file, whatever Linux calls it", () => {
    const rng = mulberry32(18979);
    const owners = new Map<string, string>();
    for (let turn = 0; turn < 4_000; turn++) {
      const names = Array.from({ length: 1 + Math.floor(rng() * 4) }, () => nameFrom(rng));
      const inside = `/${pick(rng, ["c", "d", "z"])}/${names.join("/")}`;
      const here = pathHere(inside, "win32") as string;
      expect(insidePath(here, "win32"), JSON.stringify(inside)).toBe(inside);
      const [drive = "", ...parts] = here.split("\\");
      expect(drive).toMatch(/^[A-Z]:$/);
      expect(parts.length).toBe(names.length);
      for (const part of parts) {
        expect(part, JSON.stringify(inside)).not.toMatch(REFUSED);
        expect(part, JSON.stringify(inside)).not.toMatch(DEVICE);
      }
      // Windows' own rules leave it where it is, so no later step moves it.
      expect(win32.normalize(here)).toBe(here);
      expect(owners.get(here) ?? inside).toBe(inside);
      owners.set(here, inside);
    }
  });

  it("are refused where the other side has no such file", () => {
    for (const path of ["/etc/passwd", "/", "/c/a/../b", "/c//a", "c/a", "/c/a/", "/c/\uf03a"])
      expect(pathHere(path, "win32"), path).toBeUndefined();
    expect(pathHere("/c/", "win32")).toBe("C:\\");
    expect(() => insidePath("\\\\server\\share\\x", "win32")).toThrow("no drive");
    for (const path of ["/etc/passwd", "/c/a b:c", "relative"]) {
      expect(insidePath(path, "darwin")).toBe(path);
      expect(pathHere(path, "linux")).toBe(path);
    }
  });

  it("reach a file tool as the file they name, whatever Pi and Windows make of them", () => {
    // Pi's own first step on Windows (its `normalizeWindowsShellPath`), then Windows' rules.
    const pi = (words: string) => {
      const [, drive, rest = ""] =
        /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/is.exec(words) ?? [];
      const given = drive && !words.startsWith("//") && !words.includes("\\");
      const path = given ? `${drive.toUpperCase()}:\\${rest.replaceAll("/", "\\")}` : words;
      return win32.resolve(cwd, path);
    };
    const cwd = "C:\\Users\\me\\copy";
    const rng = mulberry32(18979);
    const names = () => Array.from({ length: Math.floor(rng() * 4) }, () => nameFrom(rng));
    const linux = ["", "a:b", "c:", "\uf03a", "~x"];
    for (let turn = 0; turn < 4_000; turn++) {
      const start = pick(rng, [
        "/",
        "/c",
        "/c/Users/me/copy",
        "/C",
        "/mnt/c",
        "/home",
        "//c",
        ".",
        "..",
      ]);
      const up = Array.from({ length: Math.floor(rng() * 6) }, () => "..");
      // A backslash is Windows' separator in a tool's words, so no name here holds one.
      const below = [...up, ...names(), pick(rng, linux)].map((name) => name.replaceAll("\\", "-"));
      const words = turn % 3 ? [start, ...below].join("/") : below.join("/") || ".";
      const file = posix.resolve("/c/Users/me/copy", words);
      const reached = resolvedInside(pi(wordsForPi(words, cwd, "win32")), "win32");
      expect(reached, JSON.stringify(words)).toBe(file);
    }
    for (const words of ["C:\\Users\\me\\a b", "C:/Users/me/a b", "/c/Users/me/a b", "..\\a b"]) {
      expect(wordsForPi(words, cwd, "win32"), "as it was written").toBe(words);
      expect(resolvedInside(pi(words), "win32")).toBe("/c/Users/me/a b");
    }
    expect(insideWord("--config=C:/Users/me/a", "win32")).toBe("--config=/c/Users/me/a");
    expect(insideWord("C:\\Users\\me", "win32")).toBe("/c/Users/me");
    for (const word of ["https://x.test/c:/a", "--port=8080", "a:b"])
      expect(insideWord(word, "win32")).toBe(word);
  });
});

describe("a task's folders in a text", () => {
  const COPY = "C:\\Users\\Ann B\\App Data\\worktrees\\8b44";
  const PROOF = "C:\\Users\\Ann B\\App Data\\crew\\8b44\\evidence";
  const paths = new PathsInText([COPY, PROOF], "win32");
  const [copy, proof] = [insidePath(COPY, "win32"), insidePath(PROOF, "win32")];

  it("cross and come back as they were written, and nothing else moves", () => {
    const rng = mulberry32(18979);
    const between = [
      ...[" ", "\n", '"', "'", "`", " and ", "(", "=", ", "],
      ...["/etc/passwd ", "https://x.test/c/Users/a ", "/c/Users/other/x ", "C:/Windows/x "],
      ...[`${copy}-2/x `, `x${proof} `, "$HOME "],
    ];
    const tails = ["", "/a.png", "/deep/b c.txt", "/.git/config"];
    for (let turn = 0; turn < 1_000; turn++) {
      let text = "";
      let named = 0;
      for (let at = 0; at < 6; at++) {
        text += pick(rng, between);
        if (rng() < 0.5) continue;
        text += `"${pick(rng, [copy, proof])}${pick(rng, tails)}"`;
        named++;
      }
      const here = paths.here(text);
      expect(paths.inside(here), text).toBe(text);
      expect(here.split(/"C:\/Users\/Ann B\/App Data/).length - 1, text).toBe(named);
    }
  });

  it("are known in every form Windows writes them", () => {
    for (const form of [
      `${PROOF}\\a.png`,
      `${PROOF.replaceAll("\\", "/")}/a.png`,
      `${PROOF}\\a.png`.replaceAll("\\", "\\\\"),
      `file:///${PROOF.replaceAll("\\", "/")}/a.png`,
      `${PROOF.toLowerCase()}\\a.png`,
    ])
      expect(paths.inside(`saved ${form}, done`), form).toBe(`saved ${proof}/a.png, done`);
    expect(paths.hereIn({ path: `${proof}/a.png`, list: [copy, 3, null] })).toEqual({
      path: "C:/Users/Ann B/App Data/crew/8b44/evidence/a.png",
      list: ["C:/Users/Ann B/App Data/worktrees/8b44", 3, null],
    });
  });
});
