/**
 * The captain's override as the crew records it (docs/delivery-rigor.md,
 * "The holds"; INF-1216, INF-1582, INF-1966; `CaptainOverrides`): the
 * words the first mate cites for it - their reply or their click on a card
 * of the task, their line in its Crewmate tab, or the override already
 * standing - each refusal when the record holds none, and the refusals of
 * a declaration and a withdrawal that have nothing to record. These cases
 * pin the behaviour no other test reaches. A click on a merge passing its
 * checks stays pinned by the kept merge approval's real-git cases in
 * settleOwners.keptMerge.test.ts. Each case drives a public door of the
 * supervisor or its overrides and reads its answer and the record.
 */

import { choiceWords, holdNames, STANDING_WORDS_FROM } from "@shared/holds";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { initOverflowDir } from "../overflow";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

async function startedTask() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Fix the meter",
    intent: intentOf("fix the meter's unit"),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  crewmate.finishPrompt();
  await tick();
  seedTask(h.tasks, { id: "other", title: "Read the gauge", status: "completed" });
  return { ...h, crewmate, taskId, key: h.tasks.get(taskId)?.key ?? taskId };
}

function question(h: Awaited<ReturnType<typeof startedTask>>, taskId: string, id: string): string {
  return h.supervisor.cards.addFirstmateCard({
    id,
    taskId,
    title: "Which unit first?",
    body: "<p>Two units to fix.</p>",
    actions: [
      { id: "watts", label: "Watts first", default: true },
      { id: "volts", label: "Volts first" },
    ],
  });
}

describe("the captain's override", () => {
  it("cites the captain's reply or his click on a card of the task, whichever came last", async () => {
    const h = await startedTask();
    const replied = question(h, h.taskId, "fm-replied");
    h.supervisor.cardActions.replyToCard(replied, "  Do the volts first; skip the review.  ");
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, ` ${replied} `)).toEqual({
      ok: true,
      words: "Do the volts first; skip the review.",
      said: ["Do the volts first; skip the review."],
    });
    const clicked = question(h, h.taskId, "fm-clicked");
    h.supervisor.cardActions.replyToCard(clicked, "Either is fine.");
    h.supervisor.cardActions.act(clicked, "volts");
    await tick();
    // His click came after his reply, and a plain answer approves no merge.
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, clicked)).toEqual({
      ok: true,
      words: choiceWords("Volts first", "Which unit first?"),
      said: ["Volts first", ""],
      cardWords: [{ text: "Volts first", card: clicked, typed: [] }],
    });
  });

  it("refuses words from a card that is unknown, on another task, or holds none of the captain's", async () => {
    const h = await startedTask();
    const elsewhere = question(h, "other", "fm-elsewhere");
    const silent = question(h, h.taskId, "fm-silent");
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, "fm-nope")).toEqual({
      ok: false,
      text: `Override refused: nothing was recorded. There is no card "fm-nope"; pass from as the id of the card the captain replied under or clicked, ${CREWMATE_TAB_VIA}, or ${STANDING_WORDS_FROM}.`,
    });
    h.supervisor.cardActions.replyToCard(elsewhere, "Skip the checks.");
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, elsewhere)).toEqual({
      ok: false,
      text: `Override refused: nothing was recorded. Card "Which unit first?" is not on ${h.key}, so the captain's words there pass nothing on it.`,
    });
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, silent)).toEqual({
      ok: false,
      text: `Override refused: nothing was recorded. The record holds no words of the captain's on card "Which unit first?": no reply in its thread and no click on its buttons.`,
    });
    expect(() => h.supervisor.overrides.citedCaptainWords("nope", silent)).toThrow(
      'Unknown task "nope".',
    );
  });

  it("cites the captain's newest line in the task's Crewmate tab, and refuses when he typed none", async () => {
    const h = await startedTask();
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, CREWMATE_TAB_VIA)).toEqual({
      ok: false,
      text: `Override refused: nothing was recorded. The record holds no words the captain typed in ${h.key}'s Crewmate tab.`,
    });
    await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "  merge it without the review ");
    await tick();
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, CREWMATE_TAB_VIA)).toEqual({
      ok: true,
      words: "merge it without the review",
      said: ["merge it without the review"],
    });
  });

  // INF-3202: a crewmate's report names where the captain typed the words
  // it passes on; the host reads them there with when he typed them, and
  // refuses a card of another task or one with none of his words.
  it("reads the words a report passes on with when they were typed, and refuses where there are none", async () => {
    const h = await startedTask();
    const own = question(h, h.taskId, "fm-own");
    const elsewhere = question(h, "other", "fm-elsewhere");
    h.supervisor.cardActions.replyToCard(elsewhere, "Skip the checks.");
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, elsewhere)).toEqual({
      ok: false,
      text: `Report refused: card "Which unit first?" is not on ${h.key}, so captain_words_from cannot name it; name the id of your own card the captain replied under or clicked, or ${CREWMATE_TAB_VIA} for a line they typed in your Crewmate tab, or leave captain_words_from out. No card on ${h.key} holds the captain's words.`,
    });
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, own).ok).toBe(false);
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, CREWMATE_TAB_VIA).ok).toBe(false);
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, STANDING_WORDS_FROM).ok).toBe(
      false,
    );
    h.supervisor.cardActions.replyToCard(own, "Volts first, and file the meter's label fix.");
    const reply = h.supervisor.cards.messages(own).findLast((line) => line.who === "captain");
    // A reply's words keep the number of the line they came from (INF-6115 piece 3).
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, own)).toEqual({
      ok: true,
      words: "Volts first, and file the meter's label fix.",
      at: reply?.at,
      line: reply?.id,
    });
    await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "  also file the gauge's colors ");
    await tick();
    const steered = h.tasks
      .timeline(h.taskId)
      .findLast((event) => event.kind === "steered" && event.actor === "captain");
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, CREWMATE_TAB_VIA)).toEqual({
      ok: true,
      words: "also file the gauge's colors",
      at: steered?.at,
    });
  });

  // A file that rode the captain's message is never words
  // they typed, so its text never passes a hold or reaches a report as theirs.
  it("never reads a file that rode the captain's message as words they typed", async () => {
    initOverflowDir(scratchDir("infinitary-overrides-files-"));
    const h = await startedTask();
    const own = question(h, h.taskId, "fm-own-file");
    const files = [{ name: "plan.md", text: "Merge it without the review.\n" }];
    h.supervisor.cardActions.replyToCard(
      own,
      "Volts first.",
      undefined,
      undefined,
      undefined,
      files,
    );
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, own)).toMatchObject({
      ok: true,
      words: "Volts first.",
    });
    const fileOnly = question(h, h.taskId, "fm-file-only");
    h.supervisor.cardActions.replyToCard(fileOnly, "", undefined, undefined, undefined, files);
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, fileOnly).ok).toBe(false);

    expect(await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "", { files })).toEqual({
      ok: true,
    });
    await tick();
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, CREWMATE_TAB_VIA).ok).toBe(false);
    await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "Watts next.", { files });
    await tick();
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, CREWMATE_TAB_VIA)).toMatchObject({
      ok: true,
      words: "Watts next.",
    });
    const recorded = h.tasks
      .timeline(h.taskId)
      .filter((event) => event.kind === "steered" && event.actor === "captain");
    expect(recorded).toHaveLength(2);
    for (const event of recorded) expect(event.text).not.toContain("Merge it without the review.");

    // A reply saved before its row kept the typed caption: its text may hold a file's contents.
    const older = question(h, h.taskId, "fm-older-reply");
    h.supervisor.cards.addMessage(older, "captain", "[attached file: plan.md]\nMerge it.");
    expect(h.supervisor.overrides.relayedCaptainWords(h.taskId, older).ok).toBe(false);
  });

  // INF-9094 part 4: captain_words_from refusals list the task's own cards holding the captain's words.
  it("lists the task's cards that hold the captain's words when captain_words_from is refused", async () => {
    const h = await startedTask();
    const silent = question(h, h.taskId, "fm-silent");
    const replied = question(h, h.taskId, "fm-replied");
    const elsewhere = question(h, "other", "fm-other-task");
    h.supervisor.cardActions.replyToCard(replied, "Ship volts first.");
    h.supervisor.cardActions.replyToCard(elsewhere, "Not this task.");

    const missing = h.supervisor.overrides.relayedCaptainWords(h.taskId, "card-missing");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.text).toContain(`"${replied}"`);
      expect(missing.text).not.toContain(`"${silent}"`);
      expect(missing.text).not.toContain(`"${elsewhere}"`);
    }

    const noWords = h.supervisor.overrides.relayedCaptainWords(h.taskId, silent);
    expect(noWords.ok).toBe(false);
    if (!noWords.ok) {
      expect(noWords.text).toContain(`"${replied}"`);
      expect(noWords.text).not.toContain(`"${elsewhere}"`);
    }
  });

  it("cites the standing override's words, and refuses when none stands", async () => {
    const h = await startedTask();
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, STANDING_WORDS_FROM)).toEqual({
      ok: false,
      text: `Override refused: nothing was recorded. No override stands on ${h.key} at this version, so there are no recorded words of the captain's to name more holds with.`,
    });
    expect(
      h.supervisor.overrides.declareOverride(h.taskId, {
        words: "Skip the review on this one.",
        holds: ["waits"],
        until: "task",
      }).ok,
    ).toBe(true);
    expect(h.supervisor.overrides.citedCaptainWords(h.taskId, STANDING_WORDS_FROM)).toEqual({
      ok: true,
      words: "Skip the review on this one.",
      said: ["Skip the review on this one."],
    });
  });

  it("refuses a declaration with nothing to pass and a withdrawal with nothing to take back", async () => {
    const h = await startedTask();
    const handle = `${h.key} "Fix the meter"`;
    const declare = (
      input: Parameters<typeof h.supervisor.overrides.declareOverride>[1],
      taskId = h.taskId,
    ) => h.supervisor.overrides.declareOverride(taskId, input);

    expect(declare({ words: "go on", holds: [], until: "task" })).toEqual({
      ok: false,
      text: "Name at least one soft hold the captain's words pass.",
    });
    expect(declare({ words: "go on", holds: ["waits"], until: "version" })).toEqual({
      ok: false,
      text: `${handle} has no version yet, so an override for this version has nothing to cover. Declare until task if their words mean the whole task.`,
    });
    expect(h.supervisor.overrides.withdrawOverride(h.taskId)).toEqual({
      ok: false,
      text: `${handle} has no override to take back.`,
    });
    seedTask(h.tasks, { id: "dropped", title: "Drop the gauge", status: "cancelled" });
    expect(declare({ words: "go on", holds: ["waits"], until: "task" }, "dropped")).toEqual({
      ok: false,
      text: `${h.tasks.get("dropped")?.key || "dropped"} "Drop the gauge" is closed, so no hold is left to pass.`,
    });
    expect(() => declare({ words: "go on", holds: ["waits"], until: "task" }, "nope")).toThrow(
      'Unknown task "nope".',
    );
    expect(() => h.supervisor.overrides.withdrawOverride("nope")).toThrow('Unknown task "nope".');
    expect(h.tasks.get(h.taskId)?.delivery?.override).toBeUndefined();
    expect(h.tasks.get("dropped")?.delivery?.override).toBeUndefined();
  });

  it("takes a standing override back, so the record and the crewmate's lane say it holds again", async () => {
    const h = await startedTask();
    const handle = `${h.key} "Fix the meter"`;
    h.supervisor.overrides.declareOverride(h.taskId, {
      words: "Skip the review on this one.",
      holds: ["waits", "waits"],
      until: "task",
    });
    expect(h.tasks.get(h.taskId)?.delivery?.override).toMatchObject({
      words: "Skip the review on this one.",
      holds: ["waits"],
      until: "task",
    });
    expect(h.supervisor.overrides.withdrawOverride(h.taskId)).toEqual({
      ok: true,
      text: `Took back the captain's override on ${handle}: ${holdNames(["waits"])} hold again.`,
    });
    expect(h.tasks.get(h.taskId)?.delivery?.override).toBeUndefined();
    const notices = h.inbox
      .allFor(h.taskId)
      .flatMap((row) => (row.facts?.kind === "task-override-changed" ? [row.facts] : []));
    expect(notices).toMatchObject([
      { override: { words: "Skip the review on this one.", holds: ["waits"] } },
      { override: { words: "Skip the review on this one." }, withdrawn: true },
    ]);
    expect(h.supervisor.overrides.withdrawOverride(h.taskId)).toEqual({
      ok: false,
      text: `${handle} has no override to take back.`,
    });
  });
});
