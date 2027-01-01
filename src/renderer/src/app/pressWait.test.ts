import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CardAction, CardActionSource } from "@shared/cards";
import { cardActionSchema } from "@shared/cards";
import { describe, expect, it } from "vitest";
import {
  choiceWaits,
  stepWait,
  UNDO_MS,
  type WaitCard,
  type WaitEvent,
  type WaitingPress,
  type WaitOutput,
} from "./pressWait";

// Intent: outside issue #2904 and its approved plan: a press that closes a card waits 4 seconds
// with Undo before it is sent. The cases are the shared fixture every app with an Undo replays
// (primitives/predicted-changes.md, "The wait before a send").

type Step = { at: number; do: string; out: WaitOutput[] } & Record<string, unknown>;
const fixture = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PressWait.json",
    ),
    "utf8",
  ),
) as {
  waitMs: number;
  cases: { name: string; steps: Step[] }[];
  choices: {
    name: string;
    card: { actions: CardAction[]; theirs?: { careful: boolean } };
    action: string;
    source: CardActionSource;
    waits: boolean;
  }[];
};

function eventOf({ do: kind, press, card, waits, on, cards }: Step): WaitEvent {
  if (kind === "press")
    return { kind, press: press as string, card: card as WaitCard, waits: waits as boolean };
  if (kind === "rest") return { kind, on: on as boolean };
  if (kind === "cards") return { kind, cards: cards as WaitCard[] };
  return { kind } as WaitEvent;
}

describe("the wait before a press is sent", () => {
  it("lasts the 4 seconds every app shares", () => {
    expect(UNDO_MS).toBe(fixture.waitMs);
  });

  it.each(fixture.cases)("$name", ({ steps }) => {
    let waiting: WaitingPress | null = null;
    for (const step of steps) {
      const next = stepWait(waiting, eventOf(step), 1_000 + step.at);
      expect(next.out, `${step.do} at ${step.at}`).toEqual(step.out);
      waiting = next.waiting;
    }
  });
});

describe("which choices wait", () => {
  it.each(fixture.choices)("$name: $waits", ({ card, action, source, waits }) => {
    const actions = card.actions.map((one) => cardActionSchema.parse(one));
    const pressed = actions.find((one) => one.id === action);
    expect(choiceWaits({ ...card, actions }, pressed, source)).toBe(waits);
  });
});
