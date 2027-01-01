import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CardAnswer, CardQuestion } from "@shared/cardAnswers";
import type { CardNote } from "@shared/cardNotes";
import type { Card } from "@shared/cards";
import { endedLineOf } from "@shared/endedCard";
import type { FrameAnswers } from "@shared/plugins/bridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asMessage } from "./refusedPress";
import { useShellStore } from "./store";
import {
  card,
  DECIDE,
  picture,
  pressesGoAtOnce,
  resetShell,
  settle,
  throughDoor,
} from "./storeTestKit";

/**
 * Outside issue #2901: a press made in a window that is behind is refused, and
 * the words, picks and attachments it carried go back where the person can see
 * them: the card's own field while its question still stands, else the message
 * box, and never the field of the question asked since (docs/card-authoring.md,
 * "The card's one field").
 */

const state = () => useShellStore.getState();
const REFUSAL = "This card closed before your answer arrived, so the answer was not used.";
const VENUE: Card = card({
  id: "venue",
  status: "ready",
  title: "Pick a venue",
  lifecycleId: "opening-1",
  offerId: "offer-1",
  actions: DECIDE,
});
const PAINT: Card = {
  ...VENUE,
  title: "Pick a paint",
  lifecycleId: "opening-2",
  offerId: "offer-2",
};
const ENDED: Card = { ...VENUE, ended: { by: "firstmate", at: 1, ...endedLineOf("firstmate") } };
const NOTE: CardNote = {
  start: 0,
  key: "p:0",
  kind: "paragraph",
  excerpt: "The harbour closes at ten",
  comment: "Is that every night?",
  line: 1,
};
const PASTE = { id: "paste-1", text: "Guest list", name: "guests.txt" };
const FILE = { id: "file-1", name: "map.pdf", bytes: 3, data: "bWFw" };
const PICTURE = picture("cGljdHVyZQ==");

const question = (name: string, prompt: string | null): CardQuestion => ({
  name,
  kind: "single",
  control: "radio",
  prompt,
  promptBasis: prompt === null ? null : "legend",
  options: [],
  defaultBasis: "authored",
  required: false,
  gaps: [],
  complete: true,
});
/** What the card's body answers: a pick of the person's own, one written in, and one left as proposed. */
const READING: FrameAnswers = {
  answered: 3,
  of: 3,
  changed: 2,
  picked: 3,
  answers: [
    { name: "where", values: ["harbour"], labels: ["The harbour"], changed: true },
    { name: "when", values: ["fri"], labels: ["Friday"], changed: true, written: "After six" },
    { name: "music", values: ["none"], labels: ["None"], changed: false },
  ],
  questions: [question("where", "Where shall we meet?"), question("when", null)],
};

/** The home's lists main sent that have not reached this window yet; its fence waits for them. */
let onTheWay: Card[][];

/** A window whose card holds words, a note, a paste, a file and a picture, with its presses unanswered. */
function shown(first: Card = VENUE) {
  const answers: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
  const held = () =>
    new Promise<never>((resolve, reject) => answers.push({ resolve: resolve as never, reject }));
  const fence = async () => {
    for (const list of onTheWay.splice(0)) state().applyCards(list);
  };
  vi.stubGlobal("window", {
    infinitary: throughDoor({ cards: { act: held, noteDone: held }, app: { fence } }),
  });
  state().applyCards([first]);
  useShellStore.setState({
    replyDrafts: { [first.id]: "Ask for the terrace" },
    replyNotes: { [first.id]: [NOTE] },
    replyPastes: { [first.id]: [PASTE] },
    replyFiles: { [first.id]: [FILE] },
    replyImages: { [first.id]: [PICTURE] },
    inputText: "Call the baker",
    inputCaret: 4,
  });
  return answers;
}
const press = () =>
  state().actOnCard("venue", "go", "chrome", undefined, async () => READING, VENUE);
const fieldOf = (cardId: string) => {
  const s = state();
  return {
    words: s.replyDrafts[cardId],
    notes: s.replyNotes[cardId],
    pastes: s.replyPastes[cardId],
    files: s.replyFiles[cardId],
    pictures: s.replyImages[cardId],
  };
};
const messageBox = () => {
  const s = state();
  return {
    words: s.inputText,
    pastes: s.pastes,
    files: s.attachedFiles,
    pictures: s.attachments,
  };
};
const UNTOUCHED = { words: "Call the baker", pastes: [], files: [], pictures: [] };

type Carried = {
  name: string;
  press: { answers: CardAnswer[]; questions: CardQuestion[]; notes: CardNote[]; words: string };
  reads: string;
};
/** What each press reads as in a message, which both phones' packages replay too. */
const CARRIED = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/RefusedPress.json",
    ),
    "utf8",
  ),
) as Carried[];

beforeEach(() => {
  resetShell();
  pressesGoAtOnce();
  onTheWay = [];
});
afterEach(() => {
  state().forgetCards();
  vi.unstubAllGlobals();
  resetShell();
});

it.each(CARRIED)("reads as the phones write it: $name", ({ press: { notes, ...press }, reads }) => {
  const held = { notes, pastes: [], files: [], images: [] };
  expect(asMessage({ ...press, held })).toBe(reads);
});

describe("a choice refused in a window that was behind", () => {
  it("puts what it carried in the message box when its card is gone, saying why", async () => {
    const answers = shown();
    const pressed = press();
    await settle();
    // The home's list comes first, then its answer (src/core/dispatcher/cardPressHandlers.ts).
    state().applyCards([]);
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(messageBox()).toEqual({
      words: [
        "Where shall we meet?\n- The harbour",
        "when\n- Friday\n- After six",
        '"The harbour closes at ten"\n- Is that every night?',
        "Ask for the terrace",
        "Call the baker",
      ].join("\n\n"),
      pastes: [PASTE],
      files: [FILE],
      pictures: [PICTURE],
    });
    // Still in front of the same words of the draft.
    expect(state().inputText.slice(state().inputCaret ?? 0)).toBe(" the baker");
    expect(state().pressNotice).toEqual({ card: null, words: REFUSAL });
    expect(fieldOf("venue").words).toBeUndefined();
    expect(state().focusRequest).toBe(0);
  });

  it("leaves the question asked since under the same id alone", async () => {
    const answers = shown();
    const pressed = press();
    await settle();
    state().applyCards([PAINT]);
    state().setReplyDraft("venue", "Matt, not gloss");
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(fieldOf("venue")).toEqual({ words: "Matt, not gloss" });
    expect(state().cardActionErrors.venue).toBeUndefined();
    expect(state().pressNotice).toEqual({ card: null, words: REFUSAL });
    expect(messageBox().words).toContain("Ask for the terrace\n\nCall the baker");
    expect(messageBox().pictures).toEqual([PICTURE]);
  });

  it("waits for the lists sent before the refusal when the refusal reaches the window first", async () => {
    const answers = shown();
    const pressed = press();
    await settle();
    // The first question ended, and the next one was asked under its id.
    onTheWay = [[ENDED], [PAINT]];
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(state().cards).toEqual([PAINT]);
    expect(fieldOf("venue")).toEqual({});
    expect(state().cardActionErrors.venue).toBeUndefined();
    expect(state().pressNotice).toEqual({ card: null, words: REFUSAL });
    expect(messageBox().words).toContain("Ask for the terrace\n\nCall the baker");
    expect(messageBox().pictures).toEqual([PICTURE]);
  });

  it.each<{ now: string; card: Card }>([
    { now: "still stands", card: VENUE },
    {
      now: "was revised",
      card: { ...VENUE, title: "Pick a venue for Friday", offerId: "offer-3" },
    },
    { now: "ended", card: ENDED },
    { now: "was put aside", card: { ...VENUE, minimized: true } },
  ])("keeps it in the card's own field when the question $now", async ({ card: now }) => {
    const answers = shown();
    const pressed = press();
    await settle();
    state().applyCards([now]);
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(fieldOf("venue")).toEqual({
      words: "Ask for the terrace",
      notes: [NOTE],
      pastes: [PASTE],
      files: [FILE],
      pictures: [PICTURE],
    });
    expect(state().cardActionErrors.venue).toBe(REFUSAL);
    expect(state().pressNotice).toBeNull();
    expect(messageBox()).toEqual(UNTOUCHED);
  });

  it("says why a press that carried nothing was not made, and leaves the message box alone", async () => {
    const answers = shown();
    useShellStore.setState({
      replyDrafts: {},
      replyNotes: {},
      replyPastes: {},
      replyFiles: {},
      replyImages: {},
    });
    const pressed = state().actOnCard("venue", "go", "chrome", undefined, async () => undefined);
    await settle();
    state().applyCards([]);
    answers[0]?.resolve({ refusal: REFUSAL });
    await pressed;
    expect(state().pressNotice).toEqual({ card: null, words: REFUSAL });
    expect(messageBox()).toEqual(UNTOUCHED);
  });
});

it.each([
  { order: "after the list without it", gone: () => state().applyCards([]) },
  { order: "ahead of that list", gone: () => onTheWay.push([]) },
])(
  "puts what a gone note's own button carried in the message box, refused $order",
  async ({ gone }) => {
    const answers = shown({ ...VENUE, actions: [] });
    const pressed = state().pressNote("venue", VENUE);
    await settle();
    gone();
    answers[0]?.reject(new Error(REFUSAL));
    await pressed;
    expect(messageBox()).toEqual({
      words:
        '"The harbour closes at ten"\n- Is that every night?\n\nAsk for the terrace\n\nCall the baker',
      pastes: [PASTE],
      files: [FILE],
      pictures: [PICTURE],
    });
    expect(state().pressNotice).toEqual({ card: null, words: REFUSAL });
  },
);
