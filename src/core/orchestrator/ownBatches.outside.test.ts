import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it } from "vitest";
import { home, PARSER, REPO } from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { BATCH_DESCRIPTION_WORDS } from "../batches/description";
import { BATCH_SENT_BACK_WORDS } from "./batchSentBackWords";
import { renderWake } from "./wakes";

describe("a reviewed pull request in a batch of a person's own, wired to the task record", () => {
  // An outside pull request a review task approved on its saved-story card, put in line.
  function outsideApproved(at: ReturnType<typeof home>, headRepo = "contributor/meter") {
    const head = "5d4c3b2a1908f7e6d5c4b3a291807f6e5d4c3b2a";
    const review = {
      id: "review-111",
      kind: "github",
      host: "github.com",
      owner: "acme",
      name: "meter",
      number: 111,
      headSha: head,
      headRepo,
      base: "main",
      branch: "date-parsing",
      method: "squash",
      title: "fix(parser): accept a trailing Z",
      at: 1,
      batch: true,
    } satisfies MergeReview;
    insertTask(at.tasks, { id: "review01", repoId: REPO, branch: "fm/task-review01" });
    seedDelivery(at.tasks, "review01", {
      checkTarget: review,
      mergeAuthorization: standingApproval({
        id: "approval-outside",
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
        approvedHead: head,
      }),
    });
    at.enqueue({
      taskId: "review01",
      branch: "date-parsing",
      head,
      title: review.title,
      body: "",
      at: 1,
      number: 111,
      fork: headRepo,
      ...(headRepo === "acme/meter" ? { projectBranch: true as const } : {}),
    });
    return head;
  }

  // Intent: INF-7279's approved plan, "The click on a reviewed fork pull request's merge card puts
  // the reviewed version in line" - the saved-story merge card included, whose kept approval names
  // the review only by its pull request's number and the contributor's branch.
  it("carries an outside pull request approved on its saved-story card, whose approval names its review only by number", async () => {
    const at = home();
    outsideApproved(at);
    await at.pass();
    expect(at.members()).toEqual(["review01"]);
  });

  // Intent: INF-7279's approved plan, "If a batch is held because of the outside change's own
  // code, the change goes back to its review task. That task shows a changes-requested reply on a
  // card and sends it only on the captain's click."
  it("tells an outside pull request's review task, once its batch sends it back, to ask its author for changes and never to repair it on the batch", async () => {
    const at = home();
    at.approve(PARSER);
    const head = outsideApproved(at);
    await at.pass();
    expect([...(at.members() ?? [])].sort()).toEqual([PARSER.id, "review01"]);
    at.forge.report([{ name: "unit-tests", state: "failure" }]);
    await at.pass();
    await at.batches().answer(REPO, {
      action: "send-back",
      head: at.forge.batchHead,
      changes: [{ taskId: "review01", reason: "its date test fails on the batch's version" }],
    });
    const sent = at.heard.steered.find((entry) => entry.taskId === "review01");
    expect(sent?.wake.facts).toMatchObject({ kind: "batch-sent-back", head, outside: true });
    const said = renderWake(sent!.wake);
    expect(said).toContain(BATCH_SENT_BACK_WORDS.outside);
    expect(said).not.toContain(BATCH_SENT_BACK_WORDS.reproof);
  });

  // Intent: the approved plan for outside request #3698: a pull request on a branch of the project
  // reads merged with its batch, the crew never rewrites that branch, and the captain chooses who
  // fixes a real failure. None of its words call the branch's owner a contributor.
  it("describes a pull request on a branch of the project as the project's own, and asks who fixes it once it is sent back", async () => {
    const at = home();
    at.approve(PARSER);
    const head = outsideApproved(at, "acme/meter");
    await at.pass();
    expect(at.forge.batch?.body).toContain(BATCH_DESCRIPTION_WORDS.projectBranch(["#111"]));
    expect(at.forge.batch?.body).not.toContain("outside this project");
    at.forge.report([{ name: "unit-tests", state: "failure" }]);
    await at.pass();
    await at.batches().answer(REPO, {
      action: "send-back",
      head: at.forge.batchHead,
      changes: [{ taskId: "review01", reason: "its date test fails on the batch's version" }],
    });
    const sent = at.heard.steered.find((entry) => entry.taskId === "review01");
    expect(sent?.wake.facts).toMatchObject({ kind: "batch-sent-back", head, projectBranch: true });
    const said = renderWake(sent!.wake);
    expect(said).toContain(BATCH_SENT_BACK_WORDS.projectBranch);
    expect(said).not.toMatch(/contributor|Repair it on your branch/);
  });
});
