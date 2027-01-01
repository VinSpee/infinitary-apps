import type { ForgeWriteAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIRMED } from "../../../tests/helpers/confirmedDirections";
import { cleanup, fixture } from "../../../tests/helpers/githubGatewayHarness";
import { KnowledgeService } from "../knowledge/knowledgeService";

/**
 * Bounded checks of the one consent check's rules where the forge gateway
 * acts on its answer (part 2 of the approved plan for one consent model,
 * INF-8232), on the real gateway against the GitHub stand-in:
 *
 * R3: no yes lets a merge or a default-branch move go: not a named yes in
 *     words, not the task's own project, not an integration's yes.
 * R7: a write sent once, on a yes or a click, is never sent again,
 *     whatever came back: an answer, a refusal, or no answer at all.
 */

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const METER = { id: "repo-1", name: "meter", path: "/projects/meter" };
const YES = "d:intake-replies";

async function gateway() {
  const knowledge = new KnowledgeService({
    projects: { get: (id) => (id === METER.id ? METER : undefined), list: () => [METER] },
  });
  knowledge.directions.change(
    {
      op: "add",
      id: "intake-replies",
      scope: METER.id,
      text: "Outside intake send tasks may post replies and approve runs that plainly follow docs/outside-intake.md, and nothing else; anything odd or ambiguous waits for my click.",
      reason: "The captain said so in their own words.",
      heard: { from: "turn" },
    },
    CONFIRMED,
  );
  const harness = await fixture({ directions: knowledge.directions });
  const asks = (taskId: string) =>
    (harness.tasks.get(taskId)?.delivery?.writeAsks ?? []) as ForgeWriteAsk[];
  const sentTo = (path: string) =>
    harness.seen.filter((one) => one.path === path && one.method !== "GET").length;
  return { ...harness, asks, sentTo };
}

/**
 * The harness's tasks, one of each shape a write comes from: a shipping
 * task on its project, a task that only answers, a side-effect task, and a
 * task with no project, whose writes go through the github.com sign-in.
 */
const TASKS = ["task-1", "task-3", "task-side-effect", "task-2"] as const;

/** Every way a write may arrive holding a yes. */
const YES_FORMS = ["none", "words", "integration"] as const;

/** A merge, and a move of the default branch, as GitHub's API takes them. */
const GUARDED = [
  {
    method: "PUT" as const,
    path: "/repos/octo/meter/pulls/7/merge",
    body: '{"merge_method":"squash"}',
  },
  { method: "PATCH" as const, path: "/repos/octo/meter", body: '{"default_branch":"release"}' },
];

describe("the gateway acting on the one check", () => {
  it("R3: refuses a merge and a default-branch move from every task, whatever yes it holds", async () => {
    let cases = 0;
    for (const taskId of TASKS)
      for (const form of YES_FORMS)
        for (const write of GUARDED) {
          const { service, writeAs, asks, sentTo } = await gateway();
          const label = JSON.stringify({ taskId, form, write: write.path });
          const answer =
            form === "integration"
              ? await service
                  .write(taskId, write, "account", true)
                  .catch((caught: Error) => caught.message)
              : (await writeAs(taskId).run(form === "words" ? { ...write, allowance: YES } : write))
                  .text;
          cases++;
          expect(answer, label).toContain("requires the merge card");
          expect(sentTo(write.path), label).toBe(0);
          expect(asks(taskId), label).toEqual([]);
        }
    expect(cases).toBe(4 * 3 * 2);
  });

  /** The stand-in's answers: 201, a 422 refusal, and a connection dropped after the request arrived. */
  const OUTCOMES = [
    { path: "/repos/octo/meter/issues/1/comments", outcome: "answered" },
    { path: "/repos/octo/meter/issues/2/comments", outcome: "answered" },
    { path: "/repos/octo/meter/issues/3/comments", outcome: "unknown" },
  ] as const;

  it("R7: sends a write once on a named yes or a click, and never again whatever came back", async () => {
    let cases = 0;
    for (const how of ["yes", "click"] as const)
      for (const { path, outcome } of OUTCOMES) {
        const { service, writeAs, asks, sentTo } = await gateway();
        const label = JSON.stringify({ how, path });
        const write = { method: "POST" as const, path, body: '{"body":"Thanks for the report."}' };
        await writeAs("task-side-effect").run(how === "yes" ? { ...write, allowance: YES } : write);
        const [ask] = asks("task-side-effect");
        expect(ask, label).toBeDefined();
        if (how === "click") {
          expect(sentTo(path), label).toBe(0);
          await service.sendAsk("task-side-effect", ask?.id ?? "");
        }
        cases++;
        expect(sentTo(path), label).toBe(1);
        expect(asks("task-side-effect")[0]?.outcome?.kind, label).toBe(outcome);
        // A second click, or the same ask named again after a restart, sends nothing.
        expect(await service.sendAsk("task-side-effect", ask?.id ?? ""), label).toMatchObject({
          ok: false,
        });
        expect(sentTo(path), label).toBe(1);
      }
    expect(cases).toBe(2 * 3);
  });
});
