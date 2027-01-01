import type { TaskQueryRow } from "../tasks/taskQuery";
import { resultHeading } from "./listPages";
import { fieldLines, shortOverview } from "./shortOverview";
import { closingWords } from "./taskClosingWords";
import { fitsPage, taskFieldBody } from "./taskFieldPages";
import { type OmittedField, OVERVIEW_NOTE, SHORT_NAMED, SHORT_NOTE } from "./taskQueryReads";

/**
 * INF-8684 fix 3: a by-key read keeps each field up to this many characters
 * and names a longer one. The first mate's whole-record reads were a third
 * of what filled its context between folds, and the long parts - brief,
 * reports, outcome, card - were rarely used, so each is one field read away.
 */
export const TASK_OVERVIEW_FIELD_CHARACTERS = 1_000;
/**
 * Kept at any length while the read fits: the captain's closing choice and
 * answers (INF-439: a hidden answer was missed), where each consent card
 * stands (#2906: an unanswered one read as a yes) and a plan's declared
 * parts, which a builder's goal is written from.
 */
const OVERVIEW_KEEPS = new Set(["resolution", "consents", "plan_parts"]);

/** What a named field holds, said beside its length when its name alone does not. */
type FieldRoles = Readonly<Record<string, string>>;
/** `full` is what a crewmate's command parses again; `short` says each fact once (`shortOverview`). */
export type OverviewForm = "full" | "short";

/**
 * The row with its longest fields named instead of shown: every field over
 * `longest` characters, then the longest that remain until the read fits.
 */
function renderOversizedRow(
  head: string,
  row: TaskQueryRow,
  note: string,
  longest: number,
  keeps: ReadonlySet<string>,
  roles: FieldRoles,
  form: OverviewForm,
): string {
  const closing = closingWords(row.resolution);
  const omitted: OmittedField[] = [];
  const worded: Record<string, unknown> = {
    ...row,
    ...(closing ? { resolution: closing.resolution } : {}),
  };
  const offerInCard = roles.card !== undefined;
  const short = form === "short" ? shortOverview(worded, offerInCard) : undefined;
  const kept = short?.row ?? worded;
  const render = (): string => {
    // i18n-exempt: served to the first mate and crew in English
    const lines = omitted.map(
      (item) =>
        `${item.field} as ${item.as}, ${item.length} characters${roles[item.field] ? `, ${roles[item.field]}` : ""}`,
    );
    if (closing && Object.hasOwn(kept, "resolution")) {
      const { as, text } = taskFieldBody(row.resolution);
      // i18n-exempt: served to the first mate and crew in English
      lines.push(`resolution as ${as}, ${text.length} characters, ${closing.role}`);
    }
    if (!short)
      return `${head}${note}\n${lines.join("\n")}${lines.length ? "\n" : ""}${JSON.stringify([kept], null, 2)}`;
    const said = new Set([
      ...omitted.map((item) => item.field),
      ...(closing && Object.hasOwn(kept, "resolution") ? ["resolution"] : []),
    ]);
    const named = short.named.filter((field) => !said.has(field));
    const notes = [
      ...(lines.length ? [note, ...lines] : []),
      named.length ? `${SHORT_NAMED}${named.join(", ")}` : SHORT_NOTE,
    ];
    return `${head}${notes.join("\n")}\n[${fieldLines(kept)}]`;
  };
  const sizes = Object.keys(kept)
    .map((field) => ({
      field,
      length: taskFieldBody(kept[field]).text.length,
    }))
    .sort((a, b) => b.length - a.length || a.field.localeCompare(b.field));
  const omit = (field: string) => {
    const body = taskFieldBody(row[field as keyof TaskQueryRow]);
    omitted.push({ field, as: body.as, length: body.text.length });
    delete kept[field];
  };
  for (const { field, length } of sizes) {
    // Beside its words, a closing offer's markup is a second copy at any length,
    // but its line is what says those words are the offer.
    const saidAsWords = short && offerInCard && field === "card" && kept.card_words;
    if ((length > longest && !keeps.has(field)) || saidAsWords) omit(field);
  }
  for (const { field } of sizes) {
    if (fitsPage(render())) break;
    if (Object.hasOwn(kept, field)) omit(field);
  }
  omitted.sort((a, b) => a.field.localeCompare(b.field));
  return render();
}

/** A by-key read: the row's short fields, and each longer one named with its length. */
export function renderTaskOverview(
  result: { rows: TaskQueryRow[]; total: number },
  form: OverviewForm = "full",
): string {
  const row = result.rows[0];
  // i18n-exempt: served to the first mate and crew in English
  if (!row) return "No tasks match.";
  const head = resultHeading(1, result.total);
  const offerInCard = closingOfferInCard(row);
  const keeps = offerInCard ? new Set([...OVERVIEW_KEEPS, "card_words"]) : OVERVIEW_KEEPS;
  const long = Object.entries(row).some(
    ([field, value]) =>
      !keeps.has(field) &&
      value !== undefined &&
      taskFieldBody(value).text.length > TASK_OVERVIEW_FIELD_CHARACTERS,
  );
  const whole = head + JSON.stringify([row], null, 2);
  if (form === "full" && !long && !closingWords(row.resolution) && fitsPage(whole)) return whole;
  return renderOversizedRow(
    head,
    row,
    OVERVIEW_NOTE,
    TASK_OVERVIEW_FIELD_CHARACTERS,
    keeps,
    offerInCard ? OFFER_IN_CARD : {},
    form,
  );
}

/**
 * A closing offer whose body is the newest card carries no body of its own
 * (`taskResolutionBody`). The offer is what the captain chose from, so its
 * words stay in the overview like the rest of the closing resolution while
 * the read fits. In INF-8711's live evaluation a first mate given only the
 * offer's actions, with its body named one read away even as the closing
 * offer, started the continuation without reading it in three of three runs.
 */
function closingOfferInCard(row: TaskQueryRow): boolean {
  const offer = row.resolution?.offer;
  return offer !== undefined && !Object.hasOwn(offer, "body") && row.card !== undefined;
}

// i18n-exempt: served to the first mate and crew in English
const OFFER_IN_CARD: FieldRoles = {
  card: "the closing offer's body as markup",
  card_words: "the closing offer's body as words",
};
