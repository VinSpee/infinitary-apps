import { mergeEffectOf, settleEffectOf } from "@shared/cardActionEffects";
import { ANYTHING_ELSE_ANSWER, type CardAnswer } from "@shared/cardAnswers";
import { type DomNode, ELEMENT_TYPES, textOf } from "@shared/cardHeadings";
import type { CardAction } from "@shared/cards";
import { hookValue } from "@shared/codeNames";
import * as m from "@shared/i18n/messages.generated";
import { parseDocument } from "htmlparser2";
import { EVERYWHERE_SCOPE, evenSpacing, PRIVATE_SCOPE } from "../knowledge/access";
import { escapeCardText } from "./cardText";

/**
 * A card that offers its words as the person's standing direction
 * (docs/card-authoring.md, "Old and new wording"): the author marks the
 * figure's reach and the choice that accepts it, the app draws under it what
 * that choice does, and a click counts as the person's yes only when the
 * version they saw carries the app's line under exactly the saved words.
 */

type Node = DomNode & {
  attribs?: Record<string, string>;
  children?: Node[];
  startIndex?: number | null;
  endIndex?: number | null;
};
type Action = Pick<CardAction, "id" | "label" | "declines" | "until" | "effect">;

/** The reaches that are no project, as a figure's `data-inf-reach` names them. */
export const REACH_EVERYWHERE = "everywhere";
export const REACH_FIRST_MATE = "first-mate";
const STRIP = "direction";

const tagOf = (node: Node | undefined) => node?.name?.toLowerCase() ?? "";
const isElement = (node: Node) => ELEMENT_TYPES.has(node.type);

function parsed(body: string): Node[] {
  return parseDocument(body, {
    decodeEntities: true,
    withStartIndices: true,
    withEndIndices: true,
  }).children as unknown as Node[];
}

function* elements(nodes: readonly Node[]): Generator<Node> {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    yield node;
    yield* elements(node.children ?? []);
  }
}

/** The elements that draw everything they hold as it is written; any other may fold, replace or strike it. */
const DRAWS_ALL = new Set(
  // i18n-exempt: element names, never shown to a person
  "html body main header footer nav aside section article div p span b strong i em u small mark code kbd samp var pre q cite a br hr sub sup time abbr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table caption thead tbody tfoot tr th td figure figcaption blockquote form fieldset legend label center".split(
    " ",
  ),
);
/** What the app's own card style hides or keeps on one line (`frameStylesheet.ts`), beside what a browser does. */
const HIDDEN_BY_HOOK = ["theme", "secret-elsewhere", "tradeoff-charted", "key"];
/** The card style's own classes that draw all their words; any other may cut them to one line or cover them. */
const CUT_BY_CLASS = /(^|\s)inf-(?!(grid|mono|muted|option|panel|row)(\s|$))/;

/** Whether something on the element could keep its words from the person's eyes; `appClass` is one the app itself drew it with. */
const mayHide = (node: Node, appClass?: string) =>
  !DRAWS_ALL.has(tagOf(node)) ||
  ["hidden", "inert", "popover"].some((name) => node.attribs?.[name] !== undefined) ||
  HIDDEN_BY_HOOK.some((name) => hookValue(node.attribs, name) !== undefined) ||
  (node.attribs?.class !== appClass && CUT_BY_CLASS.test(node.attribs?.class ?? "")) ||
  // The one style the app's own cards put on quoted words, which only keeps their line breaks.
  (node.attribs?.style ?? "white-space:pre-wrap") !== "white-space:pre-wrap";

/**
 * Whether something wide in the element could push its other words off the card, which never
 * scrolls sideways. Only an offer is refused for it: its author can still move the words, and a
 * click on an earlier card stays the yes it was.
 */
const mayCrowd = (node: Node) =>
  tagOf(node) === "table" || /(^|\s)inf-(grid|option|row)(\s|$)/.test(node.attribs?.class ?? "");

/** The app draws a wording figure and its quotes with no class, so one on them is their author's. */
const hasClass = (node: Node) => node.attribs?.class !== undefined;

/** Whether the element can change what the person sees after the app drew the card. */
const changesCard = (node: Node) =>
  ["script", "style", "link"].includes(tagOf(node)) ||
  Object.keys(node.attribs ?? {}).some((name) => name.startsWith("on"));

type Offered = {
  figure: Node;
  /** The element after the figure, which is the app's own line on a drawn card. */
  next: Node | undefined;
  reach: string;
  accept: string | undefined;
  before: string | undefined;
  after: string;
};

/** The figures that offer their words as a direction, in plain sight and plain text. */
function offeredIn(nodes: readonly Node[]): Offered[] {
  const all = [...elements(nodes)];
  if (all.some(changesCard)) return [];
  const found: Offered[] = [];
  const walk = (level: readonly Node[]): void => {
    const shown = level.filter(isElement);
    for (const [index, node] of shown.entries()) {
      if (mayHide(node) || mayCrowd(node)) continue;
      const reach = evenSpacing(hookValue(node.attribs, "reach") ?? "");
      if (tagOf(node) !== "figure" || hookValue(node.attribs, "wording") === undefined || !reach) {
        walk(node.children ?? []);
        continue;
      }
      const quotes = (node.children ?? []).filter(isElement);
      const words = (side: "before" | "after"): string | undefined => {
        const marked = quotes.filter((quote) => hookValue(quote.attribs, side) !== undefined);
        const [quote] = marked;
        if (marked.length !== 1 || !quote || tagOf(quote) !== "blockquote") return undefined;
        if (mayHide(quote) || hasClass(quote)) return undefined;
        if ((quote.children ?? []).some(isElement)) return undefined;
        return evenSpacing(textOf(quote)) || undefined;
      };
      const after = words("after");
      const before = words("before");
      if (!after || hasClass(node) || quotes.length !== (before === undefined ? 1 : 2)) continue;
      const accept = evenSpacing(hookValue(node.attribs, "accept") ?? "") || undefined;
      found.push({ figure: node, next: shown[index + 1], reach, accept, before, after });
    }
  };
  walk(nodes);
  return found;
}

/** A button that can be a yes to words: no decline, put-off, merge or discard. */
const saysYes = (action: Action) =>
  !action.declines && !action.until && !mergeEffectOf(action) && !settleEffectOf(action);

/** The choice that accepts a figure's words: a button, or one option of a question on the card. */
type Accepts = { label: string; value: string; question?: string };

function acceptsOf(
  nodes: readonly Node[],
  actions: readonly Action[],
  accept: string | undefined,
): Accepts | undefined {
  const yes = actions.filter(saysYes);
  if (accept === undefined) {
    const [only] = yes;
    return only && yes.length === 1 ? { label: only.label, value: only.id } : undefined;
  }
  const button = yes.find((action) => action.id === accept);
  if (button) return { label: button.label, value: button.id };
  if (actions.some((action) => action.id === accept)) return undefined;
  const all = [...elements(nodes)];
  const options = all.filter(
    (node) =>
      tagOf(node) === "input" &&
      ["radio", "checkbox"].includes(node.attribs?.type?.toLowerCase() ?? "") &&
      node.attribs?.value === accept,
  );
  const [option] = options;
  const question = option?.attribs?.name;
  // An option already picked would make the author's own choice the person's yes.
  if (!option || options.length !== 1 || !question || option.attribs?.checked !== undefined)
    return undefined;
  const id = option.attribs?.id;
  const named = all.find(
    (node) =>
      tagOf(node) === "label" &&
      ((id !== undefined && node.attribs?.for === id) ||
        [...elements(node.children ?? [])].includes(option)),
  );
  const label = named ? evenSpacing(textOf(named)) : "";
  return label ? { label, value: accept, question } : undefined;
}

function reachWords(reach: string): string {
  if (reach === REACH_EVERYWHERE) return m.knowledgeDirectionReachEverywhere();
  if (reach === REACH_FIRST_MATE) return m.knowledgeDirectionReachFirstMate();
  return m.knowledgeDirectionReachProject({ project: reach });
}

function strip({ reach }: Offered, { label, value, question }: Accepts): string {
  const attrs = [
    `data-inf-call="${STRIP}"`,
    `data-inf-reach="${escapeCardText(reach)}"`,
    `data-inf-accept="${escapeCardText(value)}"`,
    ...(question === undefined ? [] : [`data-inf-question="${escapeCardText(question)}"`]),
  ].join(" ");
  return [
    `<section class="inf-call" ${attrs}>`,
    `<p>${escapeCardText(m.cardDirectionStrip({ choice: label, reach: reachWords(reach) }))}</p>`,
    "</section>",
  ].join("");
}

const isStrip = (node: Node | undefined) => hookValue(node?.attribs, "call") === STRIP;

/**
 * The body with the app's line under each figure whose words a click makes
 * the person's yes. Any such line an author wrote is taken out first, so the
 * only ones on a card are the app's own.
 */
export function withDirectionMarks(body: string, actions: readonly Action[]): string {
  let clean = body;
  for (;;) {
    const forged = [...elements(parsed(clean))].find(isStrip);
    if (!forged) break;
    clean = clean.slice(0, forged.startIndex ?? 0) + clean.slice((forged.endIndex ?? 0) + 1);
  }
  const nodes = parsed(clean);
  let drawn = clean;
  for (const offered of offeredIn(nodes).reverse()) {
    const accepts = acceptsOf(nodes, actions, offered.accept);
    if (!accepts) continue;
    const end = (offered.figure.endIndex ?? 0) + 1;
    drawn = `${drawn.slice(0, end)}${strip(offered, accepts)}${drawn.slice(end)}`;
  }
  return drawn;
}

/** Why a figure that names a reach can be drawn with no line under it, in the words its author fixes it by. */
export function directionMarksProblem(
  body: string,
  actions: readonly Action[],
): string | undefined {
  const nodes = parsed(body);
  const marked = [...elements(nodes)].filter(
    (node) =>
      hookValue(node.attribs, "wording") !== undefined &&
      hookValue(node.attribs, "reach") !== undefined,
  );
  if (marked.length === 0) return undefined;
  const offered = offeredIn(nodes);
  // i18n-exempt: refusals served to the authoring model alone, which stay English
  if (offered.length !== marked.length)
    return "a <figure data-inf-wording data-inf-reach> offers its words as the captain's standing direction, so they must see them as written: put the whole new wording in one plain-text <blockquote data-inf-after>, the wording in force in one <blockquote data-inf-before> when there is one and nothing else in the figure, with no class on any of them, outside any fold, table, hidden element or app class but inf-panel, inf-mono and inf-muted, on a card with no script or style of its own; or drop data-inf-reach.";
  // i18n-exempt: a refusal served to the authoring model alone
  if (offered.some((entry) => !acceptsOf(nodes, actions, entry.accept)))
    return "a <figure data-inf-wording data-inf-reach> names no choice that accepts it: give it data-inf-accept with the id of the button that says yes, or the value of one labelled option that starts unpicked. Only a card with one choice that is neither a no, a put-off, a merge nor a discard may leave data-inf-accept out.";
  return undefined;
}

/** What a Keep on an offer card saves: the words, reach and end it showed, over the revision it showed. */
export type KeptWords = {
  directionId: string;
  text: string;
  scope: string;
  /** The revision whose words the card showed as the ones in force; absent for a new direction. */
  revision?: number;
  until?: string;
};

/** What a click must have been shown for its direction to stand as the person's yes. */
export type ShownWords = {
  text: string;
  /** The saved reach as a card names it (`reachName`). */
  reach: string;
  /** The words in force, when the direction already has the person's yes. */
  before?: string;
};

/** A saved scope as a card's `data-inf-reach` names it; undefined where a project's name reads as another reach. */
export function reachName(scope: string, name: string): string | undefined {
  if (scope === EVERYWHERE_SCOPE) return REACH_EVERYWHERE;
  if (scope === PRIVATE_SCOPE) return REACH_FIRST_MATE;
  const shown = evenSpacing(name);
  return shown === REACH_EVERYWHERE || shown === REACH_FIRST_MATE ? undefined : shown;
}

/** Whether the person wrote words of their own in with their choice, in the app's field or one of the card's. */
function wroteIn(card: { body: string; answers: readonly CardAnswer[] }): boolean {
  const written = card.answers.filter(
    (answer) =>
      answer.written || (answer.changed && answer.values.some((value) => value.trim() !== "")),
  );
  if (written.length === 0) return false;
  const fields = new Set(
    [...elements(parsed(card.body))]
      .filter(
        (node) =>
          tagOf(node) === "textarea" ||
          (tagOf(node) === "input" &&
            ["", "text", "search"].includes(node.attribs?.type?.toLowerCase() ?? "")),
      )
      .map((node) => node.attribs?.name),
  );
  return written.some((answer) => answer.name === ANYTHING_ELSE_ANSWER || fields.has(answer.name));
}

/**
 * Whether a closed card showed these exact words and reach, and the choice
 * that closed it is the one the app's line named. Words written in with the
 * click may change what the yes means, so such a click is none.
 */
export function clickAccepts(
  card: { body: string; actions: readonly Action[]; answers: readonly CardAnswer[] },
  actionId: string,
  shown: ShownWords,
): boolean {
  const pressed = card.actions.find((action) => action.id === actionId);
  if (!pressed || !saysYes(pressed) || wroteIn(card)) return false;
  return offeredIn(parsed(card.body)).some((offered) => {
    const line = offered.next;
    if (!line || !isStrip(line) || mayHide(line, "inf-call")) return false;
    if (evenSpacing(hookValue(line.attribs, "reach") ?? "") !== offered.reach) return false;
    if (offered.reach !== shown.reach || offered.after !== evenSpacing(shown.text)) return false;
    if (shown.before !== undefined && offered.before !== evenSpacing(shown.before)) return false;
    const accept = hookValue(line.attribs, "accept");
    const question = hookValue(line.attribs, "question");
    if (question === undefined) return accept === actionId;
    const answer = card.answers.find((entry) => entry.name === question);
    return Boolean(
      answer && !answer.skipped && !answer.written && accept && answer.values.includes(accept),
    );
  });
}

/** The text of a body in plain sight, with the option whose label each piece lies in. */
function* sightedText(
  nodes: readonly Node[],
  option?: string,
): Generator<{ text: string; option: string | undefined }> {
  for (const node of nodes) {
    if (!isElement(node)) {
      if (node.type === "text") yield { text: textOf(node), option };
      continue;
    }
    if (mayHide(node)) continue;
    const box =
      tagOf(node) === "label"
        ? [...elements(node.children ?? [])].find((inner) => tagOf(inner) === "input")
        : undefined;
    yield* sightedText(node.children ?? [], box?.attribs?.value ?? option);
  }
}

/**
 * Whether a card closed before figures named their reach was a clear yes to a
 * direction's exact words: they stood in plain sight, the person pressed its
 * one yes (or a Keep of an offer that `offers` several reaches) and wrote
 * nothing beside it. Where a card listed directions by id, the yes is their own
 * tick on the line with its words, which a note on the card does not take
 * back. Anything else is unsure.
 */
export function cardShowed(
  card: { body: string; actions: readonly Action[]; answers: readonly CardAnswer[] },
  actionId: string,
  { id, text }: { id: string; text: string },
  offers = false,
): boolean {
  const yes = card.actions.filter(saysYes);
  if (!yes.some((action) => action.id === actionId) || (yes.length > 1 && !offers)) return false;
  // Compared with no spacing at all, since markup inside a sentence breaks its text anywhere.
  const bare = (value: string) => value.replace(/\s+/g, "");
  const words = bare(text);
  const picked = card.answers.filter((answer) => !answer.skipped).flatMap((each) => each.values);
  const nodes = parsed(card.body);
  // A card that listed directions by id said yes only to the ones ticked.
  const listed = [...elements(nodes)].flatMap((node) =>
    tagOf(node) === "input" && node.attribs?.value?.startsWith("d:") ? [node.attribs.value] : [],
  );
  if (listed.length > 0) {
    if (!picked.includes(`d:${id}`)) return false;
  } else if (wroteIn(card)) return false;
  const parts = [...sightedText(nodes)];
  const sides =
    listed.length > 0 ? new Set([`d:${id}`]) : new Set(parts.map((part) => part.option));
  return [...sides].some(
    (side) =>
      (side === undefined || picked.includes(side)) &&
      bare(
        parts
          .filter((part) => part.option === side)
          .map((part) => part.text)
          .join(""),
      ).includes(words),
  );
}
