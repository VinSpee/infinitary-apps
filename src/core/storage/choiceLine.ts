/**
 * How the record tells a line that quotes a card the captain chose on, and
 * that card: the "Filed from your choice" line, whose writers are both in
 * `TaskCapture` (`saveOrigin`, `carryStartAgain`), and every line that quotes
 * the captain's words, which are the button's label where they pressed one
 * (`wordsCardFact`). Read by the agents' by-key read (`servedChoiceLines`) and
 * their SQL views (`agentViewSql`), which must hold back at least every line
 * the by-key read marks.
 */

/** The message the line is saved as (`originNoteSaid`). */
export const CHOICE_LINE = "recordNoteTaskFiledFromChoice";

/**
 * The card's id on the copy of the line Start again writes on its fresh task,
 * which saves no origin of its own.
 */
export const ORIGIN_CARD_KEY = "originCard";

/**
 * How the line opens on a copy saved before lines kept their message, which
 * holds neither the message nor an origin. Those lines never change, so this
 * stays as they were written whatever the catalog says since.
 */
// i18n-exempt: matched against saved English lines, never shown
export const UNSAID_CHOICE_OPENING = 'Filed from your choice "';

/**
 * The card whose own words a line quotes as the captain's: the id of the
 * card whose button they pressed, empty where nothing says which it was, and
 * null where they typed the words. A line saved before lines kept it has none.
 */
export const WORDS_CARD_KEY = "wordsCard";

/**
 * The same for the words a close keeps beside its line (`captainWords`),
 * which the line itself quotes only where nothing else says what finished.
 */
export const CLOSING_CARD_KEY = "captainWordsCard";

/** What a line that quotes the captain's words keeps of whose they are, beside the words. */
export function wordsCardFact(card: string | undefined): { [WORDS_CARD_KEY]: string | null } {
  return { [WORDS_CARD_KEY]: card ?? null };
}

/** The message of a yes the captain gave on a button of the task's own card (`TaskDeliveries.recordAllowance`). */
export const YES_LINE = "recordNoteTaskYesGiven";

/** The message that quotes the yeses a live check rests on (`TaskDeliveries.recordLiveValidation`). */
export const CONSENT_LINE = "recordNoteTaskValidationConsent";

/** Where a yes taken back keeps the card it was given on, on lines from before `WORDS_CARD_KEY` too. */
const TAKEN_BACK_CARD = "$.allowanceWithdrawn.card";

/**
 * How an override's line opens, and what stands between a button's label and
 * its card's title in a click's words (`overrideWords`, `choiceWords`), which
 * tell a line quoting a click where it was saved before lines kept their
 * card. Those lines never change, so these stay as they were written.
 */
// i18n-exempt: matched against saved English lines, never shown
export const UNNAMED_OVERRIDE_OPENING = "Your words pass ";
// i18n-exempt: matched against saved English lines, never shown
export const UNNAMED_CLICK = ', on the card "';

const field = (event: string, path: string) =>
  // i18n-exempt: SQL, never shown to a person
  `CASE WHEN json_valid(${event}.data_json) THEN json_extract(${event}.data_json, '${path}') END`;

/** Whether a `task_events` row is that line. */
export function isChoiceLine(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `(${event}.kind = 'note' AND (substr(${event}.text, 1, ${UNSAID_CHOICE_OPENING.length}) = '${UNSAID_CHOICE_OPENING}'
      OR ${field(event, "$.origin.kind")} = 'chose' OR ${field(event, "$.said.m")} = '${CHOICE_LINE}'))`;
}

/** Whether a `task_events` row quotes a card's own words as the captain's (`WORDS_CARD_KEY`). */
export function quotesCardWords(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `(COALESCE(${field(event, `$.${WORDS_CARD_KEY}`)}, ${field(event, TAKEN_BACK_CARD)}) IS NOT NULL)`;
}

/** The id of the card either line quotes, null where the row names none. */
export function choiceLineCard(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `COALESCE(${field(event, "$.origin.cardId")}, ${field(event, `$.${ORIGIN_CARD_KEY}`)}, ${field(event, `$.${WORDS_CARD_KEY}`)}, ${field(event, TAKEN_BACK_CARD)})`;
}

/** Whether a `task_events` row is an override's or a check's line that quotes a click and was saved before lines kept its card. */
export function quotesUnnamedClick(event: string): string {
  // i18n-exempt: SQL, never shown to a person
  return `(${event}.kind = 'note'
      AND (${field(event, "$.said.m")} = '${CONSENT_LINE}'
        OR (${event}.actor = 'firstmate' AND substr(${event}.text, 1, ${UNNAMED_OVERRIDE_OPENING.length}) = '${UNNAMED_OVERRIDE_OPENING}'))
      AND instr(${event}.text, '${UNNAMED_CLICK}') > 0
      AND CASE WHEN json_valid(${event}.data_json) THEN json_type(${event}.data_json, '$.${WORDS_CARD_KEY}') END IS NULL)`;
}
