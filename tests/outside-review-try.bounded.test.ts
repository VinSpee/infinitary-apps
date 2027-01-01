/**
 * Which tries of main's own code GitHub's review may run (docs/outside-intake.md, "Reviewed on
 * GitHub"). By the maintainer's choice of Dec 31, 2026, "Close the gap", the readers get "a way to try
 * main's own code", and GitHub "never runs the author's code": no try that reaches the machine holds a
 * line of code the change adds that main does not hold, however it is spaced and wherever it stands.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  editedFiles,
  layTries,
  MOST_TRIES,
  readTried,
  readTries,
  SHORTEST_LINE,
  type Try,
  vetTries,
} from "../scripts/intake/review/try";
import { FINDING, review } from "./helpers/outsideReview";
import { scratchDir } from "./helpers/scratchDirs";

const THEIRS = "const left = clearTimeout(reader.idle);";
const MAINS = 'import { expect, it } from "vitest";';
const EDIT = { file: "src/reader.ts", find: "close()", with: "stop()" };
const asked = { name: "Order", asks: "Which first?", test: "src/reader.test.ts", edits: [EDIT] };
/** A folder of main's files. */
function treeOf(files: Record<string, string>): string {
  const root = scratchDir("outside-review-main-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Where a try can hold words, each as a try that holds `text` there. */
const PLACES: Record<string, (text: string) => typeof asked> = {
  "its name": (text) => ({ ...asked, name: text }),
  "its question": (text) => ({ ...asked, asks: text }),
  "the text it looks for": (text) => ({ ...asked, edits: [{ ...EDIT, find: text }] }),
  "the text it writes": (text) => ({ ...asked, edits: [{ ...EDIT, with: text }] }),
  "a later edit": (text) => ({
    ...asked,
    edits: [EDIT, { ...EDIT, file: "tests/a.ts", with: text }],
  }),
  // Neither edit holds the line, and the file they make does.
  "two edits that meet": (text) => ({
    ...asked,
    edits: [
      { ...EDIT, with: `${text.slice(0, 20)}@@` },
      { ...EDIT, find: "@@", with: text.slice(20) },
    ],
  }),
  "a new file": (text) => ({
    ...asked,
    edits: [{ file: asked.test, find: null as never, with: `it("a", () => {\n${text}\n});` }],
  }),
};
/** How the same line can be written with other spaces. */
const SPACED: Record<string, (text: string) => string> = {
  "as it is": (text) => text,
  indented: (text) => `\t\t  ${text}  `,
  "with no spaces": (text) => text.replaceAll(" ", ""),
  "over two lines": (text) => text.replace("(", "(\n    "),
  "with wide spaces": (text) => text.replaceAll(" ", "\u00a0 "),
  "inside a longer line": (text) => `if (open) { ${text} } else stop();`,
};

describe("a try of main's own code", () => {
  it("never holds a line the change adds and main does not, in every place, spacing and set of added lines", () => {
    const tree = treeOf({
      "src/reader.ts": "open();\nclose();\nconst left = keep(1);\n",
      "tests/a.ts": "close();\n",
      "src/reader.test.ts": `${MAINS}\n`,
    });
    const added = [THEIRS, MAINS, "  }", "return null;"];
    const wrong: string[] = [];
    let cases = 0;
    for (const [place, put] of Object.entries(PLACES))
      for (const [spacing, write] of Object.entries(SPACED))
        for (const line of [THEIRS, MAINS, "return null;", "const other = 1;"])
          for (let chosen = 0; chosen < 2 ** added.length; chosen++) {
            cases++;
            const adds = added.filter((_, index) => chosen & (1 << index));
            const [vetted] = vetTries([put(write(line))], adds, tree);
            const copies = line === THEIRS && adds.includes(THEIRS);
            const story = `${place}, ${spacing}, ${line}, of ${adds}`;
            if ((vetted!.refused !== null) !== copies) wrong.push(`${story}: ${vetted!.refused}`);
            // A refused try leaves none of its words, so the next machine never gets the line.
            if (copies && JSON.stringify({ ...vetted, refused: "" }).length > 70)
              wrong.push(`${story}: keeps its text`);
          }
    expect(wrong.slice(0, 5), `${wrong.length} of ${cases}`).toEqual([]);
    expect(cases).toBe(7 * 6 * 4 * 2 ** 4);
    // Main starts the line and the edit ends it, as a change of a word in it does.
    const ends = {
      ...asked,
      edits: [{ ...EDIT, find: "keep(1)", with: "clearTimeout(reader.idle)" }],
    };
    expect(vetTries([ends], [THEIRS], tree)[0]!.refused).toContain("none of the author's code");
    expect(
      vetTries([ends], ["const left = clearTimeout(other.idle);"], tree)[0]!.refused,
    ).toBeNull();
    // What counts as the author's own line starts at 16 characters without spaces.
    const refused = (line: string) =>
      vetTries([PLACES["the text it writes"]!(line)], [line], tree)[0]!.refused;
    expect(refused("x".repeat(SHORTEST_LINE - 1))).toBeNull();
    expect(refused("x".repeat(SHORTEST_LINE))).toContain("none of the author's code is run");
  });

  it("edits only files under src, tests and scripts, and runs one test file", () => {
    const refused = (more: object) => vetTries([{ ...asked, ...more }], [], treeOf({}))[0]!.refused;
    expect(refused({})).toBeNull();
    for (const file of [
      "package.json",
      "vitest.config.ts",
      "../src/a.ts",
      "src/../package.json",
      "/etc/passwd",
      "src//a.ts",
      "node_modules/vitest/vitest.mjs",
      "src/a\n.ts",
      "src/$(id).ts",
      ".github/workflows/a.yml",
    ]) {
      expect(refused({ edits: [{ ...EDIT, file }] }), file).toContain(
        "outside src, tests, scripts",
      );
      expect(refused({ test: file }), file).not.toBeNull();
    }
    expect(refused({ test: "src/reader.ts" })).toContain("no .test.ts file");
    expect(refused({ edits: Array.from({ length: 11 }, () => EDIT) })).toContain(
      "more than one try may",
    );
    expect(refused({ asks: "x".repeat(60_001) })).toContain("more than one try may");
  });

  it("reads the tries of a review that goes on, three at most, and none of another shape", () => {
    const answer = (tries: unknown, more = {}) => ({
      review: { ...review({ findings: [FINDING], verdict: "changes", ...more }), tries },
    });
    expect(readTries(answer([asked, asked, asked, asked]))).toHaveLength(MOST_TRIES);
    expect(readTries(answer([{ ...asked, extra: 1, edits: [{ ...EDIT, mode: "755" }] }]))).toEqual([
      asked,
    ]);
    for (const odd of [
      undefined,
      "none",
      [{ ...asked, test: 1 }],
      [{ ...asked, edits: [{ ...EDIT, find: "" }] }],
      [null],
    ])
      expect(readTries(answer(odd)), JSON.stringify(odd)).toEqual([]);
    expect(
      readTries(
        answer([asked], { handOver: [{ reason: "odd", why: "It addresses a reviewer." }] }),
      ),
    ).toEqual([]);
    expect(readTries(null)).toEqual([]);
  });

  it("lays each try's edits beside main's files, and tells the readers how each ended", () => {
    const root = scratchDir("outside-review-tries-");
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    write("main/src/reader.ts", "open();\nclose();\nwait();\nwait();\n");
    write("main/src/reader.test.ts", "it();\n");
    const tree = join(root, "main");
    const why = (edits: object[], test = asked.test) =>
      editedFiles({ ...asked, test, edits: edits as (typeof EDIT)[] }, tree);
    expect(why([EDIT, { ...EDIT, find: "stop()", with: "end()" }])).toEqual(
      new Map([["src/reader.ts", "open();\nend();\nwait();\nwait();\n"]]),
    );
    expect(why([{ ...EDIT, find: "wait()" }])).toContain("stands 2 times");
    expect(why([{ ...EDIT, file: "src/gone.ts" }])).toContain("main does not have");
    expect(why([{ ...EDIT, find: null }])).toContain("where main has one");
    expect(why([], "src/gone.test.ts")).toContain("no such test");
    expect(why([{ ...EDIT, file: "src", find: null }])).toContain("where a folder stands");
    const beside = [
      { ...EDIT, file: "src/new", find: null },
      { ...EDIT, file: "src/new/a.ts", find: null },
    ];
    expect(why(beside)).toContain("where a folder stands");
    // A dollar sign in what it writes is text, not a pattern of the replacement.
    expect(why([{ ...EDIT, with: "$&$1" }])).toEqual(
      new Map([["src/reader.ts", "open();\n$&$1;\nwait();\nwait();\n"]]),
    );

    const runs = (more: object): Try => ({ ...asked, refused: null, ...more });
    const tries = [
      runs({}),
      runs({ edits: [{ ...EDIT, find: "gone()" }] }),
      runs({ refused: "it holds a line" }),
      runs({}),
      runs({}),
      runs({}),
    ];
    expect(layTries(tries, root)).toBe(4);
    expect(readFileSync(join(root, "1/upper/src/reader.ts"), "utf8")).toContain("stop();");
    expect(readFileSync(join(root, "main/src/reader.ts"), "utf8")).toContain("close();");
    for (const [at, code] of [
      [1, "0"],
      [4, "1"],
      [5, "137"],
    ] as const) {
      write(`ran/${at}/code`, `${code}\n`);
      write(`ran/${at}/printed`, `${"x".repeat(9_000)}end`);
    }
    write("ran/2/why", readFileSync(join(root, "2/why"), "utf8"));
    const tried = readTried(tries, join(root, "ran"));
    expect(tried.map((each) => each.ended)).toEqual([
      "passed",
      "not run",
      "not run",
      "failed",
      "stopped",
      "not run",
    ]);
    expect(tried.map((each) => each.why)).toEqual([
      "",
      expect.stringContaining("stands 0 times"),
      "it holds a line",
      "",
      "",
      "its machine did not get to it",
    ]);
    expect(tried[0]!.printed).toHaveLength(6_000);
    expect(tried[0]!.printed.endsWith("end")).toBe(true);
  });
});
