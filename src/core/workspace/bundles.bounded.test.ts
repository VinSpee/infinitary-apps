import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { bundleRef, commitOf, sha256Of, takeBundle } from "./bundles";
import type * as Git from "./git";
import { git } from "./git";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** Git's own list of the objects it read from packs, kept in the repository each command ran in. */
const PACK_READS = "pack-reads.txt";
vi.mock("./git", async (importOriginal) => {
  const real = await importOriginal<typeof Git>();
  return {
    ...real,
    git: (repoDir: string, args: string[], options: Parameters<typeof real.git>[2] = {}) =>
      real.git(repoDir, args, {
        ...options,
        env: { ...options.env, GIT_TRACE_PACK_ACCESS: join(repoDir, "pack-reads.txt") },
      }),
  };
});

vi.setConfig({ testTimeout: 60_000 });

// The bug (docs/helper/bundles-in-a-partial-clone.md): in a project folder that
// downloads files only when asked, a branch brought from another computer had
// git read every object the host ever sent, for up to half an hour, so the
// request behind it was given up after five minutes. The rule: a brought
// branch is taken only when every commit, folder and file it adds is here or
// was promised by the host, it is refused with nothing moved otherwise, a later
// branch built on what a refused one left here is refused too, and a bundle a
// computer made is taken without reading the project's other history.

/** What a brought commit leaves in the one file: the host's older text, the host's newest, or a text of its own. */
const TEXTS = ["the host's older", "the host's newest", "its own"] as const;
type Text = (typeof TEXTS)[number];
/** Long enough that git sends a new text as a change to the host's, which this folder may not have. */
const body = (text: string) =>
  `${Array.from({ length: 60 }, (_, line) => `line ${line} of ${line * 7919}`).join("\n")}\n${text}\n`;

const UNRELATED = 200;
const TO = "refs/infinitary/received/here";
const WORK = "refs/heads/work";
/** A later branch, one commit on top of it. */
const NEXT = "refs/heads/next";
const TO_NEXT = "refs/infinitary/received/next";

let root: string;
let host: string;
/** The project folder here: the host's commits and folders, and none of its files. */
let home: string;
/** The other computer's repository, with the pack bitmap git's own cleanup makes. */
let there: string;
let main: string;
/** Every id the host holds: what it promised this folder. */
let promised: Set<string>;

const ids = async (repo: string, ...revs: string[]) =>
  (await git(repo, ["rev-list", "--objects", ...revs]))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(0, 40));

beforeAll(async () => {
  root = scratchDir("infinitary-bundles-");
  host = join(root, "host");
  await git(root, ["init", "--quiet", "--bare", "--object-format=sha1", host]);
  await git(host, ["config", "uploadpack.allowFilter", "true"]);
  const commit = (branch: string, text: string, from?: string) =>
    [
      `commit refs/heads/${branch}`,
      "committer A <a@example.com> 1798700000 +0000",
      `data 1\nc`,
      ...(from ? [`from ${from}`] : []),
      "M 100644 inline page.txt",
      `data ${Buffer.byteLength(body(text))}`,
      body(text),
    ].join("\n");
  await git(host, ["fast-import", "--quiet"], {
    input: [
      commit("main", TEXTS[0]),
      commit("main", TEXTS[1]),
      ...Array.from({ length: UNRELATED }, (_, at) =>
        commit("other", `unrelated ${at}`, at === 0 ? "refs/heads/main" : undefined),
      ),
      "done\n",
    ].join("\n"),
  });
  main = await git(host, ["rev-parse", "refs/heads/main"]);
  promised = new Set(await ids(host, "--all"));
  home = join(root, "home");
  there = join(root, "there");
  const from = pathToFileURL(host).href;
  await git(root, ["clone", "--quiet", "--bare", "--filter=blob:none", from, home]);
  // Whether git's own maintenance reads the project after a download depends on the git version
  // and the person's settings; with these, any git that is left to start it does, and waits for it.
  for (const setting of [
    "maintenance.auto=true",
    "maintenance.autoDetach=false",
    "maintenance.commit-graph.enabled=true",
    "maintenance.commit-graph.auto=1",
  ])
    await git(home, ["config", ...setting.split("=")]);
  await git(root, ["clone", "--quiet", "--bare", from, there]);
  await git(there, ["repack", "-a", "-d", "-b", "--quiet"]);
}, 60_000);

/**
 * Commits `texts` in turn on the host's main in `repo`, each with a note of its
 * own beside it, without which a return to the host's text is the host's own
 * folder too and nothing new names the file; answers every commit made.
 */
async function work(repo: string, texts: readonly Text[]): Promise<string[]> {
  const made: string[] = [];
  const blob = (text: string) => git(repo, ["hash-object", "-w", "--stdin"], { input: text });
  for (const text of texts) {
    const note = await blob(`note ${made.length}\n`);
    const tree = await git(repo, ["mktree"], {
      input: `100644 blob ${note}\tnote.txt\n100644 blob ${await blob(body(text))}\tpage.txt\n`,
    });
    made.push(
      await git(repo, [
        ...["-c", "user.name=B", "-c", "user.email=b@example.com"],
        ...["commit-tree", tree, "-p", made.at(-1) ?? main, "-m", text],
      ]),
    );
  }
  return made;
}

/** Every branch of one to `longest` commits. */
function branches(longest: number): Text[][] {
  let last: Text[][] = [[]];
  const all: Text[][] = [];
  for (let length = 1; length <= longest; length++) {
    last = last.flatMap((texts) => TEXTS.map((text) => [...texts, text]));
    all.push(...last);
  }
  return all;
}

/** Runs `check` for every case, a few at once; answers what each said. */
async function each<Case>(cases: readonly Case[], check: (one: Case, at: number) => Promise<void>) {
  const queue = [...cases.entries()];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await check(next[1], next[0]);
    }),
  );
}

/** Copies of both sides, with the first `known` commits of the branch brought here before. */
async function sides(name: string, texts: readonly Text[], known: number) {
  const dir = join(root, name);
  const here = join(dir, "home");
  const away = join(dir, "there");
  cpSync(home, here, { recursive: true });
  cpSync(there, away, { recursive: true });
  const made = await work(away, texts);
  const have = made[known - 1] ?? main;
  if (known) {
    await git(away, ["update-ref", WORK, have]);
    const file = join(dir, "earlier.bundle");
    const { bundle } = await bundleRef(away, WORK, [main], file);
    if (!bundle) throw new Error("expected an earlier bundle");
    await takeBundle(here, file, bundle, WORK, "refs/infinitary/practice/earlier", have);
  }
  const tip = made.at(-1) ?? main;
  await git(away, ["update-ref", WORK, tip]);
  return { dir, here, away, have, tip };
}

describe("a branch brought from another computer into a folder that lacks the host's files", () => {
  it("is taken without reading the project's other history, whatever it changes and whatever came before", async () => {
    const cases = branches(3).flatMap((texts) => texts.map((_, known) => ({ texts, known })));
    const wrong: string[] = [];
    await each(cases, async ({ texts, known }, at) => {
      const { dir, here, away, have, tip } = await sides(`taken-${at}`, texts, known);
      const file = join(dir, "branch.bundle");
      const { bundle } = await bundleRef(away, WORK, [have], file);
      if (!bundle) throw new Error("expected a bundle");
      rmSync(join(here, PACK_READS), { force: true });
      await takeBundle(here, file, bundle, WORK, TO, tip);
      const read = existsSync(join(here, PACK_READS))
        ? readFileSync(join(here, PACK_READS), "utf8").split("\n").length
        : 0;
      const said = `${texts.join(", ")}, ${known} brought before`;
      if (read >= UNRELATED / 2) wrong.push(`${said}: read ${read} objects`);
      if ((await commitOf(here, TO)) !== tip) wrong.push(`${said}: not taken`);
      const lacks = (
        await git(here, ["rev-list", "--objects", "--missing=print", TO, "--not", main], {
          env: { GIT_NO_LAZY_FETCH: "1" },
        })
      )
        .split("\n")
        .filter((line) => line.startsWith("?") && !promised.has(line.slice(1)));
      if (lacks.length) wrong.push(`${said}: lacks ${lacks}`);
    });
    expect(cases).toHaveLength(3 + 9 * 2 + 27 * 3);
    expect(wrong).toEqual([]);
  });

  it("is refused with nothing moved when the bundle lacks any one object the host never promised", async () => {
    const cases = branches(2).flatMap((texts) => texts.map((_, known) => ({ texts, known })));
    const wrong: string[] = [];
    let dropped = 0;
    await each(cases, async ({ texts, known }, at) => {
      const { dir, here, away, have, tip } = await sides(`lacking-${at}`, texts, known);
      const objects = await ids(away, tip, "--not", have);
      const next = await git(away, [
        ...["-c", "user.name=B", "-c", "user.email=b@example.com"],
        ...["commit-tree", `${tip}^{tree}`, "-p", tip, "-m", "built on it"],
      ]);
      await git(away, ["update-ref", NEXT, next]);
      const later = join(dir, "later.bundle");
      const { bundle: laterSent } = await bundleRef(away, NEXT, [tip], later);
      if (!laterSent) throw new Error("expected a later bundle");
      for (const lost of objects) {
        const file = join(dir, `${lost}.bundle`);
        const pack = join(dir, lost);
        const name = await git(away, ["pack-objects", "--quiet", pack], {
          input: objects
            .filter((id) => id !== lost)
            .map((id) => `${id}\n`)
            .join(""),
        });
        const head = `# v2 git bundle\n-${have} \n${tip} ${WORK}\n\n`;
        writeFileSync(
          file,
          Buffer.concat([Buffer.from(head), readFileSync(`${pack}-${name}.pack`)]),
        );
        const copy = join(dir, `home-${lost}`);
        cpSync(here, copy, { recursive: true });
        const sent = { size: (await stat(file)).size, sha256: await sha256Of(file) };
        const take = (...bundle: Parameters<typeof takeBundle>) =>
          takeBundle(...bundle).then(
            () => true,
            () => false,
          );
        const taken = await take(copy, file, sent, WORK, TO, tip);
        const said = `${texts.join(", ")}, ${known} brought before, without ${objects.indexOf(lost)}`;
        if (taken !== promised.has(lost)) wrong.push(`${said}: ${taken ? "taken" : "refused"}`);
        if ((await commitOf(copy, TO)) !== (taken ? tip : null)) wrong.push(`${said}: moved`);
        // The refused bundle's objects stay here, so the commit a later one leaves out is found,
        // and what it lacks is in nothing that later bundle adds.
        const built = await take(copy, later, laterSent, NEXT, TO_NEXT, next);
        if (built !== promised.has(lost)) wrong.push(`${said}, built on: ${built}`);
        if ((await commitOf(copy, TO_NEXT)) !== (built ? next : null))
          wrong.push(`${said}, built on: moved`);
        dropped++;
      }
    });
    expect(dropped).toBeGreaterThan(50);
    expect(wrong).toEqual([]);
  });
});
