import type { PullReview } from "@shared/pullReview";
import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

const NOW = Date.parse("2026-12-30T18:00:00Z");
const HEAD = "8dfa51b3d36a02be894955b0a33b802474155655";

/** What the merge card's strip says of a draft whose click starts `names`, `label` having run. */
function stripOf(names: string[], review: PullReview = { state: "required" }) {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => NOW });
  seedTask(tasks, {
    id: "t1",
    title: "Add the A2 print size",
    status: "completed",
    repoId: "print-shop",
  });
  seedDelivery(tasks, "t1", {
    mode: "direct-pr",
    prNumber: 42,
    headSha: HEAD,
    ci: "green",
    ciAt: NOW,
    reviewDraft: { number: 42, draft: true },
    pullReview: {
      ...review,
      asks: [{ name: "alice" }],
      signInMaySkip: true,
      number: 42,
      head: HEAD,
      at: NOW - 60_000,
    },
    checks: {
      headSha: HEAD,
      items: [
        { name: "label", state: "success", onReady: true },
        ...names.map((name) => ({ name, state: "skipped" as const, onReady: true as const })),
      ],
      absenceDeclared: false,
    },
  });
  const facts = new SettleFacts(
    {
      tasks,
      repos: {
        get: () => ({ id: "print-shop", name: "print-shop", reviewGate: { state: "on" } }),
      },
    } as unknown as CrewSupervisorOptions,
    { now: () => NOW, taskDelivery: () => "direct-pr", reviewOpen: () => false },
  );
  const parts = (facts.strip("t1") ?? "").split(
    /(?=<span class="inf-foot-(?:state|rest)|<span data-fact=|<\/p>)/,
  );
  const part = (fact: string) => parts.find((item) => item.includes(`data-fact="${fact}"`));
  const words = (fact: string) =>
    part(fact)
      ?.replace(/<svg.*?<\/svg>/, "")
      .replace(/<[^>]*>/g, "")
      .trim();
  const level = (fact: string) => part(fact)?.match(/data-level="(\w+)"/)?.[1];
  return Object.assign(words, { level });
}

// Outside issue #3747: the card says which checks the click starts instead of "Checks passed", and
// never that a merge which waits for them goes at once.
describe("a merge card's draft whose click starts checks", () => {
  it("names the checks the click starts, and says the merge waits for them", () => {
    const two = stripOf(["lint", "test"]);
    expect(two("checks")).toBe("Checks lint and test start once marked ready");
    expect(two("approval")).toBe(
      "Approval your click marks it ready, then merges once its checks pass; your sign-in may merge without a review",
    );
    expect(stripOf(["lint"])("checks")).toBe("Checks lint starts once marked ready");
    expect(stripOf(["lint", "test", "build", "docs"])("checks")).toBe(
      "Checks 4 start once marked ready",
    );
  });

  it("names a changes request already there, which the waiting merge never passes", () => {
    const by = (changesBy?: PullReview["changesBy"]) =>
      stripOf(["lint"], { state: "changes-requested", ...(changesBy ? { changesBy } : {}) });
    const bob = by([{ name: "bob" }]);
    expect(bob("approval")).toBe("Approval changes requested by @bob");
    expect(by()("approval")).toBe("Approval changes requested");
    // The mark a ready pull request's card gives the same words.
    expect(bob.level("approval")).toBe("warn");
    expect(stripOf(["lint"]).level("approval")).toBe("waiting");
  });
});
