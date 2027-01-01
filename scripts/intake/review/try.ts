/**
 * What main's own code does, tried for the readers of GitHub's review (docs/outside-intake.md,
 * "Reviewed on GitHub"). The reviewer names up to three questions as a test and edits to main's files;
 * a script runs each over main as it stood, in a job handed the tries alone, behind the fence ./try-fence.sh makes.
 * None of the author's code is run: `vet` refuses a try that holds a line the change adds.
 *
 *   node scripts/intake/review/try.ts vet --review <file> --added <file> --main <folder> --out <file>
 *     on the reviewer's machine: `added` is the change's lines (./list.ts), `main` a folder of main's files.
 *   node scripts/intake/review/try.ts lay --tries <file> --root <folder>
 *     writes each try's edited files to <root>/<n>/upper, over main's own at <root>/main.
 *   node scripts/intake/review/try.ts tell --tries <file> --ran <folder> --out <file>
 *     turns what each run printed into what the later readers get.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { needsMore } from "./gate.ts";

/** The most tries one version gets; ./try-fence.sh ends each after four minutes. */
export const MOST_TRIES = 3;
const MOST_EDITS = 10;
const MOST_CHARACTERS = 60_000;
/** The most of one run's output the readers get: its end, where a test runner sums up. */
const MOST_PRINTED = 6_000;
/** The shortest line that counts as the author's own, its spaces left out: a shorter one, such as `return null;`, is anyone's. */
export const SHORTEST_LINE = 16;
const FOLDERS = ["src", "tests", "scripts"];
/** ./try-fence.sh runs a test under `timeout`, whose SIGKILL ends it with this code. */
const STOPPED = 137;

type Edit = { file: string; find: string | null; with: string };
type Asked = { name: string; asks: string; test: string; edits: Edit[] };
/** One try as it leaves the reviewer's machine; a refused one keeps none of its own code. */
export type Try = Asked & { refused: string | null };
export type Tried = Asked & { ended: "passed" | "failed" | "stopped" | "not run"; why: string; printed: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isEdit = (value: unknown): value is Edit => isRecord(value) && isText(value.file) && (value.find === null || (isText(value.find) && value.find !== "")) && isText(value.with);

/** The tries a review names, or none when nobody reads the version further; one without the shape its prompt names is left out. */
export function readTries(answer: unknown): Asked[] {
  if (!needsMore(answer)) return [];
  const { tries } = (answer as { review: { tries?: unknown } }).review;
  return (Array.isArray(tries) ? tries : [])
    .filter((each): each is Asked => isRecord(each) && isText(each.name) && isText(each.asks) && isText(each.test) && Array.isArray(each.edits) && each.edits.every(isEdit))
    .slice(0, MOST_TRIES)
    .map(({ name, asks, test, edits }) => ({ name, asks, test, edits: edits.map((edit) => ({ file: edit.file, find: edit.find, with: edit.with })) }));
}

const textOf = (file: string) => (statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8") : null);
const bare = (text: string) => text.replace(/\s+/g, "");

/** Every line of main's code, its spaces left out. */
function linesOf(main: string): Set<string> {
  const lines = new Set<string>();
  for (const folder of FOLDERS) {
    if (!existsSync(join(main, folder))) continue;
    for (const entry of readdirSync(join(main, folder), { recursive: true, withFileTypes: true }))
      if (entry.isFile() && /\.([cm]?[jt]sx?|json|md|sh|css|html)$/.test(entry.name)) for (const line of readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n")) lines.add(bare(line));
  }
  return lines;
}

const isPath = (path: string) => FOLDERS.some((folder) => path.startsWith(`${folder}/`)) && /^[\w@+()[\]. /-]+$/.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/** The files a try changes, whole, or why it cannot be laid out over `tree`. */
export function editedFiles({ edits, test }: Asked, tree: string): Map<string, string> | string {
  const files = new Map<string, string>();
  for (const { file, find, with: put } of edits) {
    const now = files.get(file) ?? textOf(join(tree, file));
    if (find === null) {
      if (now !== null) return "it writes a new file where main has one";
      files.set(file, put);
      continue;
    }
    if (now === null) return "it edits a file main does not have";
    const parts = now.split(find);
    if (parts.length !== 2) return `the text it looks for stands ${parts.length - 1} times in that file, not once`;
    files.set(file, parts.join(put));
  }
  const paths = [...files.keys()];
  if (paths.some((path) => textOf(join(tree, path)) === null && (existsSync(join(tree, path)) || paths.some((other) => other.startsWith(`${path}/`))))) return "it writes a file where a folder stands";
  if (!files.has(test) && textOf(join(tree, test)) === null) return "main has no such test, and it writes none";
  return files;
}

/**
 * Each asked try with why it may not run, or null, over the files of main in `tree`. A line the change
 * adds counts wherever it stands: in the try's own words, or in a file its edits put together.
 */
export function vetTries(tries: readonly Asked[], added: readonly string[], tree: string): Try[] {
  const theirs = [...new Set(added.map(bare))].filter((line) => line.length >= SHORTEST_LINE);
  let mains: ReadonlySet<string> | null = null;
  /** Those of the author's lines `text` holds, `was` does not, and main has nowhere. */
  const copies = (text: string, was = "") => {
    const [now, before] = [bare(text), bare(was)];
    return theirs.some((line) => now.includes(line) && !before.includes(line) && !(mains ??= linesOf(tree)).has(line));
  };
  return tries.map((each) => {
    const texts = [each.name, each.asks, each.test, ...each.edits.flatMap((edit) => [edit.file, edit.find ?? "", edit.with])];
    const refuse = (refused: string): Try => ({ name: "", asks: "", test: "", edits: [], refused });
    if (![each.test, ...each.edits.map((edit) => edit.file)].every(isPath)) return refuse(`it names a file outside ${FOLDERS.join(", ")}`);
    if (!/\.test\.tsx?$/.test(each.test)) return refuse("its test is no .test.ts file");
    if (each.edits.length > MOST_EDITS || texts.join("").length > MOST_CHARACTERS) return refuse("it edits more than one try may");
    const files = editedFiles(each, tree);
    const laid = typeof files === "string" ? [] : [...files];
    if (texts.some((text) => copies(text)) || laid.some(([path, text]) => copies(text, textOf(join(tree, path)) ?? ""))) return refuse("it holds a line the change adds, and none of the author's code is run");
    return { ...each, refused: null };
  });
}

/** Writes each try that can run under `root`, where ./try-fence.sh finds it by its number. */
export function layTries(tries: readonly Try[], root: string): number {
  let laid = 0;
  for (const [at, each] of tries.entries()) {
    const folder = join(root, String(at + 1));
    mkdirSync(join(folder, "upper"), { recursive: true });
    const files = each.refused ?? editedFiles(each, join(root, "main"));
    if (typeof files === "string") {
      writeFileSync(join(folder, "why"), files);
      continue;
    }
    for (const [path, text] of files) {
      mkdirSync(dirname(join(folder, "upper", path)), { recursive: true });
      writeFileSync(join(folder, "upper", path), text);
    }
    writeFileSync(join(folder, "test"), each.test);
    laid++;
  }
  return laid;
}

/** What came of each try, from what the fence kept of its run. */
export function readTried(tries: readonly Try[], ran: string): Tried[] {
  return tries.map(({ refused, ...each }, at) => {
    const kept = (name: string) => textOf(join(ran, String(at + 1), name));
    const code = kept("code")?.trim() ?? "";
    const why = refused ?? kept("why") ?? "";
    const ended = why || code === "" ? "not run" : Number(code) === 0 ? "passed" : Number(code) === STOPPED ? "stopped" : "failed";
    return { ...each, ended, why: why || (ended === "not run" ? "its machine did not get to it" : ""), printed: (kept("printed") ?? "").slice(-MOST_PRINTED) };
  });
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { review: { type: "string" }, added: { type: "string" }, main: { type: "string" }, tries: { type: "string" }, root: { type: "string" }, ran: { type: "string" }, out: { type: "string" } },
  });
  const [step] = positionals;
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  if (step === "vet" && values.review && values.added && values.main && values.out) {
    const tries = existsSync(values.review) ? vetTries(readTries(json(values.review)), json(values.added), values.main) : [];
    if (tries.length > 0) {
      mkdirSync(dirname(values.out), { recursive: true });
      writeFileSync(values.out, JSON.stringify(tries));
    }
    console.log(`${tries.length} tries asked for, ${tries.filter((each) => each.refused !== null).length} of them refused.`);
    return;
  }
  if (step === "lay" && values.tries && values.root) {
    const laid = layTries(json(values.tries), values.root);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `laid=${laid}\n`);
    console.log(`${laid} tries can run.`);
    return;
  }
  if (step === "tell" && values.tries && values.ran && values.out) {
    const tried = readTried(json(values.tries), values.ran);
    writeFileSync(values.out, JSON.stringify(tried));
    console.log(tried.map((each, at) => `Try ${at + 1}: ${each.ended}`).join("\n"));
    return;
  }
  throw new Error("usage: try.ts vet --review <file> --added <file> --main <folder> --out <file> | try.ts lay --tries <file> --root <folder> | try.ts tell --tries <file> --ran <folder> --out <file>");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
