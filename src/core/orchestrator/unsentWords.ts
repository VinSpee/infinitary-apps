import { type WordFields, wordFields } from "@shared/cardQuestions";
import type { FrameAnswer } from "@shared/plugins/bridge";

/**
 * Where an open card holds words the captain typed and has not sent, by
 * question name alone: `CardDrafts.unsentWords` reads it, so the words
 * themselves never reach what an author is told or a log.
 */
export type UnsentWords = {
  /** Questions whose own text field holds them. */
  fields: readonly string[];
  /** Questions whose Something else row holds them. */
  rows: readonly string[];
  /** Whether a field with no name does. */
  unnamed: boolean;
};

/** The words an answer holds that the captain wrote: an option always carries a label, so a value with none was typed. */
export function typedValues(answer: FrameAnswer): string[] {
  if (answer.json || answer.skipped) return [];
  return answer.values.filter((value, i) => value !== "" && !answer.labels?.[i]);
}

/** Every word of the captain's own in an answer, its Something else words included. */
export function ownWords(answer: FrameAnswer): string[] {
  const written = answer.skipped ? undefined : answer.written;
  return [...typedValues(answer), ...(written === undefined ? [] : [written])];
}

/**
 * Whether a revision dropped a field with no name: one still beside settings
 * is the preview's own, kept. A preview its script builds shows no field in
 * the body, so its settings alone stand for it.
 */
function dropsUnnamed(was: WordFields, now: WordFields): boolean {
  if (was.unnamed.length === 0) return was.settings && !now.settings;
  return !(now.settings && now.unnamed.length > 0);
}

/**
 * What an author is told when its revision of an open card has no field for
 * words the captain typed and has not sent (docs/card-authoring.md, "Words a
 * revision has no field for"): which fields went, never what they held.
 * Empty when every such field kept its name, and for a field the version
 * before lacked too, whose words that card already shows as kept.
 */
export function droppedWordsNotice(
  before: string | undefined,
  after: string,
  unsent: UnsentWords | undefined,
): string {
  if (before === undefined || !unsent || before === after) return "";
  const was = wordFields(before);
  const now = wordFields(after);
  const gone = [
    ...unsent.fields.filter((name) => was.fields.has(name) && !now.fields.has(name)),
    ...unsent.rows.filter((name) => was.rows.has(name) && !now.rows.has(name)),
  ];
  const named = [...new Set(gone)].map((name) => JSON.stringify(name));
  // i18n-exempt: a receipt served only to the card's author
  const fields = [
    ...named,
    ...(unsent.unnamed && dropsUnnamed(was, now) ? ["a text field with no name"] : []),
  ];
  if (fields.length === 0) return "";
  // i18n-exempt: a receipt served only to the card's author
  return ` The captain had typed words they have not sent in ${fields.join(", ")}, and this version has no field for them. The card now shows them their words to copy, and you do not get them. While a question still stands, keep its field's name.`;
}
