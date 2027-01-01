/**
 * The one pass over directions an earlier build kept as the person's yes
 * (INF-22659's approved plan: "Directions marked heard before this keep their
 * yes only when their exact words were clicked; the rest go on one card, once,
 * none ticked"; docs/knowledge.md, "Directions from before a click confirmed
 * them"). Each case is a closed card shaped as those builds kept it, over the
 * real knowledge collection and inbox.
 */

import type { CardAnswer } from "@shared/cardAnswers";
import type { CardAction } from "@shared/cards";
import { type KnowledgeDirectionHeard, standsAsYes } from "@shared/knowledge";
import { expect, it } from "vitest";
import { KnowledgeService } from "../knowledge/knowledgeService";
import type { AgentPastCard } from "../storage/cardStore";
import { openInMemoryDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import { KnowledgeStore } from "../storage/knowledgeStore";
import { UPGRADE_CARD_ID } from "./directionCardWords";
import { confirmEarlierDirections } from "./directionsUpgrade";

const WORDS = "Harbor patch releases go out once their checks pass.";
const CLICKED_AT = 1_791_000_000_000;

type Closed = {
  body: string;
  actions: CardAction[];
  pressed: string;
  answers?: CardAnswer[];
  by?: "captain" | "firstmate";
  voice?: true;
  dismissed?: true;
};
const KEEP: CardAction = { id: "keep", label: "Keep it", default: true };
const NOT_NOW: CardAction = { id: "not-now", label: "Not now", declines: true };
const ONCE: CardAction = { id: "just-this-time", label: "Just this time", declines: true };
const quoted = `<p>Keep this rule?</p><blockquote>${WORDS}</blockquote>`;
const box = (id: string, text: string) =>
  `<label><input type="checkbox" name="directions" value="d:${id}"> ${text}</label>`;
const ticks = (...ids: string[]): CardAnswer[] => [
  { name: "directions", values: ids.map((id) => `d:${id}`), changed: true },
];

/** Each direction's earlier card, and whether that click was a yes to its exact words. */
const CLOSED: Record<string, Closed & { stays: boolean }> = {
  "its-words": { body: quoted, actions: [KEEP, NOT_NOW], pressed: "keep", stays: true },
  "words-in-markup": {
    body: `<p>Rule: Harbor <b>patch</b> releases go out once their checks pass.</p>`,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: true,
  },
  // Where the words stood beside others takes back no click on them.
  "in-a-table": {
    body: `<table><tr><th>Rule</th><td nowrap>${WORDS}</td></tr></table>`,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: true,
  },
  "in-a-grid": {
    body: `<div class="inf-grid">${quoted}</div>`,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: true,
  },
  // As the app draws a correction offer, whose quote keeps its line breaks.
  "offer-at-another-reach": {
    body: `<p>Keep this rule?</p><blockquote style="white-space:pre-wrap">${WORDS}</blockquote>`,
    actions: [ONCE, { id: "keep-other", label: "Keep everywhere" }, KEEP],
    pressed: "keep-other",
    stays: true,
  },
  ticked: {
    body: `<fieldset>${box("ticked", WORDS)}${box("else", "Another rule.")}</fieldset>`,
    actions: [KEEP],
    pressed: "keep",
    answers: ticks("ticked"),
    stays: true,
  },
  unticked: {
    body: `<fieldset>${box("unticked", WORDS)}${box("else", "Another rule.")}</fieldset>`,
    actions: [KEEP],
    pressed: "keep",
    answers: ticks("else"),
    stays: false,
  },
  "ticked-with-a-note": {
    body: `<fieldset>${box("ticked-with-a-note", WORDS)}${box("else", "Another rule.")}</fieldset>`,
    actions: [KEEP],
    pressed: "keep",
    answers: [
      ...ticks("ticked-with-a-note"),
      { name: "anything_else", values: [], written: "Thanks for asking.", changed: true },
    ],
    stays: true,
  },
  // Its words stand on the card, but not on the line the person ticked.
  "ticked-beside-other-words": {
    body: `<p>${WORDS}</p><fieldset>${box("ticked-beside-other-words", "Another rule.")}</fieldset>`,
    actions: [KEEP],
    pressed: "keep",
    answers: ticks("ticked-beside-other-words"),
    stays: false,
  },
  "made-invisible": {
    body: `<p>Keep the rule?</p><blockquote style="opacity:0">${WORDS}</blockquote>`,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: false,
  },
  "other-words": {
    body: "<blockquote>Harbor releases go out on Fridays.</blockquote>",
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: false,
  },
  "folded-away": {
    body: `<p>Keep the rule?</p><details><summary>The rule</summary>${WORDS}</details>`,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    stays: false,
  },
  declined: { body: quoted, actions: [KEEP, NOT_NOW], pressed: "not-now", stays: false },
  "two-yeses": {
    body: quoted,
    actions: [KEEP, { id: "ship", label: "Ship it today" }],
    pressed: "ship",
    stays: false,
  },
  "written-beside": {
    body: quoted,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    answers: [{ name: "anything_else", values: [], written: "Only on weekdays.", changed: true }],
    stays: false,
  },
  "by-voice": {
    body: quoted,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    voice: true,
    stays: false,
  },
  "by-the-first-mate": {
    body: quoted,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    by: "firstmate",
    stays: false,
  },
  "put-away": {
    body: quoted,
    actions: [KEEP, NOT_NOW],
    pressed: "keep",
    dismissed: true,
    stays: false,
  },
};

function home() {
  const store = KnowledgeStore.inMemory();
  const open = () =>
    new KnowledgeService({ store, projects: { get: () => undefined, list: () => [] } });
  const knowledge = open();
  const inbox = new InboxStore(openInMemoryDatabase());
  const add = (id: string, heard?: KnowledgeDirectionHeard, text = WORDS) =>
    knowledge.directions.change({ op: "add", id, text, reason: "Kept.", ...(heard && { heard }) });
  const cards = {
    pastForAgent: (cardId: string) => {
      const closed = CLOSED[cardId.replace(/^card-/, "")];
      if (!closed) return undefined;
      const { body, actions, pressed, answers = [], by = "captain", dismissed } = closed;
      const ending = dismissed
        ? { how: "dismissed", by, at: CLICKED_AT }
        : { how: "chose", actionId: pressed, by, at: CLICKED_AT };
      return {
        id: cardId,
        title: "Keep this rule?",
        body,
        actions,
        answers,
        ending,
      } as unknown as AgentPastCard;
    },
    resolvedByVoice: (cardId: string) => Boolean(CLOSED[cardId.replace(/^card-/, "")]?.voice),
  };
  const run = () => confirmEarlierDirections({ directions: knowledge.directions, inbox, cards });
  const rows = () =>
    knowledge.directions.standing({ kind: "firstmate", origin: "agent", canCreate: false });
  return { knowledge, open, add, run, rows };
}

it("keeps a yes only where the person clicked the exact words, and asks about the rest", () => {
  const { add, run, rows } = home();
  for (const id of Object.keys(CLOSED))
    add(id, { from: "card", card: `card-${id}`, title: "Keep this rule?" });
  add("typed", { from: "turn" });
  add("in-the-window", { from: "window" });
  add("its-card-is-gone", { from: "card", card: "card-gone" });
  add("own-judgment");
  run();
  const standing = Object.fromEntries(
    rows().map((row) => [row.id, row.confirmed ? "yes" : (row.waiting?.card ?? "guidance")]),
  );
  expect(standing).toEqual({
    ...Object.fromEntries(
      Object.entries(CLOSED).map(([id, { stays }]) => [id, stays ? "yes" : UPGRADE_CARD_ID]),
    ),
    typed: UPGRADE_CARD_ID,
    "in-the-window": "yes",
    "its-card-is-gone": UPGRADE_CARD_ID,
    "own-judgment": "guidance",
  });
  expect(rows().find((row) => row.id === "its-words")?.confirmed).toEqual({
    from: "card",
    card: "card-its-words",
    title: "Keep this rule?",
    at: CLICKED_AT,
  });
});

it("asks once ever: a rule left as guidance, or saved later, joins no second pass", () => {
  const { knowledge, add, run, rows } = home();
  add("typed", { from: "turn" });
  run();
  expect(rows()[0]?.waiting?.card).toBe(UPGRADE_CARD_ID);
  knowledge.directions.decline(UPGRADE_CARD_ID, ["typed"]);
  add("typed-later", { from: "turn" }, "Name harbor releases by month.");
  run();
  expect(rows().map((row) => row.waiting)).toEqual([undefined, undefined]);
  expect(rows().map((row) => row.confirmed)).toEqual([undefined, undefined]);
});

// "The first mate may pause a confirmed yes at once; only a click resumes it": the
// click the pass read the yes from is the one that yes already used.
it.each(["the same direction", "another direction"])(
  "a yes kept from an earlier card stays paused when that card is cited again for %s, across a restart",
  (where) => {
    const { knowledge, open, add, run } = home();
    add("its-words", { from: "card", card: "card-its-words" });
    run();
    knowledge.directions.change({ op: "pause", id: "its-words", reason: "Stop it for now." });
    const { directions } = open();
    const again = { text: WORDS, reason: "They kept it before." };
    const { direction, waits } = directions.change(
      where === "the same direction"
        ? { op: "revise", id: "its-words", ...again }
        : { op: "add", id: "again", ...again },
      { confirm: { from: "card", card: "card-its-words" }, clickedAt: CLICKED_AT },
    );
    expect(standsAsYes(direction)).toBe(false);
    expect({ confirmed: direction.confirmed !== undefined, waits }).toEqual(
      where === "the same direction"
        ? { confirmed: true, waits: undefined }
        : { confirmed: false, waits: undefined },
    );
  },
);
