import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it } from "vitest";
import { HEAD, home, keptMerge, REPO, STORY } from "../../../tests/helpers/ownBatchChangeHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TypedWake, WakeFacts } from "./wakes";

describe("the stopped merge of a reviewed pull request that joins a batch", () => {
  // Intent: the approved plan for outside request #3698: the crew never rewrites the branch of a
  // reviewed pull request that is the project's own. An outside pull request reads as before.
  it.each([
    ["a branch of the project", "acme/meter", true],
    ["a contributor's fork", "contributor/meter", undefined],
  ])(
    "says whose branch it is when the kept merge of a reviewed pull request on %s stops",
    async (_where, headRepo, projectBranch) => {
      const at = home();
      const review = {
        id: "review-111",
        kind: "github",
        host: "github.com",
        owner: "acme",
        name: "meter",
        number: 111,
        headSha: HEAD,
        headRepo,
        base: "main",
        branch: "date-parsing",
        method: "squash",
        title: STORY.title,
        at: 1,
        batch: true,
      } satisfies MergeReview;
      insertTask(at.tasks, { id: "review01", repoId: REPO, branch: "fm/task-review01" });
      seedDelivery(at.tasks, "review01", {
        mergeReviews: [review],
        mergeAuthorization: standingApproval({
          target: {
            repoId: REPO,
            host: "github.com",
            owner: "acme",
            name: "meter",
            branch: "date-parsing",
            prNumber: 111,
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: HEAD,
          review,
        }),
      });
      const stopped: TypedWake[] = [];
      const kept = keptMerge(at, {
        mergeReview: async () => ({ ok: false, text: "It clashes with main.", stop: "conflict" }),
        keptStopped: (_taskId, wake) => stopped.push(wake),
      });
      await kept.runMergeAuthorization("review01");
      expect(stopped).toHaveLength(1);
      const facts = stopped[0]?.facts as Extract<WakeFacts, { kind: "kept-merge-stopped" }>;
      expect(facts).toMatchObject({ kind: "kept-merge-stopped", wait: "conflict", head: HEAD });
      expect(facts.projectBranch).toBe(projectBranch);
    },
  );
});
