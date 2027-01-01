/**
 * A question about a live check stays the captain's to answer with a click
 * (outside request #3225). A card revised without its unanswered request kept
 * its buttons while the app refused each of them, and the check was then
 * approved from a standing direction about spelling. Each case drives the
 * crewmate's card and report tools and the captain's click.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ValidationScenario } from "@shared/liveValidation";
import { expect, it, vi } from "vitest";
import {
  askedOn,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { crewmateCardPicturesDir } from "../paths";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const HEAD = "a".repeat(40);
const CHECK: ValidationScenario = {
  id: "own-account",
  source: "Fix the sign-in check.",
  importance: "required",
  action: "Run the sign-in check against your own GitHub account.",
  expected: "The check signs in and reads the account's name.",
  adverse: "A stand-in account would not show the real sign-in.",
  environment: "The app, signed in with your own GitHub account",
  signal: "The check's transcript names the account.",
  boundary: "Your real GitHub account",
  resources: "Your own GitHub account, signed in through the app",
  cost: "One sign-in check; it changes nothing on the account",
};
/** A second check the same card may list. */
const OTHER: ValidationScenario = {
  ...CHECK,
  id: "own-meter",
  action: "Read your own power meter through the app.",
  resources: "Your own meter account",
  cost: "One read of the meter",
};
const APPROVE = { id: "approve", label: "Approve the check", default: true };
const HOLD = { id: "hold", label: "Not now" };

/** A crewmate's card asking about the check, up and unanswered, and a direction about spelling confirmed before it. */
async function asked() {
  const crewmate = fakeCrewmate();
  let knowledge: KnowledgeService | undefined;
  const h = setup(crewmate, {
    knowledge: (registry) => {
      knowledge = new KnowledgeService({
        projects: { get: (id) => registry.get(id), list: () => registry.list() },
      });
      return knowledge;
    },
  });
  seedProject(h.db, {
    id: "sign-in",
    name: "sign-in",
    path: scratchDir("infinitary-sign-in-"),
    origin: "https://github.com/octo/sign-in.git",
    delivery: "direct-pr",
  });
  const rule = { from: "card", card: "card-fm-rule", title: "Keep this rule?" } as const;
  /** A direction the captain confirmed on a card at `saidAt`, saved now. */
  const direct = (id: string, text: string, saidAt = Date.now()) =>
    knowledge?.directions.change(
      {
        op: "add",
        id,
        scope: "everywhere",
        text,
        reason: "The captain asked for it.",
        heard: rule,
      },
      { confirm: rule, clickedAt: saidAt, heardAt: saidAt },
    );
  /** The captain's press on the app's own card for this direction, which asks for each change and each resume. */
  const pressed = (id: string) =>
    ({ from: "card", card: `app-direction-${id}`, title: "This standing direction?" }) as const;
  const changeThenPause = (id: string, text: string) => {
    knowledge?.directions.change(
      { op: "revise", id, text, reason: "The captain changed it.", heard: pressed(id) },
      { confirm: pressed(id) },
    );
    knowledge?.directions.change({ op: "pause", id, reason: "Stop it for now." });
  };
  const resume = (id: string) =>
    knowledge?.directions.change(
      { op: "resume", id, reason: "The captain wants it back.", heard: pressed(id) },
      { confirm: pressed(id) },
    );
  direct("d-spell1", "Write every release note in British spelling.");
  vi.advanceTimersByTime(1_000);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Fix the sign-in check",
    intent: intentOf("fix the sign-in check"),
    repoId: "sign-in",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  const spec = h.specs[0];
  if (!spec?.onReport || !spec.onCard) throw new Error("the crewmate's tools are not bound");
  const { onReport, onCard } = spec;
  await onReport("Planned.", undefined, {
    validation: {
      kind: "plan",
      previousRevision: 0,
      reason: "Real account.",
      scenarios: [CHECK, OTHER],
    },
  });
  const request = (id: string, allowance?: string, scenario = CHECK.id) =>
    onReport("The check's approval.", undefined, {
      validation: {
        kind: "request",
        request: {
          kind: "check",
          id,
          head: HEAD,
          scenario,
          ...(allowance ? { allowance } : {}),
        },
      },
    });
  /** Records a run in which only `scenario` ran, and passed. */
  const run = (scenario: ValidationScenario) => {
    const transcript = "read the account\n";
    const dir = crewmateCardPicturesDir(h.paths, taskId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${taskId}-transcript.txt`), transcript);
    return onReport("The check ran.", undefined, {
      validation: {
        kind: "run",
        id: "run-1",
        head: HEAD,
        scenarioRevision: 1,
        completion: "complete",
        verdict: "inconclusive",
        reason: "One check ran; the other waits.",
        observations: [CHECK, OTHER].map(({ id, expected }) =>
          id === scenario.id
            ? {
                scenario: id,
                result: "pass" as const,
                live: true,
                actual: expected,
                evidence: ["transcript"],
                standIns: [],
                unproven: [],
                attempted: [],
              }
            : {
                scenario: id,
                result: "untested" as const,
                live: false,
                actual: "It did not run this time.",
                evidence: [],
                standIns: [],
                unproven: [expected],
                attempted: ["The other check alone"],
                reason: "Only the other check ran.",
              },
        ),
        evidence: [
          {
            id: "transcript",
            description: "The check's transcript",
            digest: createHash("sha256").update(transcript).digest("hex"),
            bytes: Buffer.byteLength(transcript),
            file: `${taskId}-transcript.txt`,
          },
        ],
      },
    });
  };
  const runs = () =>
    h.tasks
      .get(taskId)
      ?.delivery?.liveValidation?.runs.map(({ id, checkApprovals }) => ({ id, checkApprovals }));
  await request("ask-1");
  const show = async (over: Partial<Parameters<typeof onCard>[0]> = {}) =>
    onCard({
      id: "signin-check",
      title: "Approve the sign-in check on your account?",
      body: "<p>The check signs in with your own account and changes nothing on it.</p>",
      actions: [APPROVE, HOLD],
      validationDecision: { request: "ask-1", action: APPROVE.id },
      ...over,
    });
  await show();
  await endTurn(crewmate, taskId, "The check waits on your approval.");
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the check's card did not go up");
  const states = () =>
    h.tasks
      .get(taskId)
      ?.delivery?.liveValidation?.permissions.map(({ request: { id }, state, yes }) => ({
        id,
        state,
        yes,
      }));
  const click = (action = APPROVE.id) => {
    const shown = h.supervisor.cards.shown(card.id);
    h.supervisor.cardActions.act(card.id, action, "chrome", undefined, {
      id: crypto.randomUUID(),
      offerId: shown?.offerId,
      lifecycleId: shown?.lifecycleId,
    });
  };
  const replied = async (words: string) => {
    h.supervisor.cardActions.replyToCard(card.id, words);
    await vi.waitFor(() =>
      expect(crewmate.promptCalls.length + crewmate.steer.mock.calls.length).toBeGreaterThan(1),
    );
    return askedOn(h.supervisor, card.id);
  };
  return {
    ...h,
    crewmate,
    taskId,
    card,
    direct,
    changeThenPause,
    resume,
    request,
    run,
    runs,
    show,
    states,
    click,
    replied,
  };
}

it("refuses a revision that drops the unanswered request, and the card still takes the captain's click", async () => {
  const h = await asked();
  const answersMessage = await h.replied("What does the check read?");
  const revised = {
    title: "Approve the sign-in check, which reads only your account name?",
    reply: "It reads only the account name.",
    answersMessage,
  };
  await expect(h.show({ ...revised, validationDecision: undefined })).rejects.toThrow(
    /still asks the captain about check request ask-1, unanswered/,
  );
  expect(h.supervisor.cards.get(h.card.id)?.title).toBe(h.card.title);
  await h.show(revised);
  await endTurn(h.crewmate, h.taskId, "Revised.");
  expect(h.supervisor.cards.shown(h.card.id)?.title).toBe(revised.title);
  h.click();
  expect(h.states()).toEqual([{ id: "ask-1", state: "approved", yes: h.card.id }]);
});

it("lets a revision with no buttons withdraw the question", async () => {
  const h = await asked();
  const answersMessage = await h.replied("Leave the check out.");
  await h.show({
    title: "The check is no longer needed",
    reply: "I left it out.",
    answersMessage,
    actions: [],
    validationDecision: undefined,
  });
  await endTurn(h.crewmate, h.taskId, "Withdrawn.");
  expect(h.supervisor.cards.shown(h.card.id)).toMatchObject({
    title: "The check is no longer needed",
    actions: [],
  });
});

it("approves a waiting check only from a direction confirmed after its question went up", async () => {
  const h = await asked();
  await expect(h.request("ask-2", "d:d-spell1")).rejects.toThrow(
    `already asked as request ask-1 on card ${h.card.id}, which still waits for the captain's click, and d:d-spell1 rests on a yes given before that question went up`,
  );
  expect(h.states()).toEqual([{ id: "ask-1", state: "requested", yes: undefined }]);
  vi.advanceTimersByTime(1_000);
  h.direct("d-checks", "Run live checks on my own GitHub account without asking.");
  vi.advanceTimersByTime(1_000);
  // Asking again on the same card is still the question the captain was first shown.
  await h.show({ title: "Approve the sign-in check, which reads your account name?" });
  await h.request("ask-2", "d:d-checks");
  expect(h.states()).toContainEqual({ id: "ask-2", state: "approved", yes: "d:d-checks" });
});

it("counts a check its card's list no longer names as waiting no more", async () => {
  const h = await asked();
  await h.request("ask-meter", undefined, OTHER.id);
  const answersMessage = await h.replied("Ask about both at once.");
  await h.show({
    reply: "Both are listed now.",
    answersMessage,
    validationDecision: { request: "ask-1", action: APPROVE.id, checks: ["ask-meter"] },
  });
  await endTurn(h.crewmate, h.taskId, "Both checks wait on you.");
  await expect(h.request("early", "d:d-spell1", OTHER.id)).rejects.toThrow(
    /already asked as request ask-meter/,
  );
  await h.show({
    title: "Approve the sign-in check alone?",
    validationDecision: { request: "ask-1", action: APPROVE.id },
  });
  await endTurn(h.crewmate, h.taskId, "The meter check left the list.");
  await h.request("from-direction", "d:d-spell1", OTHER.id);
  expect(h.states()).toContainEqual({
    id: "from-direction",
    state: "approved",
    yes: "d:d-spell1",
  });
});

it("goes by when the captain's click confirmed a direction, not when it was saved, also behind an override", async () => {
  const saidAt = Date.now();
  const h = await asked();
  vi.advanceTimersByTime(1_000);
  h.direct("d-late1", "Run live checks on my own GitHub account.", saidAt);
  await expect(h.request("ask-2", "d:d-late1")).rejects.toThrow(
    "d:d-late1 rests on a yes given before that question went up",
  );
  const cited = h.supervisor.overrides.citedDirection(h.taskId, "d:d-late1");
  if (!cited.ok) throw new Error(cited.text);
  const override = { ...cited, holds: ["proof" as const], until: "task" as const };
  expect(h.supervisor.overrides.declareOverride(h.taskId, override)).toMatchObject({ ok: true });
  await expect(h.request("ask-3", "standing")).rejects.toThrow(
    "standing rests on a yes given before that question went up",
  );
});

// The approved plan: only the captain's click resumes a paused yes, so that click is when it was given.
it("counts a resumed direction from the click that resumed it, not from the change confirmed before", async () => {
  const h = await asked();
  h.changeThenPause("d-spell1", "Run live checks on my own GitHub account without asking.");
  vi.advanceTimersByTime(1_000);
  await h.request("ask-meter", undefined, OTHER.id);
  await h.show({
    validationDecision: { request: "ask-1", action: APPROVE.id, checks: ["ask-meter"] },
  });
  await endTurn(h.crewmate, h.taskId, "Both checks wait on you.");
  vi.advanceTimersByTime(1_000);
  h.resume("d-spell1");
  await h.request("from-resume", "d:d-spell1", OTHER.id);
  expect(h.states()).toContainEqual({ id: "from-resume", state: "approved", yes: "d:d-spell1" });
});

// Review of outside request #3225's fix: the approval was recorded, then its run was refused.
it.each(["direction", "override resting on one"])(
  "accepts the run of a check approved from a %s saved after the click that confirmed it",
  async (kind) => {
    const h = await asked();
    const saidAt = Date.now();
    vi.advanceTimersByTime(1_000);
    h.direct("d-late3", "Run live checks on my own accounts.", saidAt);
    let allowance = "d:d-late3";
    if (kind !== "direction") {
      vi.advanceTimersByTime(1_000);
      const cited = h.supervisor.overrides.citedDirection(h.taskId, allowance);
      if (!cited.ok) throw new Error(cited.text);
      const override = { ...cited, holds: ["proof" as const], until: "task" as const };
      expect(h.supervisor.overrides.declareOverride(h.taskId, override)).toMatchObject({
        ok: true,
      });
      allowance = "standing";
    }
    await h.request("from-yes", allowance, OTHER.id);
    await h.run(OTHER);
    expect(h.runs()).toEqual([{ id: "run-1", checkApprovals: ["from-yes"] }]);
  },
);

it("refuses anyone else's revision of a card whose question waits, and the click still answers it", async () => {
  const h = await asked();
  const revised = h.supervisor.contributeAsFirstmate({
    id: h.card.id,
    expectedRevision: h.supervisor.cards.get(h.card.id)?.offerId,
    title: "Approve the sign-in check, in fewer words?",
    body: h.card.body,
    actions: [APPROVE, HOLD],
  });
  expect(revised).toMatchObject({
    effect: "refused",
    refusal: expect.stringContaining("check request ask-1, unanswered"),
  });
  h.click();
  expect(h.states()).toEqual([{ id: "ask-1", state: "approved", yes: h.card.id }]);
});

it("keeps the captain's no over a direction they confirmed before it and that was saved after", async () => {
  const saidAt = Date.now();
  const h = await asked();
  h.click(HOLD.id);
  vi.advanceTimersByTime(1_000);
  h.direct("d-late2", "Run live checks on my own GitHub account.", saidAt);
  await expect(h.request("ask-2", "d:d-late2")).rejects.toThrow(/declined/);
  expect(h.states()).toEqual([{ id: "ask-1", state: "declined", yes: undefined }]);
});
