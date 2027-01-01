/**
 * Where a crewmate's consent card stands, over every order of asks and
 * answers (outside request #2906). The rule: a consent card reads as a yes
 * exactly when the captain chose its yes on the version it shows now and the
 * app still keeps that yes; an open, declined, withdrawn or taken-back card
 * never does, and the read always says who answered.
 *
 * Bound: one card with one question, asked once or twice, the second time for
 * the same thing or for more; each ask left open, set aside, answered yes,
 * answered no by the other button or by the question, put off, pressed by the
 * card's own script, or closed by its crewmate or by the app; and the yes the
 * app keeps left or taken back after each. A put-off card takes no second ask
 * before it returns. Every case goes through the crew's and the captain's own
 * doors, and is read back through the task read and the card read.
 */
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { CardRead } from "./cardThreads";
import type { ConsentStanding } from "./consentStanding";

fakeCrewTimersEachTest();

const NARROW = "starting the Android emulator on this computer for this task's screen checks";
const WIDER = "starting the Android emulator and signing in to the store on it";
/** Each way an ask can end, with what the rule says of the card then and who gave it that. */
const ENDS = {
  open: ["waiting", "nobody yet"],
  // The card's corner only puts it aside: it chooses nothing (INF-2794).
  aside: ["waiting", "nobody yet"],
  yes: ["yes", "captain"],
  no: ["declined", "captain"],
  "yes button, answered no": ["declined", "captain"],
  later: ["put-off", "captain"],
  script: ["withdrawn", "crewmate"],
  "crewmate's close": ["withdrawn", "crewmate"],
  "app's close": ["withdrawn", "app"],
} as const;
type End = keyof typeof ENDS;
const EACH_END = Object.keys(ENDS) as End[];
type Round = { covers: string; end: End; takesBack: boolean };

/** What the yes the app keeps covers after these rounds, told from the rounds alone. */
const keptAfter = (done: readonly Round[]) =>
  done.reduce<string | undefined>((kept, { covers, end, takesBack }) => {
    if (takesBack) return undefined;
    return end === "yes" ? covers : kept;
  }, undefined);

/** These rounds and one more ask, for each way it can end; a yes is taken back only where one is kept. */
const andThen = (done: readonly Round[], covers: string): Round[][] =>
  EACH_END.flatMap((end) => {
    const left = [...done, { covers, end, takesBack: false }];
    return keptAfter(left) ? [left, [...done, { covers, end, takesBack: true }]] : [left];
  });
const CASES = andThen([], NARROW).flatMap((first) => [
  first,
  ...(first[0]?.end === "later" ? [] : [NARROW, WIDER]).flatMap((covers) => andThen(first, covers)),
]);
/** Every order once, by its first round and what its second ask covers, so no one test plays more than 19. */
const GROUPS = new Map<string, Round[][]>();
for (const order of CASES) {
  const [first, second] = order;
  const asked = second?.covers === WIDER ? "asked again for more" : "left, or asked the same again";
  const group = `first ask ${first?.end}${first?.takesBack ? ", taken back" : ""}, ${asked}`;
  GROUPS.set(group, [...(GROUPS.get(group) ?? []), order]);
}

function ruled(done: readonly Round[]) {
  const last = done.at(-1) as Round;
  const [state, by] = ENDS[last.end];
  return { state: last.end === "yes" && last.takesBack ? "taken-back" : state, by };
}

const answer = (value: "yes" | "no") => ({
  answers: [{ name: "use", values: [value], labels: [value], changed: true }],
});

async function played(done: readonly Round[]) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Check the tablet screens",
    intent: intentOf("check the tablet screens"),
  });
  // The wait polls on the real clock, 50 ms apart by default, for every order played.
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1), { interval: 1 });
  const spec = h.specs[0];
  if (!spec?.onCard || !spec.onCloseCard) throw new Error("the crewmate has no card doors");
  const id = `card-${taskId}-emulator`;
  let answered = false;
  for (const [round, { covers, end, takesBack }] of done.entries()) {
    vi.setSystemTime(Date.now() + 60_000);
    if (round > 0) await h.supervisor.steer.steerCrewmate(taskId, "Ask about the emulator again.");
    // An answered card takes no new question until a note brought it back.
    if (answered)
      await spec.onCard({ id: "emulator", title: "Noted", body: "<p>Noted.</p>", actions: [] });
    await spec.onCard({
      id: "emulator",
      title: "Use the Android emulator?",
      body: '<p>The screen checks need the Android emulator.</p><fieldset data-inf-options-only><legend>Use it?</legend><label><input type="radio" name="use" value="yes" data-inf-recommended> Yes</label><label><input type="radio" name="use" value="no"> No</label></fieldset>',
      actions: [
        { id: "yes", label: "Use the emulator", default: true },
        { id: "no", label: "Not now" },
        { id: "later", label: "Not until I ask", until: { kind: "word" } },
      ],
      allows: { action: "yes", covers, when: [{ question: "use", values: ["yes"] }] },
    });
    await endTurn(crewmate, taskId, "The emulator waits on your answer.");
    vi.setSystemTime(Date.now() + 60_000);
    const card = h.supervisor.cards.get(id);
    if (!card) throw new Error("the ask did not go up");
    if (end === "script") h.supervisor.cardActions.act(id, "yes", "frame");
    else if (end === "aside") h.supervisor.cards.dismiss(card);
    else if (end === "crewmate's close")
      await spec.onCloseCard({ cardId: id, reason: "Not needed." });
    else if (end === "app's close") h.supervisor.cards.retireTaskCards(taskId, "the work changed");
    else if (end === "yes") h.supervisor.cardActions.act(id, "yes", "chrome", answer("yes"));
    else if (end === "yes button, answered no")
      h.supervisor.cardActions.act(id, "yes", "chrome", answer("no"));
    else if (end !== "open") h.supervisor.cardActions.act(id, end, "chrome");
    await tick();
    answered = ENDS[end][1] === "captain" && end !== "later";
    if (answered) await endTurn(crewmate, taskId, "I read the answer and go on with the phone.");
    if (takesBack) h.supervisor.overrides.withdrawAllowance(taskId, id);
  }
  const row = (await spec.onQueryTasks?.({ key: h.tasks.get(taskId)?.key ?? taskId }))?.rows[0];
  const card = JSON.parse((await spec.onReadCard?.(id)) ?? "") as CardRead;
  return { row, card };
}

describe("a consent card's standing after every order of asks and answers", () => {
  it.each([...GROUPS])("reads a yes exactly when the app keeps it: %s", async (_, orders) => {
    expect(CASES).toHaveLength(206);
    for (const done of orders) {
      const { state, by } = ruled(done);
      const kept = keptAfter(done);
      const { row, card } = await played(done);
      const told = JSON.stringify(done);
      const consent = row?.consents?.[0] as ConsentStanding;
      expect([told, consent.state, consent.by]).toEqual([told, state, by]);
      expect([told, row?.allowed?.map((yes) => yes.covers)]).toEqual([told, kept && [kept]]);
      for (const words of [consent.words, card.body, row?.card, row?.card_words]) {
        const saysYes = words?.includes("the app keeps that yes") === true;
        const saysNothing = words?.includes("allows nothing") === true;
        expect([told, saysYes, saysNothing]).toEqual([told, state === "yes", state !== "yes"]);
        expect(words).not.toContain("is kept as your yes to");
      }
    }
  });
});
