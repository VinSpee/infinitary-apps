import { EMPTY_BATCH_RECORD } from "@shared/batches";
import type { PullAuthor } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
import {
  approveFork,
  HEAD,
  onGitHubInBatches,
  openPull,
} from "../../../tests/helpers/mergeReviewsHarness";
import type { MergeAuthorization, MergeRepairStep } from "../storage/taskRecordTypes";
import { seedTask } from "../tasks/seedTask";
import type { MergeGuard } from "./changeMerge";

/**
 * The rule (outside request #3698's approved plan; docs/forge.md, "An outside pull request in a
 * batch"): a reviewed pull request goes into a batch only at the version its approval covers, and
 * never when its branch is a batch's or the task's own, nor one another open task owns. Its author
 * hears an approving review only on the captain's click, and only when they are not the captain.
 *
 * A bounded check of a pull request on a branch of the project itself: every kind of branch, by
 * every base, by whether the project allows merge commits, by who opened it, by whose approval
 * merges it; then every version
 * it can show, by every way its approval can have been carried, by the version the merge is asked
 * for, through the real reading and merge. What each case should do is typed from the rule.
 */

// A real `git init` per case, about nothing the utility-QoS clamp decides
// (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// docs/test-cohorts.md, "Budgets": a real git init per case, as mergeReviews.forkUpdate.bounded.test.ts.
vi.setConfig({ testTimeout: 45_000 });

const OWNER = "583231";
const SIGN_IN = { key: "github.com", host: "github.com", user: OWNER, createdAt: 1 };

const BRANCHES = {
  "a person's": "export-rows",
  "a name that only looks like a batch's": "batches/export-rows",
  "the task's own": "fm/task-ab12cd34",
  "another open task's": "fm/task-other",
  "a batch's": "infinitary-batch/9",
  "a batch's under the project's own name": "merge-train/9",
};
const JOINS = new Set<string>([
  BRANCHES["a person's"],
  BRANCHES["a name that only looks like a batch's"],
]);
const goesWith = (branch: string, base: string, merge: boolean) =>
  JOINS.has(branch) && base === "main" && merge;
const AUTHORS: Record<string, PullAuthor | undefined> = {
  "the person": { handle: "mae", id: OWNER },
  "someone else": { handle: "lin", id: "77" },
  "nobody the host names": undefined,
};

async function project(merge: boolean) {
  const made = await onGitHubInBatches({ forgeAccounts: () => [SIGN_IN] });
  const { at } = made;
  const repoId = at.task.repoId as string;
  Object.assign(at.forge, { mergeWays: async () => ({ squash: true, rebase: true, merge }) });
  at.repos.recordBatch(repoId, {
    ...EMPTY_BATCH_RECORD,
    ownBranches: [{ branch: "merge-train/9", origin: "https://github.com/x/y.git", at: 1 }],
  });
  seedTask(at.tasks, {
    id: "other",
    title: "Another change",
    status: "running",
    repoId,
    branch: "fm/task-other",
  });
  return made;
}

const ISSUERS = ["captain", "autonomy", "direction", undefined] as const;

const guardAt = (head: string, issuer: MergeGuard["issuer"]): MergeGuard => ({
  issuer,
  head,
  prNumber: 23,
  unattended: true,
  beforeDispatch: () => undefined,
});

describe("a reviewed pull request on a branch of the project", () => {
  it("joins the next batch only on a branch no task or batch owns, into the branch work goes into", async () => {
    const wrong: string[] = [];
    let joined = 0;
    for (const [kind, branch] of Object.entries(BRANCHES))
      for (const base of ["main", "release-2"])
        for (const merge of [true, false])
          for (const [who, author] of Object.entries(AUTHORS))
            for (const issuer of goesWith(branch, base, merge) ? ISSUERS : ISSUERS.slice(0, 1)) {
              const { at, lined, approvedAt } = await project(merge);
              at.host.pull = openPull({ branch, base, ...(author ? { author } : {}) });
              const review = await at.prepare();
              const answer = await at.service.reviews.mergeReview(
                at.task.id,
                review.id,
                guardAt(HEAD, issuer),
              );
              const sent = {
                marked: review.batch === true,
                lined: lined.map(({ head, number, fork, projectBranch }) => ({
                  head,
                  number,
                  fork,
                  projectBranch,
                })),
                approvedAt,
                alone: at.forge.calls.some((call) => call.startsWith("putIn")),
              };
              const goes = goesWith(branch, base, merge);
              if (goes) joined += 1;
              const expected = {
                marked: goes,
                lined: goes ? [{ head: HEAD, number: 23, fork: "x/y", projectBranch: true }] : [],
                approvedAt: goes && who === "someone else" && issuer === "captain" ? [HEAD] : [],
                alone: !goes,
              };
              if (JSON.stringify(sent) !== JSON.stringify(expected))
                wrong.push(
                  `${kind} branch into ${base}, merge commits ${merge ? "allowed" : "refused"}, opened by ${who}, approved by ${issuer}: ${JSON.stringify(sent)}, expected ${JSON.stringify(expected)}. ${answer.text}`,
                );
            }
    expect(wrong).toEqual([]);
    expect(joined).toBe(24);
  });

  it("goes in line at the version its approval covers and at no other", async () => {
    const UPDATE = "b".repeat(40);
    const NEWER = "c".repeat(40);
    const OWNERS_PUSH = "d".repeat(40);
    const step = (
      fromHead: string,
      toHead: string,
      impact: "none" | "unknown",
    ): MergeRepairStep => ({
      fromHead,
      toHead,
      newBase: "e".repeat(40),
      impact,
      changedPaths: [],
      evidence: "a merge of main; the approved change and the update's are the same",
      validation: "the pull request's checks at the update",
      generation: 1,
      at: 2,
    });
    const carried: [string, string, Pick<MergeAuthorization, "lineage" | "undecided">][] = [
      ["no update", HEAD, { lineage: [] }],
      ["an accepted update", UPDATE, { lineage: [step(HEAD, UPDATE, "none")] }],
      [
        "a second accepted update",
        NEWER,
        { lineage: [step(HEAD, UPDATE, "none"), step(UPDATE, NEWER, "none")] },
      ],
      [
        "an update whose impact is undecided",
        HEAD,
        { lineage: [], undecided: step(HEAD, UPDATE, "unknown") },
      ],
    ];
    const wrong: string[] = [];
    let went = 0;
    for (const [carry, covers, record] of carried)
      for (const shows of [HEAD, UPDATE, NEWER, OWNERS_PUSH])
        for (const asked of [HEAD, UPDATE, NEWER, OWNERS_PUSH]) {
          const { at, lined } = await project(true);
          at.host.pull = openPull({ branch: BRANCHES["a person's"] });
          const review = await at.prepare();
          approveFork(at, review, "review", record);
          at.host.pull = { ...at.host.pull, headSha: shows };
          const answer = await at.service.reviews.mergeReview(
            at.task.id,
            review.id,
            guardAt(asked, "captain"),
          );
          const goes = shows === covers && asked === covers;
          if (goes) went += 1;
          const alone = at.forge.calls.some((call) => call.startsWith("putIn"));
          const heads = lined.map((change) => change.head);
          if (alone || JSON.stringify(heads) !== JSON.stringify(goes ? [covers] : []))
            wrong.push(
              `${carry}, shows ${shows[0]}, asked for ${asked[0]}: lined ${heads}, alone ${alone}. ${answer.text}`,
            );
        }
    expect(wrong).toEqual([]);
    expect(went).toBe(carried.length);
  });
});
