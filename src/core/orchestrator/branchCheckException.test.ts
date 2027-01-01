import { BATCH_CHECK } from "@shared/batches";
import { SETTLE_FACTS_OPEN } from "@shared/cards";
import { type BranchCheckTarget, overridePasses } from "@shared/holds";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCrewmate, reboot } from "../../../tests/helpers/crewHarness";
import { BRANCH, HEAD, home, REPO, STORY, TASK } from "../../../tests/helpers/ownBatchChangeHome";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { appPathsFor } from "../paths";
import { CardStore } from "../storage/cardStore";
import { alreadyAllowed, keptYeses } from "../tasks/alreadyAllowed";
import { WorkspaceService } from "../workspace/workspaceService";

// The batched-branch exception in docs/forge.md admits only the version and failures the card offered.
const CARD = "card-meter-merge";
const OFFER = "offer-meter-merge";
const CHECK = "unit-tests";
const MOVED = "c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7";
const ORIGIN = "https://github.com/acme/meter.git";
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function restored() {
  const at = home();
  await at.confirmed();
  at.forge.names = [CHECK];
  at.forge.states = ["failure"];
  await at.service.checks.run(TASK);
  await at.service.checkTool.checkForCrew(TASK, {
    diagnosis: {
      headSha: HEAD,
      check: CHECK,
      classification: "baseline-blocked",
      evidence: "The same date parsing test failed on unchanged main.",
    },
  });
  const destination = { repoId: REPO, branch: BRANCH, origin: ORIGIN };
  at.tasks.delivery.recordPermissionRecords(TASK, {
    completionOffers: [
      {
        cardId: CARD,
        offerId: OFFER,
        headSha: HEAD,
        presentationRevision: 1,
        destination,
        at: 1000,
      },
    ],
  });
  const cardStore = new CardStore(at.db);
  cardStore.upsert({
    id: CARD,
    taskId: TASK,
    offerId: OFFER,
    lifecycleId: "meter-card",
    author: "crewmate",
    priority: 30,
    title: STORY.title,
    meta: "meter",
    body: `<p>${STORY.whatChanged[0]}</p>${SETTLE_FACTS_OPEN}</div>`,
    status: "ready",
    createdAt: 1000,
    actions: [
      {
        id: "merge",
        label: "Merge in the next batch",
        default: true,
        effect: { kind: "merge", after: "close" },
      },
    ],
  });
  const paths = appPathsFor(at.paths);
  const supervisor = reboot(
    { ...at, paths, workspace: new WorkspaceService(paths, { pool: false }), cardStore },
    async () => fakeCrewmate(),
    {
      mergePullRequest: (id, guard, boundary) => at.service.merges.merge(id, guard, boundary),
      readPull: (id, n, task, place) => at.service.merges.pullState(id, n, task, place),
    },
  );
  stops.push(() => supervisor.disposeAll());
  return {
    at,
    supervisor,
    card: () => supervisor.cards.get(CARD),
    delivery: () => at.tasks.get(TASK)?.delivery,
    exception: () => {
      const id = supervisor.cards
        .get(CARD)
        ?.actions.find((action) => action.passes === "checks")?.id;
      if (!id) throw new Error("The card did not offer a checks exception");
      return id;
    },
  };
}

describe("the checks exception on a batch branch", () => {
  it("names the failed check, takes explicit consent and puts only the branch in line", async () => {
    const h = await restored();
    expect(h.card()?.body).toContain(CHECK);
    expect(h.card()?.actions.find((action) => action.passes === "checks")?.label).toBe(
      "Merge anyway",
    );
    expect(h.delivery()?.override).toBeUndefined();
    h.supervisor.cardActions.act(CARD, h.exception());
    expect(h.delivery()?.override).toMatchObject({
      until: "version",
      holds: ["checks"],
      branchChecks: { repoId: REPO, origin: ORIGIN, branch: BRANCH, head: HEAD, failed: [CHECK] },
    });
    const own = h.at.tasks.changesFor(TASK).find((change) => change.head.branch === BRANCH);
    expect(own?.override).toBeNull();
    expect(own?.versions.find((version) => version.head === HEAD)?.consent?.override).toMatchObject(
      { head: HEAD, holds: ["checks"] },
    );
    await vi.waitFor(() =>
      expect(h.at.open()?.members).toContainEqual(
        expect.objectContaining({ taskId: TASK, head: HEAD }),
      ),
    );

    h.at.forge.report([{ name: CHECK, state: "failure" }], "clean");
    await h.at.pass();
    expect(h.at.open()?.hold).toMatchObject({ reason: "checks", checks: [CHECK] });
  });

  // The captain's pick "treat it like a pull request's click" on the review of this change.
  it("serves and cites the branch click as standing at its version only, like a pull request's", async () => {
    const h = await restored();
    h.supervisor.cardActions.act(CARD, h.exception());
    const record = h.at.tasks.get(TASK);
    if (!record) throw new Error("Missing branch task");
    const words = `Merge anyway, on the card "${STORY.title}"`;
    expect(alreadyAllowed(h.at.tasks, record, HEAD).override).toEqual({
      words,
      holds: ["checks"],
      until: "version",
    });
    expect(keptYeses(h.at.tasks, record, HEAD)).toContainEqual(
      expect.objectContaining({ card: "standing", words }),
    );
    expect(h.supervisor.overrides.citedCaptainWords(TASK, "standing")).toEqual({
      ok: true,
      words,
      said: [words],
      cardWords: [{ text: words, card: CARD, typed: [] }],
    });
    expect(alreadyAllowed(h.at.tasks, record, MOVED).override).toBeUndefined();
    expect(keptYeses(h.at.tasks, record, MOVED).some((yes) => yes.card === "standing")).toBe(false);
  });

  it("keeps a plain click as approval, not permission to pass a failed branch check", async () => {
    const h = await restored();
    h.supervisor.cardActions.act(CARD, "merge");
    expect(h.delivery()?.mergeAuthorization?.issuer).toBe("captain");
    expect(h.delivery()?.override).toBeUndefined();
    expect(await h.at.service.merges.merge(TASK, h.at.guard())).toMatchObject({
      ok: false,
      stop: "checks",
    });
    expect(h.at.line()).toEqual([]);
  });

  it("withdraws the exception offer when a batch failed or the branch moved", async () => {
    const h = await restored();
    expect(h.card()?.actions.find((a) => a.passes === "checks")).toBeDefined();
    seedDelivery(h.at.tasks, TASK, {
      checks: {
        headSha: HEAD,
        items: [
          { name: CHECK, state: "failure" },
          { name: BATCH_CHECK, state: "failure" },
        ],
        absenceDeclared: false,
      },
    });
    expect(h.card()?.actions.find((a) => a.passes === "checks")).toBeUndefined();
    await h.at.service.checks.run(TASK);
    expect(h.card()?.actions.find((a) => a.passes === "checks")).toBeDefined();
    const stale = h.exception();
    h.at.forge.pushed = MOVED;
    await h.at.service.checks.run(TASK);
    expect(h.card()?.actions.some((action) => action.passes === "checks")).toBe(false);
    expect(() => h.supervisor.cardActions.act(CARD, stale)).toThrow();
    expect(h.delivery()?.override).toBeUndefined();
  });

  it("offers no exception for a failure its saved card cannot name", async () => {
    const h = await restored();
    const stale = h.exception();
    seedDelivery(h.at.tasks, TASK, {
      checks: {
        headSha: HEAD,
        absenceDeclared: false,
        items: [
          { name: CHECK, state: "failure" },
          { name: "typecheck", state: "failure" },
        ],
      },
    });
    expect(h.card()?.body).not.toContain("typecheck");
    expect(h.card()?.actions.some((action) => action.passes === "checks")).toBe(false);
    expect(() => h.supervisor.cardActions.act(CARD, stale)).toThrow();
    expect(h.delivery()?.override).toBeUndefined();
  });

  it("refuses a stale click when another diagnosed failure joins the card at the same head", async () => {
    const h = await restored();
    const earlier = h.exception();
    h.at.forge.names = [CHECK, "typecheck"];
    h.at.forge.states = ["failure", "failure"];
    await h.at.service.checks.run(TASK);
    await h.at.service.checkTool.checkForCrew(TASK, {
      diagnosis: {
        headSha: HEAD,
        check: "typecheck",
        classification: "baseline-blocked",
        evidence: "The typecheck also failed on unchanged main.",
      },
    });
    expect(h.card()?.body).toContain("typecheck");
    expect(h.card()?.actions.find((action) => action.passes === "checks")?.label).toBe(
      "Merge anyway",
    );
    expect(h.exception()).not.toBe(earlier);
    expect(() => h.supervisor.cardActions.act(CARD, earlier)).toThrow();
    expect(h.delivery()?.override).toBeUndefined();
  });

  it("accepts only the named failures on the same project, address, branch and commit", async () => {
    const h = await restored();
    h.supervisor.cardActions.act(CARD, h.exception());
    const delivery = h.delivery();
    const offered: BranchCheckTarget = {
      repoId: REPO,
      origin: ORIGIN,
      branch: BRANCH,
      head: HEAD,
      failed: [CHECK],
    };
    const passed: BranchCheckTarget[] = [];
    for (const repoId of [REPO, "meter-copy"])
      for (const origin of [ORIGIN, "https://github.com/acme/meter-copy.git"])
        for (const branch of [BRANCH, "fix/other"])
          for (const head of [HEAD, MOVED])
            for (const failed of [[], [CHECK], [CHECK, "typecheck"]]) {
              const candidate = { repoId, origin, branch, head, failed };
              if (overridePasses(delivery, "checks", head, candidate)) passed.push(candidate);
            }
    expect(passed).toEqual([offered]);
    for (const request of [undefined, null, "https://github.com/acme/meter/pull/31"])
      expect(overridePasses(delivery, "checks", HEAD, request)).toBe(false);
  });
});
