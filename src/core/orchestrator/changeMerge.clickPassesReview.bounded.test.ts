import type { PullReview } from "@shared/pullReview";
import { describe, expect, it, vi } from "vitest";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import type { ForgeCheckState, ForgePull, ForgeReadiness } from "../forge";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

vi.setConfig({ testTimeout: 180_000 });

/**
 * The captain's answer for a merge that waited for the checks ready starts, where GitHub requires a
 * review the sign-in may skip: "Merge on that first click". The choice as it was offered: the merge
 * goes past the required review by itself once the checks pass, "only for that click, at that
 * version, and never past a changes request".
 *
 * A bounded check: every combination of the values below, each a kept approval's own run on the
 * real ChangeMerge over a pull request that is ready but not clean. A ready mark made after a
 * person took the pull request back to a draft is not that click's; a draft read within the
 * minute GitHub's reads may trail the ready request says nothing of the kind.
 */
const APPROVED = "feedbeef";
const CLICKS = ["said to merge without an approval", "promised to wait"] as const;
/**
 * `draftAt`: how long after the send a reading found it a draft, ready again by the merge;
 * `round`: that reading was the check watch's, of the change alone, while a check still ran.
 */
const SENDS: {
  name: string;
  sent?: { approval: string; head: string };
  draftAt?: number;
  round?: true;
}[] = [
  { name: "this click sent it", sent: { approval: "click", head: APPROVED } },
  { name: "this click sent an earlier version", sent: { approval: "click", head: "earlier0" } },
  {
    name: "this click sent it, and a read trailed",
    sent: { approval: "click", head: APPROVED },
    draftAt: 59_999,
  },
  {
    name: "this click sent it, and a person took it back to a draft",
    sent: { approval: "click", head: APPROVED },
    draftAt: 60_000,
  },
  {
    name: "this click sent it, and a round trailed",
    sent: { approval: "click", head: APPROVED },
    draftAt: 59_999,
    round: true,
  },
  {
    name: "this click sent it, and a round read it taken back to a draft",
    sent: { approval: "click", head: APPROVED },
    draftAt: 60_000,
    round: true,
  },
  { name: "another click sent it", sent: { approval: "another", head: APPROVED } },
  { name: "someone else marked it ready" },
];
/** Where nobody but this click marked the approved version ready. */
const MARKED_IT_READY = [
  "this click sent it",
  "this click sent it, and a read trailed",
  "this click sent it, and a round trailed",
];
const alice = [{ name: "alice" }];
const REVIEWS: (PullReview | undefined)[] = [
  { state: "required", waitsOn: alice },
  // Only the project's own rule asks for it, so GitHub holds the merge for something else.
  { state: "required", waitsOn: alice, projectRule: true },
  { state: "changes-requested", changesBy: alice },
  { state: "unknown" },
  { state: "none" },
  { state: "approved" },
  undefined,
];
const READINESS: ForgeReadiness[] = ["blocked", "behind"];
const CHECKS: ForgeCheckState[] = ["success", "pending", "failure"];

class HeldForge extends FakeForge {
  readiness: ForgeReadiness = "blocked";
  review: PullReview | undefined;
  async pull(number: number): Promise<ForgePull> {
    return {
      number,
      state: "open",
      merged: false,
      headSha: APPROVED,
      base: "main",
      branch: "fm/task-ab12cd34",
      headRepo: "x/y",
      title: "fix: ship the meter",
      readiness: this.readiness,
      ...(this.review ? { review: this.review } : {}),
    };
  }
}

describe("a waited merge passes a required review only on the click that sent the draft and said so (bounded)", () => {
  it.each(SENDS)(
    "$name: every click, review, sign-in, readiness and check result",
    async (send) => {
      let cases = 0;
      let merged = 0;
      const each = CLICKS.flatMap((click) =>
        REVIEWS.flatMap((review) =>
          (review ? [true, false] : [false]).flatMap((maySkip) =>
            READINESS.flatMap((readiness) =>
              CHECKS.map((check) => ({ click, review, maySkip, readiness, check })),
            ),
          ),
        ),
      );
      for (const { click, review, maySkip, readiness, check } of each) {
        cases += 1;
        const forge = new HeldForge();
        forge.states = [check];
        forge.review = review && {
          ...review,
          ...(maySkip ? { signInMaySkip: true as const } : {}),
        };
        let now = 1_000_000;
        const harness = setup({ forge, now: () => now });
        await insertDirectPrTask(harness.tasks, harness.repos);
        harness.tasks.delivery.recordChangeEvidence("ab12cd34", {
          prNumber: 23,
          reviewDraft: {
            number: 23,
            draft: false,
            ...(send.sent ? { sent: { ...send.sent, at: now } } : {}),
          },
        });
        if (send.draftAt !== undefined) {
          now += send.draftAt;
          if (send.round) {
            forge.states = ["pending"];
            if (forge.change) forge.change = { ...forge.change, number: 23, draft: true };
            expect(await harness.service.checks.readWatched("ab12cd34")).toMatchObject({
              kind: "pending",
            });
            forge.states = [check];
            if (forge.change) forge.change = { ...forge.change, draft: false };
          } else {
            forge.readiness = "draft";
            harness.service.checks.observeReview("ab12cd34", await forge.pull(23));
          }
        }
        forge.readiness = readiness;
        const answer = await harness.service.merges.merge("ab12cd34", {
          head: APPROVED,
          prNumber: 23,
          unattended: true,
          approval: "click",
          ...(click === CLICKS[0] ? { withoutApproval: true as const } : {}),
          beforeDispatch: () => undefined,
        });
        // Worked out from the captain's choice alone, never from the code.
        const goes =
          click === "said to merge without an approval" &&
          MARKED_IT_READY.includes(send.name) &&
          review?.state === "required" &&
          !review.projectRule &&
          maySkip &&
          readiness === "blocked" &&
          check === "success";
        const where = `${click}; ${send.name}; review ${review?.state}${review?.projectRule ? " by the project" : ""}; may skip ${maySkip}; ${readiness}; ${check}`;
        expect(answer.ok, where).toBe(goes);
        expect(forge.calls.filter((call) => call.startsWith("putIn")).length, where).toBe(
          goes ? 1 : 0,
        );
        if (goes) merged += 1;
        await freeSpentMemory();
      }
      expect(cases).toBe(2 * (6 * 2 + 1) * 2 * 3);
      expect(merged).toBe(MARKED_IT_READY.includes(send.name) ? 1 : 0);
    },
  );
});
