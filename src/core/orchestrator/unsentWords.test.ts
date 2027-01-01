import {
  CARD_ANSWERS_MAX_BYTES,
  type CardAnswer,
  SENT_WORDS_ANSWER,
  TYPED_QUESTION_ANSWER,
  TYPED_WORDS_ANSWER,
} from "@shared/cardAnswers";
import { describe, expect, it } from "vitest";
import {
  setup as crewSetup,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  tick,
} from "../../../tests/helpers/crewHarness";
import { cardMutationText } from "./cardMutationText";

fakeCrewTimersEachTest();

// Intent: outside request #3711. An author whose revision drops or renames a field that holds words
// the person typed and has not sent is told which field, and is never shown the words.

const NOTES = "Lead with the pier repairs";
const TONE = "Warm, like last year";
const LOOSE = "Thank Rosa too";

const tone = (name: string) =>
  `<fieldset><legend>Tone</legend><label><input type="radio" name="${name}" value="plain"> Plain</label><label><input type="radio" name="${name}" value="other" data-inf-write-in> Something else</label></fieldset>`;
const notes = (name: string) => `<label>Notes <textarea name="${name}"></textarea></label>`;

/** A preview, whose own field stays unnamed beside the setting that carries it (docs/card-authoring.md). */
const PREVIEW = '<label>Title <input></label><input type="hidden" name="look" value="{}">';
/** One its script draws, so the body itself holds no field. */
const DRAWN = '<div></div><script>inf.stage("look", {});</script>';

/** A shown crewmate's card, and the readings its frame sends as the person types. */
async function shownCard(body: string) {
  const h = crewSetup(fakeCrewmate());
  await h.supervisor.intake.commission({
    title: "Write the harbor newsletter",
    intent: intentOf("write the harbor newsletter"),
  });
  await tick();
  const emit = (next: string, reply?: string) =>
    h.specs[0]?.onCard?.({
      id: "newsletter",
      title: "The newsletter",
      body: next,
      actions: [],
      ...(reply ? { reply, answersMessage: 1 } : {}),
    });
  await emit(body);
  const shown = h.supervisor.cards.snapshot()[0];
  if (!shown) throw new Error("no card");
  const type = (answers: CardAnswer[]) => {
    const since = h.cardDrafts.of(shown.id).revision;
    const lifecycle = shown.lifecycleId ? { lifecycle: shown.lifecycleId } : {};
    const changed = h.cardDrafts.change(shown.id, { since, ...lifecycle, answers });
    if (!("draft" in changed)) throw new Error(`refused: ${changed.refused}`);
  };
  const draft = () => h.cardDrafts.of(shown.id).answers;
  return { h, id: shown.id, emit, type, draft };
}

/** What the frame reads for a text field, as `carryWords` marks it (src/shared/plugins/frameKeptScript.ts). */
const typedIn = (name: string, words: string): CardAnswer[] => [
  { name, values: [words], changed: true },
  { name: TYPED_QUESTION_ANSWER + name, values: [], changed: true },
];
const wroteIn = (name: string, words: string): CardAnswer => ({
  name,
  values: [],
  changed: true,
  written: words,
});
const held = (key: string, words: string): CardAnswer => ({
  name: TYPED_WORDS_ANSWER + key,
  values: [],
  labels: [words],
  changed: true,
});

describe("words a revision has no field for", () => {
  it("names each dropped field to its crewmate once, and never the words", async () => {
    const card = await shownCard(notes("notes") + tone("tone") + PREVIEW);
    card.type([...typedIn("notes", NOTES), wroteIn("tone", TONE), held("#0", LOOSE)]);
    const told = String(await card.emit(notes("lead") + tone("voice")));
    expect(told).toContain('in "notes", "tone", a text field with no name, and this version');
    for (const words of [NOTES, TONE, LOOSE]) expect(told).not.toContain(words);
    expect(String(await card.emit(notes("opening")))).not.toContain("typed words");
  });

  it("tells a Something else row's words that no answer holds yet", async () => {
    const card = await shownCard(tone("tone"));
    card.type([held("?tone", TONE)]);
    expect(String(await card.emit("<p>Settled.</p>"))).toContain('in "tone", and this version');
  });

  it.each([
    ["a preview", PREVIEW],
    ["a preview its script draws", DRAWN],
  ])("tells of the words in %s only once a version drops it", async (_, preview) => {
    const card = await shownCard(notes("notes") + preview);
    card.type([held("#0", LOOSE)]);
    expect(String(await card.emit(notes("lead") + preview))).not.toContain("typed words");
    const told = String(await card.emit(notes("lead")));
    expect(told).toContain("in a text field with no name, and this version");
    expect(told).not.toContain(LOOSE);
  });

  it.each([
    ["each field kept its name", [...typedIn("notes", NOTES), wroteIn("tone", TONE)], null],
    [
      "an option was picked, not typed",
      [{ name: "tone", values: ["plain"], labels: ["Plain"], changed: true }],
      "",
    ],
    ["the page set the value itself", [{ name: "zoom", values: ["3"], changed: true }], ""],
  ] as [string, CardAnswer[], string | null][])("says nothing when %s", async (_, typed, next) => {
    const body = `${notes("notes")}${tone("tone")}<input type="hidden" name="zoom" value="1">`;
    const card = await shownCard(body);
    card.type(typed);
    expect(String(await card.emit(`<p>Reworded.</p>${next ?? body}`))).not.toContain("typed words");
  });

  it("tells whoever revises someone else's card, on the same terms", async () => {
    const card = await shownCard(notes("notes"));
    card.type(typedIn("notes", NOTES));
    const { cards } = card.h.supervisor;
    const written = cards.contribute(
      { actor: "firstmate" },
      { id: card.id, title: "The newsletter", body: notes("lead"), actions: [] },
      { expectedRevision: cards.cardRead(card.id)?.revision },
    );
    const told = cardMutationText(written);
    expect(told).toContain('in "notes", and this version');
    expect(told).not.toContain(NOTES);
  });

  it("marks the words a reply took, so they are neither kept nor told of as unsent", async () => {
    const card = await shownCard(notes("notes") + tone("tone"));
    const setting = JSON.stringify({ title: LOOSE });
    const look: CardAnswer = { name: "look", values: [setting], changed: true, json: true };
    card.type([...typedIn("notes", NOTES), wroteIn("tone", TONE), look]);
    const reply = (answers: CardAnswer[]) =>
      card.h.supervisor.cardActions.replyFromView(
        card.id,
        { text: "Start with these", answers },
        undefined,
        null,
      );
    reply([{ name: "notes", values: [NOTES], changed: true }, wroteIn("tone", TONE), look]);
    const sent = () => card.draft().filter((answer) => answer.name.startsWith(SENT_WORDS_ANSWER));
    expect(sent()).toEqual([
      { name: `${SENT_WORDS_ANSWER}look`, values: [], labels: [setting], changed: true },
      { name: `${SENT_WORDS_ANSWER}notes`, values: [], labels: [NOTES], changed: true },
      { name: `${SENT_WORDS_ANSWER}tone`, values: [], labels: [TONE], changed: true },
    ]);
    // Words typed since are unsent again.
    card.type(typedIn("notes", `${NOTES}, then the regatta`));
    expect(String(await card.emit("<p>Settled.</p>", "Both are in."))).toContain(
      'in "notes", and this version',
    );
  });

  it("empties the field a reply took even when the draft has no room for the mark", async () => {
    const card = await shownCard(notes("notes"));
    const long = "Tide. ".repeat(2_600).trim();
    const three = ["a", "b", "c"].flatMap((name) => typedIn(name, long));
    expect(JSON.stringify(three).length * 2).toBeGreaterThan(CARD_ANSWERS_MAX_BYTES);
    card.type(three);
    const { revision, lifecycle } = card.h.cardDrafts.of(card.id);
    card.h.cardDrafts.change(card.id, {
      since: revision,
      ...(lifecycle ? { lifecycle } : {}),
      words: "Start with these",
    });
    card.h.supervisor.cardActions.replyFromView(
      card.id,
      {
        text: "Start with these",
        answers: three.filter((answer) => answer.values.length > 0),
      },
      undefined,
      null,
    );
    expect(card.h.cardDrafts.of(card.id).words).toBe("");
  });
});
