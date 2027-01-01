/**
 * The rules this file came with, for when the time limit ends a batch's own read: the lock that
 * read left on the batch's own ref does not stop the next pass, which goes on at once, and a lock
 * another running git holds is never taken. A git stopped just as it makes a ref's lock leaves the
 * lock behind, so a git the limit can stop takes no lock on a ref at all. A bounded check on real
 * git: every batch read while each ref is locked, and each lock the write after a read can meet.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  AT,
  change,
  host,
  outsidePull,
  PARSER,
  run,
  write,
} from "../../../tests/helpers/combineHost";
import { LEFT_OVER_AFTER_MS } from "../workspace/gitLeftOverLocks";
import {
  batchVersionIn,
  clashesWithBatch,
  combine,
  generatedOnTop,
  headHere,
  landedCommits,
  missingCredit,
  pushBatch,
  readRebuildBatch,
} from "./combine";
import { removeLeftovers } from "./leftovers";
import { fetchDefault, fetchInto } from "./stackReplay";

/** The copy whose refs are locked while a git with a time limit runs, and what those gits did. */
const { reading } = vi.hoisted(() => ({
  reading: { copy: "", oldGit: false, limited: 0, wrote: [] as string[] },
}));

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("../workspace/gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("../workspace/gitProcess")>();
  return {
    ...real,
    runGitProcess: async (...[file, asked, options]: Parameters<typeof real.runGitProcess>) => {
      const { copy, oldGit } = reading;
      if (!copy || !options.timeoutMs) return real.runGitProcess(file, asked, options);
      reading.limited++;
      // Git answers an option it does not know as one from before the option came does.
      const args = asked.map((arg) => (oldGit && arg === "--porcelain" ? "--unknown" : arg));
      const before = refsIn(copy);
      const named = args.flatMap((arg) => arg.match(/refs\/[\w/-]+\w/g) ?? []);
      const locks = ["HEAD", "packed-refs", ...new Set([...before, ...named])].map((ref) =>
        lockOf(copy, ref),
      );
      for (const lock of locks) writeFileSync(lock, "", { flag: "wx" });
      try {
        return await real.runGitProcess(file, args, options);
      } finally {
        reading.wrote.push(...refsIn(copy).filter((ref) => !before.includes(ref)));
        // Throws where the read took a lock away.
        for (const lock of locks) unlinkSync(lock);
      }
    },
  };
});

// Integration budget (docs/test-cohorts/batch-read-locks.md): real git against a bare host.
vi.setConfig({ testTimeout: 60_000 });

const refsIn = (copy: string) =>
  run(copy, "for-each-ref", "--format=%(refname)").split("\n").filter(Boolean);

function lockOf(copy: string, ref: string): string {
  const lock = join(copy, ".git", `${ref}.lock`);
  mkdirSync(dirname(lock), { recursive: true });
  return lock;
}

const BATCH = "infinitary-batch/one";
const LATER = {
  taskId: "task-later",
  title: "feat(later): say when",
  files: { "src/later.ts": "export const later = true;\n" },
  approvedAt: 2_000,
};
const ADA = { name: "Ada Park", email: "ada.park@example.com" };

it("reads all a batch reads while every ref of the copy is locked", async () => {
  const at = host();
  // The first version the copy holds: everything after it has to be fetched.
  const first = run(at.home, "rev-parse", "HEAD");
  run(at.work, "checkout", "--quiet", "main");
  write(at.work, ".gitattributes", "src/words.ts linguist-generated\n");
  run(at.work, "add", "-A");
  run(at.work, "commit", "-m", "chore: mark the words generated");
  run(at.work, "push", "origin", "HEAD:refs/heads/main");
  const parser = change(at, PARSER);
  const maker = join(dirname(at.home), "maker");
  cpSync(at.home, maker, { recursive: true });
  const main = { defaultBranch: "main" };
  const made = await combine({ repoDir: maker, ...main, changes: [parser], at: AT });
  await pushBatch({ repoDir: maker, branch: "main", head: made.head, expected: made.base });
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "--detach", "origin/main");
  write(at.work, "src/words.ts", "export const words = 2;\n");
  run(at.work, "add", "-A");
  run(at.work, "commit", "-m", "chore: write the words");
  run(at.work, "push", "origin", `HEAD:refs/heads/${BATCH}`);
  const generated = run(at.work, "rev-parse", "HEAD");
  const later = change(at, LATER);
  const outside = outsidePull(at).change;

  const combined = async (repoDir: string, practice = {}) => {
    const changes = [later, outside];
    const { base, head, leftOut } = await combine({
      ...{ repoDir, ...main, changes, at: AT },
      ...practice,
    });
    const log = run(repoDir, "log", "--first-parent", "--format=%s", `${base}..${head}`);
    return [leftOut, base, log.split("\n")];
  };
  const bothIn = [[], made.head, [outside.title, later.title]];
  const { branch, head } = later;
  const members = made.members.map((member) => ({
    ...member,
    credit: { author: ADA, coAuthors: [] },
  }));
  const commit = members[0]?.commit;
  const reads: [string, (repoDir: string) => Promise<unknown>, unknown][] = [
    ["a batch's combine", (repoDir) => combined(repoDir), bothIn],
    [
      "a practice run's combine",
      (repoDir) => combined(repoDir, { scratch: "refs/infinitary/practice/", belowUi: true }),
      bothIn,
    ],
    [
      "the batch a rebuild is told of",
      (repoDir) => readRebuildBatch({ repoDir, branch: BATCH, head: generated, base: made.head }),
      true,
    ],
    [
      "whether a change clashes",
      (repoDir) => clashesWithBatch({ repoDir, branch, head, batch: first }),
      false,
    ],
    ["a change's version", (repoDir) => headHere({ repoDir, branch, head }), true],
    [
      "the batch version a change was built on",
      (repoDir) => batchVersionIn({ repoDir, ...main, branch, head, versions: [made.head] }),
      // That version merged, so it is on none; null would say the default branch went unread.
      undefined,
    ],
    [
      "the generated commit on a batch",
      async (repoDir) => {
        const input = { repoDir, branch: BATCH, head: made.head, pushed: generated, at: AT };
        return run(repoDir, "log", "-1", "--format=%s", (await generatedOnTop(input)) ?? "none");
      },
      "chore: write the words",
    ],
    [
      "what a merge landed",
      (repoDir) => landedCommits({ repoDir, ...main, members }),
      new Map([[PARSER.taskId, commit]]),
    ],
    [
      "the credit a merge lost",
      (repoDir) =>
        missingCredit({ repoDir, ...main, members, landed: new Map([[PARSER.taskId, commit]]) }),
      new Map([[PARSER.taskId, [ADA]]]),
    ],
    [
      "the batch branches left over",
      async (repoDir) => {
        const seen: string[] = [];
        const offered = async (one: string) => seen.push(one) > 0;
        const now = Date.now() + 2 * 24 * 60 * 60 * 1000;
        await removeLeftovers({ repoDir, named: new Set(), offered, now });
        return seen;
      },
      [BATCH],
    ],
    [
      "the default branch, for a batch's file names, a practice run and a rebuild",
      (repoDir) => fetchDefault({ repoDir, ...main, ref: "refs/infinitary/batch-names" }),
      made.head,
    ],
  ];

  for (const oldGit of [false, true])
    for (const [what, read, answer] of reads) {
      // Never one folder again: git's upkeep after a fetch may still be at work in the last one.
      const copy = mkdtempSync(join(dirname(at.home), "copy-"));
      cpSync(at.home, copy, { recursive: true });
      Object.assign(reading, { copy, oldGit, limited: 0, wrote: [] });
      const answered = await read(copy).catch((caught: unknown) => String(caught));
      const { limited, wrote } = reading;
      reading.copy = "";
      expect({ what, oldGit, answered, wrote }).toEqual({
        ...{ what, oldGit, answered: answer, wrote: [] },
      });
      expect(limited, what).toBeGreaterThan(0);
    }
});

it("writes the ref past no lock but an empty one an hour old", async () => {
  const at = host();
  const old = run(at.home, "rev-parse", "HEAD");
  const { head, branch } = change(at, LATER);
  const into = "refs/infinitary/batch/generated";
  const read = () => fetchInto({ repoDir: at.home, ref: `refs/heads/${branch}`, into });
  const kept = () => (refsIn(at.home).includes(into) ? run(at.home, "rev-parse", into) : undefined);
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

  const ages = [0, LEFT_OVER_AFTER_MS - 60_000, LEFT_OVER_AFTER_MS];
  const locks = [undefined, ...[0, 41].flatMap((size) => ages.map((ageMs) => ({ size, ageMs })))];
  for (const before of [undefined, old])
    for (const held of locks) {
      run(at.home, "update-ref", ...(before ? [into, before] : ["-d", into]));
      const lock = lockOf(at.home, into);
      if (held) {
        writeFileSync(lock, "a".repeat(held.size));
        const made = new Date(Date.now() - held.ageMs);
        utimesSync(lock, made, made);
      }
      const goesOn = !held || (held.size === 0 && held.ageMs === LEFT_OVER_AFTER_MS);
      const answered = await read().catch((caught: unknown) => String(caught));
      const left = existsSync(lock) ? statSync(lock).size : undefined;
      expect({ before, held, answered, kept: kept(), left }).toEqual({
        before,
        held,
        answered: goesOn ? head : expect.stringContaining("cannot lock ref"),
        kept: goesOn ? head : before,
        left: goesOn ? undefined : held?.size,
      });
      rmSync(lock, { force: true });
    }
  // Each lock that went is named in the log.
  expect(warned).toHaveBeenCalledTimes(2);
  warned.mockRestore();
});
