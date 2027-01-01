import { type Card, type CardAction, withAnythingElse } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  SETTLE_DISCARD,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { CardChoiceUnavailableError } from "./cardActions";

fakeCrewTimersEachTest();

/**
 * The rule, from outside issue #2901 and docs/card-authoring.md ("The card's
 * one field"): a choice is saved only when the opening it was pressed on is
 * the one that stands now, whichever version of it was pressed. Any other
 * press is refused and changes nothing: no card, no record and nothing told
 * to the card's author. The one press of a closed card that is not refused is
 * the choice it closed on, made again and carrying nothing of its own: that
 * answer was used, so it changes nothing and says nothing.
 *
 * A bounded check: every kind of button, pressed by a click and by a call's
 * voice, and an ordinary choice made by the card's own page, against
 * everything that can have happened to its card since the screen drew it, run
 * on the real card actions with the expected answer worked out from the rule.
 */

const BUTTONS = {
  "an ordinary choice": {},
  "a put-off": { until: { kind: "word" } },
  "a discard": { effect: SETTLE_DISCARD, danger: true },
  "a merge": { effect: SETTLE_MERGE },
} as const satisfies Record<string, Partial<CardAction>>;
type Button = keyof typeof BUTTONS;
/** The one button of a card that asks nothing, which sends the words in its field. */
const NOTES_OWN = "a note's own button";

/** What became of the card between the screen drawing it and the press arriving. */
const SINCE = {
  nothing: { stands: true },
  "a revision of the same question": { stands: true },
  "withdrawn before anyone saw it": { stands: false },
  "withdrawn after it was seen": { stands: false },
  "answered on another screen": { stands: false },
  "given this same answer already": { stands: false },
  "withdrawn, then asked anew under its id": { stands: false },
} as const;
type Since = keyof typeof SINCE;
const ANEW = "withdrawn, then asked anew under its id" satisfies Since;
const SAME = "given this same answer already" satisfies Since;

/** `frame` is the card's own page, which may make only an ordinary choice. */
const HANDS = ["chrome", "voice", "frame"] as const;

async function pressLate(
  button: Button | typeof NOTES_OWN,
  since: Since,
  hand: (typeof HANDS)[number],
) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Pick a venue",
    intent: intentOf("ask me where to meet"),
    shape: { rigor_ask: "quick" },
  });
  await tick();
  vi.spyOn(h.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  const { cards } = h.supervisor;
  const ask = (title: string) =>
    cards.emitCrewmateCard(
      taskId,
      {
        id: "pick",
        title,
        body: completionBody(`<p>${title}</p>`),
        actions:
          button === NOTES_OWN
            ? []
            : [
                { id: "take", label: "Take this one", ...BUTTONS[button] } as CardAction,
                { id: "other", label: "Another one" },
              ],
      },
      "model",
    );
  const cardId = ask("Pick a venue");
  cards.closeOut({ kind: "crewmate", taskId }, "report");
  const pressed = cards.shown(cardId) as Card;
  if (since === "a revision of the same question") {
    ask("Pick a venue for Friday");
    cards.closeOut({ kind: "crewmate", taskId }, "report");
  }
  if (since === "withdrawn after it was seen" || since === ANEW)
    cards.seen(cardId, pressed.offerId as string);
  if (since.startsWith("withdrawn")) cards.close(cardId, { kind: "crewmate", taskId });
  if (since === "answered on another screen") cards.resolve(pressed, "other", "other");
  const on = { id: "gesture-late-1", lifecycleId: pressed.lifecycleId, offerId: pressed.offerId };
  const press = (words = "") => {
    const value = hand === "frame" ? { words } : { answers: withAnythingElse([], words) };
    return button === NOTES_OWN
      ? h.supervisor.pressNote(cardId, on, value)
      : h.supervisor.cardActions.act(cardId, "take", hand, value, on);
  };
  if (since === SAME) {
    if (hand === "frame") press();
    else cards.resolve(pressed, "take", "take");
  }
  if (since === ANEW) {
    ask("Pick a paint");
    cards.closeOut({ kind: "crewmate", taskId }, "report");
  }
  await tick();
  const told = () => JSON.stringify([crewmate.promptCalls, crewmate.steer.mock.calls, h.ops]);
  const state = () =>
    JSON.stringify([cards.ended.stack(), h.tasks.timeline(taskId), h.tasks.get(taskId), told()]);
  const before = state();
  return { h, cardId, taskId, pressed, before, state, press };
}

it("saves a choice only for the opening it was pressed on, for every button and everything that can become of its card", async () => {
  let count = 0;
  for (const button of Object.keys(BUTTONS) as Button[])
    for (const since of Object.keys(SINCE) as Since[])
      for (const hand of HANDS) {
        if (hand === "frame" && button !== "an ordinary choice") continue;
        count += 1;
        const where = JSON.stringify({ button, since, hand });
        const { h, cardId, pressed, before, state, press } = await pressLate(button, since, hand);
        if (SINCE[since].stands) {
          press();
          await tick();
          expect(h.supervisor.cards.shown(cardId), where).toBeUndefined();
          expect(state(), where).not.toBe(before);
          continue;
        }
        const stands = h.supervisor.cards.shown(cardId);
        expect(stands !== undefined, where).toBe(since === ANEW);
        expect(stands?.lifecycleId, where).not.toBe(pressed.lifecycleId);
        if (since === SAME) expect(press(), where).toEqual({});
        else expect(() => press(), where).toThrow(CardChoiceUnavailableError);
        expect(() => press("Bring a coat"), where).toThrow(CardChoiceUnavailableError);
        await tick();
        expect(state(), where).toBe(before);
      }
  expect(count).toBe(4 * 7 * 2 + 7);
});

it("sends a note's words only from the opening they were written on, whichever version its button was pressed on", async () => {
  const revised = await pressLate(NOTES_OWN, "a revision of the same question", "chrome");
  revised.press("Bring a coat");
  await tick();
  expect(revised.h.supervisor.cards.thread(revised.cardId).messages.at(-1)?.text).toBe(
    "Bring a coat",
  );
  for (const [since, words] of [
    ["withdrawn before anyone saw it", m.cardPressedClosed()],
    [ANEW, m.cardPressedSinceNew()],
  ] as const) {
    const late = await pressLate(NOTES_OWN, since, "chrome");
    expect(() => late.press("Bring a coat"), since).toThrow(words);
    await tick();
    expect(late.state(), since).toBe(late.before);
  }
});
