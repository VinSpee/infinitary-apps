/**
 * Where a standing direction was heard from the captain (INF-6987's approved
 * plan, piece P; docs/knowledge.md, "Where a direction was heard"): each
 * revision records whether the captain's own words for it were heard and from
 * where. That is where words came from and no yes: only their click on a card
 * showing the exact words is one (INF-23140). Each case drives the first
 * mate's own app_change with the real card stack and Crewmate tab, and reads
 * the saved direction back from Knowledge.
 */

import { join } from "node:path";
import { ACTIONS } from "@shared/actions";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { CONFIRMED } from "../../../tests/helpers/confirmedDirections";
import {
  bindDirections,
  fakeClockEachTest,
  notifyProse,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { mergeDirectionOf, mergeQuestion } from "../decisions/mergeQuestion";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { openInMemoryDatabase } from "../storage/db";
import { keptYeses } from "../tasks/alreadyAllowed";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { DIRECTION_REFUSED } from "./captainOverrides";

fakeClockEachTest();

type Harness = ReturnType<typeof setup>;

/** The first mate's app_change on the direction line, answering its text. */
async function direction(h: Harness, value: Record<string, unknown>, evidence: string) {
  const result = await toolsOf(h.specs)
    .get("app_change")
    ?.execute(`direction-${String(value.id ?? value.text)}`, {
      action: "direction",
      value,
      evidence,
    });
  return result?.content[0]?.text ?? "";
}

function readDirection(knowledge: KnowledgeService, id: string) {
  const read = knowledge.directions.read({ id });
  if (read.state !== "ready") throw new Error(`No direction ${id}: ${read.state}`);
  return read.direction;
}

function card(h: Harness, title: string, body = "<p>Shall I keep this as a rule?</p>") {
  return h.supervisor.addFirstmateCard({
    title,
    body,
    actions: [
      { id: "keep", label: "Keep it", default: true },
      { id: "skip", label: "Not now" },
    ],
  });
}

describe("where the captain's words for a direction were heard", () => {
  it("marks each revision heard where its cited words are: this turn, a card and a task's Crewmate tab", async () => {
    const h = setup({
      silent: true,
      seedTasks: [
        {
          id: "t-journeys",
          title: "Run the journeys",
          status: "idle",
          sessionFile: "/tmp/t-j.jsonl",
        },
      ],
    });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const changes = vi.spyOn(knowledge.directions, "change");
    const key = h.tasks.get("t-journeys")?.key ?? "t-journeys";
    expect(
      (
        await h.supervisor.steer.steerFromCrewmateTab(
          "t-journeys",
          "From now on run every journey before a merge.",
        )
      ).ok,
    ).toBe(true);
    const tabAt = Date.now();
    vi.advanceTimersByTime(1_000);
    const turnAt = Date.now();
    await h.agent.converse("From now on, squash-merge every pull request.");
    vi.advanceTimersByTime(1_000);
    // Before the reply below, which becomes the turn's latest message.
    expect(
      await direction(
        h,
        { op: "add", id: "squash", text: "Squash-merge every pull request.", from: "turn" },
        "The captain said it in this turn.",
      ),
    ).not.toContain(DIRECTION_REFUSED);
    const cardAt = Date.now();
    const releases = card(h, "Ask before each release?");
    h.supervisor.cardActions.replyToCard(releases, "Yes, ask me before every release.");
    await tick();
    vi.advanceTimersByTime(1_000);

    await direction(
      h,
      { op: "add", id: "releases", text: "Ask before every release.", from: releases },
      "The captain replied on the card.",
    );
    await direction(
      h,
      {
        op: "add",
        id: "journeys",
        text: "Run every journey before a merge.",
        from: CREWMATE_TAB_VIA,
        task: key,
      },
      "The captain typed it in the task's Crewmate tab.",
    );

    expect(readDirection(knowledge, "squash")).toMatchObject({
      heard: { from: "turn" },
      history: [{ revision: 1, heard: { from: "turn" } }],
    });
    expect(readDirection(knowledge, "releases")).toMatchObject({
      heard: { from: "card", card: releases, title: "Ask before each release?" },
      history: [{ heard: { from: "card", card: releases } }],
    });
    expect(readDirection(knowledge, "journeys")).toMatchObject({
      heard: { from: "crewmate-tab", task: key },
    });
    // Outside request #3225: each carries when the captain gave its words, not when it was saved.
    const given = changes.mock.calls.map(([change, by]) => [
      change.op === "add" && change.id,
      by?.heardAt,
    ]);
    expect(Object.fromEntries(given)).toEqual({
      squash: turnAt,
      releases: cardAt,
      journeys: tabAt,
    });
  });

  it("refuses a citation the record does not hold, and saves nothing", async () => {
    const h = setup({
      silent: true,
      seedTasks: [
        { id: "t-quiet", title: "A quiet task", status: "idle", sessionFile: "/tmp/t-q.jsonl" },
      ],
    });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const key = h.tasks.get("t-quiet")?.key ?? "t-quiet";
    const silent = card(h, "Keep the rule?");
    await h.agent.converse("hello");
    const attempts = [
      [{ from: "card-nope" }, `${DIRECTION_REFUSED} There is no card "card-nope"`],
      [
        { from: silent },
        `${DIRECTION_REFUSED} The record holds no words of the captain's on card "Keep the rule?"`,
      ],
      [
        { from: CREWMATE_TAB_VIA, task: key },
        `${DIRECTION_REFUSED} The record holds no words the captain typed in ${key}'s Crewmate tab.`,
      ],
      [{ from: CREWMATE_TAB_VIA }, `${DIRECTION_REFUSED} crewmate-tab names a task's words`],
      [{ task: key }, `${DIRECTION_REFUSED} task names a task only beside from.`],
    ] as const;
    for (const [citation, refusal] of attempts) {
      expect(
        await direction(
          h,
          { op: "add", id: "kept-rule", text: "Keep the rule.", ...citation },
          "Cited words that are not there.",
        ),
      ).toContain(refusal);
      expect(knowledge.directions.read({ id: "kept-rule" })).toEqual({ state: "missing" });
    }
  });

  it("saves a scheduled wake's change unheard, and refuses its citations", async () => {
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    await h.agent.converse("hello");
    const replied = card(h, "Keep the review rule?");
    h.supervisor.cardActions.replyToCard(replied, "Keep it.");
    notifyProse(h.db, h.agent, "scheduled: review directions", "scheduled");
    // Each turn ends in turn until the scheduled check's own turn runs.
    for (let turns = 0; !h.session.prompts.at(-1)?.includes("review directions"); turns++) {
      if (turns > 4) throw new Error("The scheduled check never ran.");
      h.session.emitTurnEnd("done");
      h.session.resolveNextPrompt();
      await tick();
    }
    const rule = "Review every direction once a week.";
    const weekly = await direction(
      h,
      { op: "add", id: "weekly", text: rule },
      "The first mate's own judgment on a scheduled check.",
    );
    expect(weekly).not.toContain(DIRECTION_REFUSED);
    // A scheduled wake carries no words of the captain's, so nothing could have been cited.
    expect(weekly).not.toContain("Not confirmed:");
    const saved = readDirection(knowledge, "weekly");
    expect(saved.heard).toBeUndefined();
    expect(saved.history[0]?.heard).toBeUndefined();
    for (const from of [replied, "turn"])
      expect(
        await direction(
          h,
          { op: "revise", id: "d:weekly", text: `${rule} Ask first.`, from },
          "Claimed words on a scheduled check.",
        ),
      ).toContain(DIRECTION_REFUSED);
    expect(readDirection(knowledge, "weekly")).toMatchObject({ revision: 1, text: rule });
  });
});

describe("what a change that cites none of the turn's words is told first", () => {
  // INF-9366 finding 1, the captain's pick "Start a task now to build it": a
  // direction widened after the captain's click was saved unheard, and only
  // a list field said so, which ended the yes it already gave.

  it("says first that a save with no citation in a typed turn is guidance, and never offers those typed words as a yes", async () => {
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    await h.agent.converse("From now on, squash-merge every pull request.");
    const answer = await direction(
      h,
      { op: "add", id: "squash", text: "Squash-merge every pull request and branch." },
      "The first mate widened it.",
    );
    expect(JSON.parse(answer).notice).toBe(
      "Not confirmed: this change cited no words of the captain's, though this turn carries words the captain typed. " +
        "Revision 1 of d:squash is guidance saved on your judgment alone: it approves nothing, and no crewmate can use it as the captain's yes. " +
        "No click of this turn's showed these exact words. If the captain stated this rule, revise it again with from naming where, and the app's card asks for their click; what they typed alone is no yes.",
    );
    expect(readDirection(knowledge, "squash")).toMatchObject({ revision: 1 });
    expect(readDirection(knowledge, "squash").heard).toBeUndefined();
    // Retiring guidance on judgment alone is said too.
    const retired = await direction(h, { op: "retire", id: "d:squash" }, "No longer needed.");
    expect(JSON.parse(retired).notice).toContain(
      "d:squash, guidance the captain never confirmed, is retired on your judgment alone; say so in your answer if they did not ask for it.",
    );
  });

  // INF-13678's approved call plan: the actions that need the captain's own
  // typed words stay on cards on a call; docs/knowledge.md says `turn` is
  // for words the captain typed this turn.
  it("refuses turn for words spoken on a call, and offers no citation as a yes when it saves", async () => {
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    await h.agent.converse({ text: "From now on, squash-merge every pull request.", spoken: true });
    expect(
      await direction(
        h,
        { op: "add", id: "squash", text: "Squash-merge every pull request.", from: "turn" },
        "The captain said it on the call.",
      ),
    ).toContain(
      `${DIRECTION_REFUSED} This turn's words were spoken on a call, not typed: save the change as guidance by leaving from out, or ask the captain on a card that shows the exact words and cite that card's id.`,
    );
    expect(knowledge.directions.read({ id: "squash" })).toEqual({ state: "missing" });
    const answer = await direction(
      h,
      { op: "add", id: "squash", text: "Squash-merge every pull request." },
      "The captain said it on the call.",
    );
    expect(JSON.parse(answer).notice).toBe(
      "Not confirmed: this change cited no words of the captain's, though this turn carries words the captain spoke on a call. " +
        "Revision 1 of d:squash is guidance saved on your judgment alone: it approves nothing, and no crewmate can use it as the captain's yes. " +
        "No click of this turn's showed these exact words. If the captain stated this rule, revise it again with from naming where, and the app's card asks for their click; what they typed alone is no yes.",
    );
    expect(readDirection(knowledge, "squash").heard).toBeUndefined();
  });

  it("names the clicked card as the citation that confirms when it showed these words, and that citation does", async () => {
    const h = setup({ silent: true, crewKnowledge: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const text = "Run checks on self-hosted and hosted runners without asking.";
    const runners = card(
      h,
      "Allow hosted runners too?",
      `<figure data-inf-wording data-inf-reach="first-mate" data-inf-accept="keep"><blockquote data-inf-after>${text}</blockquote></figure>`,
    );
    h.supervisor.cardActions.act(runners, "keep", "chrome");
    await tick();
    const answer = await direction(
      h,
      { op: "add", id: "runners", scope: "captain", text },
      "The captain chose Keep it.",
    );
    expect(JSON.parse(answer).notice).toBe(
      `Not confirmed: this change cited no words of the captain's, though this turn carries the captain's click on card "Allow hosted runners too?". ` +
        "Revision 1 of d:runners is guidance saved on your judgment alone: it approves nothing, and no crewmate can use it as the captain's yes. " +
        `Their click on card "${runners}" showed these exact words: revise d:runners again with the same text and from "${runners}" to make them their yes.`,
    );
    expect(
      await direction(
        h,
        { op: "revise", id: "d:runners", text, from: runners },
        "The captain chose Keep it.",
      ),
    ).not.toContain("Not confirmed:");
    expect(readDirection(knowledge, "runners")).toMatchObject({
      revision: 2,
      heard: { from: "card", card: runners },
      confirmed: { from: "card", card: runners },
    });
  });
});

describe("a cited click changes a confirmed direction only as its card showed", () => {
  // The person's choice "Changes to a direction you confirmed: its words, reach or end".
  it("asks on the app's card when the change also drops the task the direction ends with", async () => {
    const h = setup({
      silent: true,
      crewKnowledge: true,
      seedTasks: [{ id: "t-ship", title: "Ship the check", status: "idle" }],
    });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const old = "Run the staging check before a merge.";
    const text = "Run the staging and docs checks before a merge.";
    knowledge.directions.change(
      {
        op: "add",
        id: "staging",
        text: old,
        until: { task: "t-ship", key: "t-ship" },
        reason: "Kept on a card.",
      },
      CONFIRMED,
    );
    const widen = card(
      h,
      "Add the docs check?",
      `<figure data-inf-wording data-inf-reach="first-mate" data-inf-accept="keep"><blockquote data-inf-before>${old}</blockquote><blockquote data-inf-after>${text}</blockquote></figure>`,
    );
    h.supervisor.cardActions.act(widen, "keep", "chrome");
    await tick();
    await direction(
      h,
      { op: "revise", id: "d:staging", text, until: null, from: widen },
      "The captain chose Keep it.",
    );
    expect(readDirection(knowledge, "staging")).toMatchObject({
      revision: 1,
      text: old,
      until: { taskId: "t-ship" },
      waiting: { kind: "change", text },
    });
  });
});

// INF-11646's approved plan, part keep-reach: a correction offer's Keep
// saves at the reach its button names, so the captain's click there hears a
// direction only at that reach. The offer's owner answers each Keep's reach.
describe("a Keep click on a correction offer hears only its own reach", () => {
  function offerCard(h: Harness) {
    const id = h.supervisor.addFirstmateCard({
      title: "Keep this for future work?",
      body: "<p>Keep this instruction for your first mate only?</p>",
      actions: [
        { id: "just-this-time", label: "Just this time", declines: true },
        { id: "keep-other", label: "Keep everywhere" },
        { id: "keep", label: "Keep for your first mate only", default: true },
      ],
    });
    const reaches: Record<string, string> = { keep: "captain", "keep-other": "everywhere" };
    h.supervisor.cards.setKeepReach((cardId, actionId) =>
      cardId === id ? (reaches[actionId] ?? null) : undefined,
    );
    return id;
  }
  const text = "Route every review to the build computer.";

  it("refuses a save at another reach than the Keep pressed, and saves nothing", async () => {
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const offer = offerCard(h);
    h.supervisor.cardActions.act(offer, "keep", "chrome");
    await tick();
    expect(
      await direction(
        h,
        { op: "add", id: "reviews", scope: "everywhere", text, from: offer },
        "The captain pressed Keep.",
      ),
    ).toContain(
      `${DIRECTION_REFUSED} The captain's Keep on card "Keep this for future work?" kept the instruction at scope captain, not everywhere`,
    );
    expect(knowledge.directions.read({ id: "reviews" })).toEqual({ state: "missing" });
    await direction(
      h,
      { op: "add", id: "reviews", scope: "captain", text, from: offer },
      "The captain pressed Keep.",
    );
    expect(readDirection(knowledge, "reviews")).toMatchObject({
      scope: "captain",
      heard: { from: "card", card: offer },
    });
  });

  it("hears the second Keep at its own reach, and a click its owner reports as no Keep at none", async () => {
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    const offer = offerCard(h);
    h.supervisor.cardActions.act(offer, "keep-other", "chrome");
    await tick();
    await direction(
      h,
      { op: "add", id: "everywhere-rule", scope: "everywhere", text, from: offer },
      "The captain pressed Keep everywhere.",
    );
    expect(readDirection(knowledge, "everywhere-rule")).toMatchObject({
      scope: "everywhere",
      heard: { from: "card", card: offer },
    });
    const declined = offerCard(h);
    h.supervisor.cardActions.act(declined, "just-this-time", "chrome");
    await tick();
    expect(
      await direction(
        h,
        { op: "add", id: "declined-rule", scope: "captain", text, from: declined },
        "The captain pressed Just this time.",
      ),
    ).toContain(
      `${DIRECTION_REFUSED} The captain's click on card "Keep this for future work?" kept no instruction, so it heard none.`,
    );
    expect(knowledge.directions.read({ id: "declined-rule" })).toEqual({ state: "missing" });
  });
});

describe("only a confirmed current revision is a yes", () => {
  const HARBOR = { id: "repo-harbor", name: "harbor", path: "/projects/harbor" };

  it("hears a later revision only from its own citation, and lists only confirmed ones as kept yeses and as directions a merge may rest on", () => {
    const knowledge = new KnowledgeService({
      projects: { get: (id) => (id === HARBOR.id ? HARBOR : undefined), list: () => [HARBOR] },
    });
    const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
    seedTask(tasks, { id: "t-check", title: "Check harbor", status: "running", repoId: HARBOR.id });
    const record = tasks.get("t-check");
    if (!record) throw new Error("No task.");
    const yeses = () =>
      keptYeses(tasks, record, undefined, knowledge.directions).map((y) => y.card);
    /** The directions the merge question offers as permitting a merge. */
    const merges = () =>
      Object.keys(
        mergeQuestion(knowledge.directions.applying(HARBOR.id).map(mergeDirectionOf)).criteria,
      ).filter((choice) => choice.startsWith("merge:"));
    const add = (id: string, text: string, by = {}) =>
      knowledge.directions.change(
        { op: "add", id, scope: HARBOR.id, text, reason: "Kept.", heard: { from: "turn" } },
        by,
      );
    add("staging", "Run the staging check without asking.", CONFIRMED);
    add("typed-only", "Run the slow check without asking.");
    expect(yeses()).toEqual(["d:staging"]);
    expect(merges()).toEqual(["merge:d:staging"]);
    knowledge.directions.change(
      {
        op: "revise",
        id: "d:staging",
        expectedRevision: 1,
        text: "Run the staging and slow checks without asking.",
        reason: "The captain widened it on the app's card.",
      },
      CONFIRMED,
    );
    const staging = knowledge.directions.read({ id: "staging" });
    expect(staging.state === "ready" && staging.direction.heard).toBeUndefined();
    expect(
      staging.state === "ready" &&
        staging.direction.history.map(({ revision, heard }) => ({ revision, heard })),
    ).toEqual([
      { revision: 2, heard: undefined },
      { revision: 1, heard: { from: "turn" } },
    ]);
    expect(yeses()).toEqual(["d:staging"]);
    knowledge.directions.change({ op: "pause", id: "d:staging", reason: "Stop it for now." });
    expect(yeses()).toEqual([]);
    expect(merges()).toEqual([]);
  });

  // Outside request #3225: a yes given before a question is no answer to it, however late it was saved.
  it("counts a yes from the click that gave it, also where the time of its words was not kept", () => {
    const dir = scratchDir("infinitary-words-time-");
    const open = () =>
      new KnowledgeService({
        dir,
        projects: { get: (id) => (id === HARBOR.id ? HARBOR : undefined), list: () => [HARBOR] },
      });
    const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
    seedTask(tasks, { id: "t-check", title: "Check harbor", status: "running", repoId: HARBOR.id });
    const record = tasks.get("t-check");
    if (!record) throw new Error("No task.");
    const saidAt = Date.now();
    vi.advanceTimersByTime(60_000);
    const savedAt = Date.now();
    const knowledge = open();
    const clicked = {
      from: "card",
      card: "card-staging",
      title: "Keep the staging rule?",
    } as const;
    knowledge.directions.change(
      {
        op: "add",
        id: "staging",
        scope: HARBOR.id,
        text: "Run the staging check without asking.",
        reason: "The captain chose Keep.",
        heard: clicked,
      },
      { confirm: clicked, clickedAt: saidAt, heardAt: saidAt },
    );
    const yes = (service: KnowledgeService, card = "d:staging") =>
      keptYeses(tasks, record, undefined, service.directions).find((each) => each.card === card);
    expect(yes(knowledge)).toMatchObject({ at: savedAt, heardAt: saidAt });
    // Words typed earlier are the captain's yes only from their click on the app's card.
    knowledge.directions.change(
      {
        op: "add",
        id: "smoke",
        scope: HARBOR.id,
        text: "Run the smoke check without asking.",
        reason: "The captain said so.",
        heard: { from: "turn" },
      },
      { heardAt: saidAt, ask: "app-directions-turn" },
    );
    vi.advanceTimersByTime(60_000);
    const pressedAt = Date.now();
    knowledge.directions.change(
      { op: "confirm", directions: [{ id: "smoke", revision: 1 }] },
      { confirm: { from: "card", card: "app-directions-turn" } },
    );
    expect(yes(knowledge, "d:smoke")).toMatchObject({ at: savedAt, heardAt: pressedAt });
    knowledge.close();
    // The collection as a build before the words' time left it.
    const older = new Database(join(dir, "knowledge.db"));
    older.exec(
      "ALTER TABLE direction_heard DROP COLUMN heard_at; DELETE FROM schema_migrations WHERE version = 7;",
    );
    older.close();
    const reopened = open();
    expect(yes(reopened)).toMatchObject({ at: savedAt, heardAt: saidAt });
    reopened.close();
  });
});

describe("what a direction change answers", () => {
  it("refuses a mirrored heard field by naming from and all four citations, and saves nothing", async () => {
    // Intent: issue #612 / INF-9628 gap (a) - passing the read-side `heard`
    // field must point the first mate at `from` and its four citations.
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    await h.agent.converse("From now on, keep builds quiet.");
    const replied = card(h, "Keep builds quiet?");
    h.supervisor.cardActions.replyToCard(replied, "Yes, keep builds quiet.");
    await tick();

    const refused = await direction(
      h,
      {
        op: "add",
        id: "quiet-builds",
        text: "Keep builds quiet.",
        heard: { from: "card", card: replied },
      },
      "The captain replied on the card.",
    );
    expect(refused).toContain(DIRECTION_REFUSED);
    expect(refused).toMatch(/\bheard\b/);
    expect(refused).toMatch(/\bfrom\b/);
    expect(refused).toContain("turn");
    expect(refused).toContain("card's id");
    expect(refused).toContain(CREWMATE_TAB_VIA);
    expect(refused).toContain("standing");
    expect(knowledge.directions.read({ id: "quiet-builds" })).toEqual({ state: "missing" });
  });

  it("says in words what each change approves and which card asks", async () => {
    // Intent: issue #612 / INF-9628 gap (b) - a save that is no yes states in
    // words that it passes no hold; INF-23140 - a cited one names the app's
    // card that asks, and a change to a confirmed one saves nothing.
    const h = setup({ silent: true });
    const knowledge = h.knowledge as KnowledgeService;
    bindDirections(h.agent, knowledge);
    await h.agent.converse("From now on, run checks before merge.");
    const replied = card(h, "Run checks before merge?");
    h.supervisor.cardActions.replyToCard(replied, "Yes, run checks before merge.");
    await tick();

    const rule = "Run checks before merge.";
    const answerTo = async (value: Record<string, unknown>) =>
      JSON.parse(await direction(h, value, "Saving the checks rule.")).answer;

    expect(await answerTo({ op: "add", id: "checks", text: rule })).toEqual({
      id: "d:checks",
      revision: 1,
      confirmed: false,
      note: "Saved as guidance, which approves nothing and passes no hold, and no card asks the captain about it. When they asked for this rule, revise it with the same text citing from.",
    });
    const cited = await answerTo({ op: "revise", id: "d:checks", text: rule, from: replied });
    const { card: ask } = readDirection(knowledge, "checks").waiting ?? {};
    expect(cited).toEqual({
      id: "d:checks",
      revision: 2,
      confirmed: false,
      waiting: "confirm",
      note: `Saved as guidance, which approves nothing and passes no hold. The app's card ${ask} asks the captain to confirm its exact words. Write no card for it.`,
    });

    knowledge.directions.change(
      { op: "confirm", directions: [{ id: "checks", revision: 2 }] },
      CONFIRMED,
    );
    const widened = `${rule} Skip them for docs.`;
    const waits = await answerTo({ op: "revise", id: "d:checks", text: widened });
    expect(waits).toMatchObject({ revision: 2, confirmed: true, waiting: "change" });
    expect(waits.note).toContain(
      "Nothing was saved: the captain confirmed d:checks, so this waits for their click.",
    );
    expect(readDirection(knowledge, "checks")).toMatchObject({ revision: 2, text: rule });

    const paused = await answerTo({ op: "pause", id: "d:checks" });
    expect(paused).toMatchObject({ revision: 2, confirmed: "paused" });
    expect(paused.note).toContain("it is no yes and passes no hold until the captain clicks");
  });

  // INF-23140: Activity shows a change's old and new words and whether the
  // person confirmed it, or that it waits for their click.
  it("words each Activity line with the old and new words and what stands", () => {
    const text = "Run every check before a merge.";
    const from = "Run checks before merge.";
    const line = (value: Record<string, unknown>) => ACTIONS.direction.done(value);
    expect(line({ op: "add", text })).toBe(
      `Saved a standing direction as guidance, which approves nothing: “${text}”`,
    );
    expect(line({ op: "add", text, confirmed: true })).toBe(
      `Saved a standing direction you confirmed: “${text}”`,
    );
    expect(line({ op: "revise", text, from, waits: true })).toBe(
      `Asked you to change a standing direction from “${from}” to “${text}”. The old words stay in force until you click`,
    );
    expect(line({ op: "revise", text, from: text, waits: true, paused: true })).toBe(
      `Paused a standing direction and asked you to change where or how long it applies: “${text}”`,
    );
    expect(line({ op: "revise", text, from, confirmed: true })).toBe(
      `Changed a standing direction as you confirmed, from “${from}” to “${text}”`,
    );
    expect(line({ op: "revise", text, from: text, moved: true })).toBe(
      `Changed where or how long a standing direction you have not confirmed applies: “${text}”`,
    );
    expect(line({ op: "revise", text, from: text, moved: false })).toBe(
      `Saved a standing direction as guidance, which approves nothing: “${text}”`,
    );
    expect(line({ op: "retire", text, waits: true })).toBe(
      `Asked you to retire a standing direction, which stays in force until you click: “${text}”`,
    );
    expect(line({ op: "retire", text, wasConfirmed: true })).toBe(
      `Retired a standing direction you had confirmed: “${text}”`,
    );
  });
});
