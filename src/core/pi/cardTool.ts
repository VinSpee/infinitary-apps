import type { AllowsMark } from "@shared/captainAllowances";
import { cardSizeRefusal } from "@shared/cardSize";
import type { CardMutation } from "@shared/cards";
import { servedNumber } from "@shared/i18n/format";
import type { SqlViewName } from "@shared/personal/contracts";
import { PANEL_READ_NAMES } from "@shared/personal/panelReadNames";
import {
  copiedRequiredActionsSchema,
  declaredRequiredActionsSchema,
  type RequiredAction,
} from "@shared/requiredActions";
import type { RiskDeclaration } from "@shared/risk";
import { isPublishedView, SQL_VIEWS } from "@shared/sql";
import { parseWithZodRefusal } from "@shared/zodRefusal";
import { type Static, type TSchema, Type } from "typebox";
import { appTool } from "../axi/appToolWords";
import { withoutBrowserActions } from "../browser/browserPolicy";
import { cardMutationText } from "../orchestrator/cardMutationText";
import {
  CARD_PARAMS,
  CREWMATE_EMIT_CARD_DESCRIPTION,
  crewCardActionsDescription,
  FIRSTMATE_EMIT_CARD_DESCRIPTION,
} from "../prompts/cardContract";
import {
  STEP_CHECK_FIRST,
  STEP_OWN_CARD,
  STEP_SITE_FIELD,
  STEP_TERMINAL_FIELD,
  STEP_WAITS,
} from "../prompts/requiredActionWords";
import {
  bindTool,
  boundTool,
  CardRefusedError,
  type CrewmateTool,
  type CrewmateToolDelegate,
  callWithSignal,
  cardRefusalOf,
  crewmateTool,
  type DeclaredAction,
  labeledActions,
  OutcomeUnknownError,
  stringEnum,
  type ToolOutput,
} from "../session/tools";
import { parsePlanParts } from "../tasks/planChain";
import { MAX_CARD_BODY_LENGTH, readCardBodyFile } from "./cardBodyFile";
import {
  agentEffect,
  browserOpenEffectParam,
  crewOpenEffectParam,
  type EffectParam,
  firstmateOpenEffectParam,
  mergeEffectParam,
  putOffUntil,
  requestWriteEffectParam,
  settleEffectParam,
  type UntilParam,
  untilParam,
  untilParamSchema,
} from "./cardEffects";
import {
  type CardFileRoot,
  cardFileRoot,
  keepCardFiles,
  keepFirstmateCardFiles,
} from "./cardFiles";
import {
  type CardPictureRoot,
  cardPictureRoot,
  type FirstmateCardFolders,
  verifyCardImages,
} from "./cardImages";
import {
  BROWSER_BUTTON_DESCRIPTION,
  BROWSER_HANDOFF_DESCRIPTION,
  BROWSER_PAGE_DESCRIPTION,
  BROWSER_SIGN_IN_DESCRIPTION,
  CARD_FILES_PARAM,
  PLAN_PARTS_DESCRIPTION,
  SAVED_STORY_RULE,
  SINCE_SEEN_PARAM,
} from "./cardParamWords";
import type { EmittedCard, ReplyAlone } from "./emittedCard";
import {
  RISK_ELSEWHERE_REFUSAL,
  RISK_MISSING_REFUSAL,
  riskDeclarationOf,
  savedStoryRefusal,
  savedStoryRefusedFields,
} from "./mergeCardFacts";

// Other modules import these from here: a file only this one imports keeps the tests this one selects.
export { putOffUntil, type UntilParam, untilParamSchema } from "./cardEffects";
export { BROWSER_PAY_STEP, BROWSER_SIGN_IN_STEP, SAVED_STORY_RULE } from "./cardParamWords";
export type { EmittedCard, ReplyAlone } from "./emittedCard";
export { savedStoryRefusal } from "./mergeCardFacts";

/**
 * The card surface (decision D-9): a custom Pi tool through which an agent
 * emits cards - one shape, its actions carrying effects (cards/tasks/agents
 * P1). The description IS the card contract (`src/core/prompts/
 * cardContract.ts`, contract v2.0) plus the caller's role addendum, and the
 * crewmate's tool is one entry of the crewmate tool spec
 * (`../session/tools.ts`) that both runtimes generate their tool from, so
 * the two cannot drift.
 *
 * Trap to respect: Pi's `tools` allowlist gates custom tools too - the
 * session must list "emit_card" or the tool is silently disabled.
 */

export const EMIT_CARD_TOOL_NAME = "emit_card";
export const CLOSE_CARD_TOOL_NAME = "close_card";

export function closeCardToolDescription(): string {
  return [
    `Withdraw a card of YOUR OWN that is no longer valid or necessary, by the id ${appTool("emit_card")} returned.`,
    "Never withdraw a note emitted as this turn's answer.",
    "Close a decision only when the choice no longer applies, as obsolete, never to answer for the captain.",
    // i18n-exempt: served only to a model, never shown
    "To ask again, revise it under its id: only a revision keeps what was entered.",
    // Someone else's card is said by close_card's own refusal, which names
    // revising it or replying on it (docs/card-threads.md, "Shared cards").
  ].join(" ");
}

const STABLE_CARD_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const STABLE_CARD_ID_MAX = 64;

/** The crewmate's emit_card description: the contract plus the merge card. */
export const EMIT_CARD_TOOL_DESCRIPTION = CREWMATE_EMIT_CARD_DESCRIPTION;

/**
 * The Firstmate persona's emit_card description: the contract plus attach
 * first (task-system P1) and steer-not-answer (WI-12). A crewmate's cards
 * attach to its own task by construction, so its description stays without
 * them, and so does its schema.
 */
export const FIRSTMATE_EMIT_CARD_TOOL_DESCRIPTION = FIRSTMATE_EMIT_CARD_DESCRIPTION;

/**
 * A declared card action as the tools carry it: `default` is WI-10's
 * decision shape, `effect` and `danger` P1's effect vocabulary
 * (`src/shared/cards.ts`). One type for the Pi and Claude tools and the
 * supervisor's input.
 */
export type { EmittedAction } from "../session/tools";

/**
 * The emit_card action parameter's own fields, shared by the Pi and Claude
 * tools. A crewmate's action may come without a label (`DeclaredAction`).
 */
export function emittedAction(action: {
  id: string;
  label?: string;
  follows?: string;
  default?: boolean;
  effect?: EffectParam;
  danger?: boolean;
  declines?: boolean;
  until?: UntilParam;
}): DeclaredAction {
  return {
    id: action.id,
    ...(action.label !== undefined ? { label: action.label } : {}),
    ...(action.follows?.trim() ? { follows: action.follows.trim() } : {}),
    ...(action.default ? { default: true } : {}),
    ...(action.effect ? { effect: agentEffect(action.effect) } : {}),
    ...(action.danger ? { danger: true } : {}),
    ...(action.declines ? { declines: true } : {}),
    ...(action.until ? { until: putOffUntil(action.until) } : {}),
  };
}

/**
 * The first mate's own card shown with words after its receipt, such as a thread line's (INF-5202): its id and
 * the words saying what that line did to the captain's question.
 */
export type ShownWithLine = { shown: string; line: string };

type CardWriteResult = string | CardMutation | NotedMutation | ShownWithLine | undefined;

export type OnCardEmitted = (card: EmittedCard) => CardWriteResult | Promise<CardWriteResult>;

/**
 * A write on someone else's card with words its receipt adds after the
 * host's, which only the writer's turn knows, such as a message its line
 * leaves open (INF-16917).
 */
export type NotedMutation = { mutation: CardMutation; note: string };

export function mutationReceipt(written: CardMutation | NotedMutation): string {
  return "mutation" in written
    ? `${cardMutationText(written.mutation)} ${written.note}`
    : cardMutationText(written);
}

/** Writes the line and answers with its receipt's words; a refusal of the call is thrown. */
export type OnReplyAlone = (reply: ReplyAlone) => string | Promise<string>;

/** The refusal of a first mate emit_card that marks signs_off beside a body (INF-6317). */
// i18n-exempt: a refusal served only to the first mate's model
export const FIRSTMATE_SIGN_OFF_BODY_REFUSAL =
  "Card refused: signs_off, settles and puts_off go on a reply alone. Leave body out, keep id, reply and answers_message. Nothing was shown.";

/**
 * The refusal of a first mate emit_card that gives no body and is no reply alone. Its title is
 * optional too, so the refusal names both, and a call that follows it is shown.
 */
// i18n-exempt: a refusal served only to the first mate's model
export const REPLY_ALONE_REFUSAL =
  "Card refused: give title and body. Leave them out only to write reply alone, with id naming the card whose thread it writes on. Nothing was shown.";

/**
 * The refusal of a first mate reply alone that names reads, sql, files, actions, required_actions,
 * validation_request, holds_place, width, asks_again or review_task_id. A write with no body adds a
 * line to the thread and leaves the card as it is, so whatever it named would be dropped with no
 * word; a card's reads, views, files, buttons, steps and gap request change only with its body.
 * None of the last four can act on a line either (INF-17102, INF-17128): holds_place brings a card
 * forward only when it arrives, and a line never moves its card; width sizes a body the line leaves
 * as it is; asks_again only lets a decision past the repeated-question refusal, and a line asks
 * nothing; review_task_id labels the findings a body relays.
 * An empty list names nothing, so it drops nothing and the line is written: required_actions'
 * description asks for `[]` when there are none, so a reply alone may carry one. holds_place false
 * is the same as leaving it out on every card, so it names nothing either.
 */
function replyAloneReachRefusal(params: EmitCardParams): string | undefined {
  const named = [
    params.reads?.length && "reads",
    params.sql?.length && "sql",
    params.files?.length && "files",
    params.actions?.length && "actions",
    params.required_actions?.length && "required_actions",
    params.validation_request && "validation_request",
    params.holds_place === true && "holds_place",
    params.width !== undefined && "width",
    params.asks_again !== undefined && "asks_again",
    params.review_task_id?.trim() && "review_task_id",
  ].filter(Boolean);
  if (named.length === 0) return undefined;
  // i18n-exempt: a refusal served only to the first mate's model
  return `Card refused: a write without body only adds reply to the card's thread, so it would drop the ${named.join(", ")} it names. To change them on your own card, send it again with title and body; leave them out to write reply alone. Nothing was written.`;
}

/**
 * The refusal of a card with no title. Only the first mate's schema leaves title optional, for
 * its reply alone (INF-15553: a first mate opened every sign-off with a reply alone
 * and no --title, which the command refused before it ran); every crewmate's requires it.
 */
// i18n-exempt: a refusal served only to the first mate's model
export const FIRSTMATE_TITLE_REFUSAL =
  "Card refused: give title beside body. Only a reply alone, with body left out, goes without one. Nothing was shown.";

/**
 * What a schema refusal of answers_message adds: the field takes a thread
 * line's number, never a message's id, and a message typed outside any card
 * has none. The type's own refusal says only that a number passes, which
 * tells a first mate holding a message's open_asks id nothing about where
 * that id goes or that the field can be left out. It reaches only a call
 * that parses, such as a quoted id; an unquoted one is refused by the model
 * client first, so the first mate's schema also serves the rule
 * (`CARD_PARAMS.firstmateAnswersMessage`).
 */
// i18n-exempt: a refusal served only to the model
export const ANSWERS_MESSAGE_REFUSAL_HINT =
  "answers_message takes only the number of the captain's line it answers, as a wake or the card's thread gives it, such as 5897, never a message's id. A message with no such number, such as one typed outside any card, takes none: leave answers_message out. Nothing was shown.";

const EMIT_CARD_REFUSAL_HINTS = { answers_message: ANSWERS_MESSAGE_REFUSAL_HINT } as const;

/** A card as the tool reads it from the call, before any action is checked for words. */
type DeclaredCard = Omit<EmittedCard, "actions"> & { actions: DeclaredAction[] };

/**
 * A boundary lint over the emitted card (contract v1 shape rules, v2.0
 * facts-and-fix refusals): returns corrective refusal text, or undefined to
 * let the card through. A refusal is thrown as a loud tool error and the
 * card is never shown.
 */
export type CardLint = (card: EmittedCard) => string | undefined;

export type CloseCardInput = {
  cardId: string;
  reason?: string;
};

export type OnCardClosed = (input: CloseCardInput) => string;

export function parseStableCardId(raw: string | undefined): string | undefined {
  const id = raw?.trim() ?? "";
  if (!id) return undefined;
  if (id.length > STABLE_CARD_ID_MAX || !STABLE_CARD_ID.test(id)) {
    throw new Error(
      "Card id must be kebab-case and at most 64 characters (for example fm-feed-scroll).",
    );
  }
  return id;
}

export function resolveFirstmateCardId(stableId: string): string {
  if (stableId.startsWith("card-fm-")) return stableId;
  if (stableId.startsWith("fm-")) return `card-${stableId}`;
  return `card-fm-${stableId}`;
}

function actionParam<Effect extends TSchema>(effect: Effect) {
  // Open to fields it does not declare, so each reaches `emitCard` on both
  // runtimes and is refused there by name (`refuseActionFields`) rather than
  // dropped (the Claude client would strip an undeclared field).
  return Type.Object(
    {
      id: Type.String(),
      label: Type.String(),
      follows: Type.Optional(Type.String()),
      default: Type.Optional(Type.Boolean()),
      effect: Type.Optional(effect),
      danger: Type.Optional(Type.Boolean()),
      declines: Type.Optional(Type.Boolean()),
      until: Type.Optional(untilParam),
    },
    { additionalProperties: true },
  );
}

/**
 * A crewmate's declared action: the same, with its label optional (FI3-249).
 * The crewmate is told the host attaches a merge card's buttons
 * and to declare no labels, so a schema that asked for one refused that
 * card before the host saw it. The host words its own buttons and refuses
 * any other action without words (`labeledActions`).
 */
function crewActionParam<Effect extends TSchema>(effect: Effect) {
  return Type.Object(
    { ...actionParam(effect).properties, label: Type.Optional(Type.String()) },
    { additionalProperties: true },
  );
}

/**
 * The first mate's card is never a plan card: it declares no parts or plan
 * steps a prerequisite could name, the host refuses a step's `when` there and
 * reads no `now`, so its copy leaves those words out (docs/orchestrator-contract.md,
 * "The fixed-context budget"). The terminal and site fields, a step's waits,
 * its own card and the check before declaring one are its required-actions
 * guide's (`requiredActionWords.ts`).
 * Every other word is the crewmate's, but the closing sentence on what the first
 * mate may declare at once, which a crewmate is never served: it can't use it.
 */
function requiredActionsDescription(role: EmitCardRole): string {
  const crewmate = role === "crewmate";
  // i18n-exempt: a tool description served to the first mate and its crew
  const declaring = crewmate
    ? `, ${STEP_TERMINAL_FIELD}, ${STEP_SITE_FIELD}, and on a plan card's step only, when? {question, values}. ${STEP_WAITS} Merge never performs them; only the captain can. ${STEP_OWN_CARD}`
    : ". Merge never performs them; only the captain can.";
  // i18n-exempt: a tool description served to the first mate and its crew
  return `Required on merge cards, [] when none. Display-only obligations: id (stable kebab-case), optional sharedId (explicitly shared outstanding action), target, title (imperative), consequence, instructions (list), whyOnlyYou (one line, at most 100 characters, naming what the crew lacks), criterion, prerequisites (task keys${crewmate ? ", or a plan card's part or step ids" : ""}, [] when none), completion (manual with label, device-version with deviceId and minVersion, or terminal)${declaring}${crewmate ? ` ${STEP_CHECK_FIRST}` : ""} Declare only the captain's own part, such as a device in hand, a payment or a click only they can make, and ask for consent, not manual work, when consent is all you lack. Crew work goes in the story's afterMerge, website work a task's browser can do included: that task's browser asks for the sign-in it needs, so the sign-in is never declared. For crew work an open task already does, name that task's key in your report instead of declaring it or listing it in afterMerge; a captain step another task also needs is still declared, with that step's sharedId.${crewmate ? " A plan card declares its steps only the captain can give the same way, which wait for approval, not a merge; a crewmate's step with now: true on a card without a merge goes up on its own card at once instead, such as an administrator command a look needs before any approval." : " The first mate may declare immediately required actions on a non-merge card."}`;
}

/**
 * The ids of a crewmate's steps marked `now: true`, read before the step
 * schema strips the mark: `now` is the card's fact, never the step's, so the
 * card's saved steps and every later copy of them keep their one shape.
 */
function stepsNowOf(steps: unknown): string[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) =>
    step && typeof step === "object" && (step as { now?: unknown }).now === true
      ? [String((step as { id?: unknown }).id ?? "")]
      : [],
  );
}

const requiredActionsParam = (role: EmitCardRole) =>
  Type.Optional(
    // The description names every field and the host parses each entry
    // (`declaredRequiredActionsSchema`), so the served schema stays open rather than
    // repeating that shape.
    Type.Unsafe<RequiredAction[]>({
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: requiredActionsDescription(role),
    }),
  );

/**
 * The fields every emit_card carries, whichever role calls it. Only the
 * top-level ones are described: an action's rules ride `actions` and the
 * tool's own description (`CARD_PARAMS`).
 */
const sharedCardParams = {
  required_actions: requiredActionsParam("crewmate"),
  title: Type.String({ description: CARD_PARAMS.title }),
  body: Type.String({ description: CARD_PARAMS.body }),
  id: Type.Optional(Type.String({ description: CARD_PARAMS.id })),
  width: Type.Optional(stringEnum(["wide", "full"], { description: CARD_PARAMS.width })),
  holds_place: Type.Optional(Type.Boolean({ description: CARD_PARAMS.holds_place })),
  reply: Type.Optional(Type.String({ description: CARD_PARAMS.reply })),
  answering: Type.Optional(Type.Boolean({ description: CARD_PARAMS.answering })),
  // A write on someone else's card, all four served bare
  // (docs/orchestrator-contract.md, "The fixed-context budget"): the refusal
  // of a write there says to pass expected_revision with the revision read,
  // or reply alone for the thread; a resent operation_id's receipt says it
  // already ran; and every refusal, wake and receipt about a waiting captain
  // question names answers_message, as reply's description does.
  expected_revision: Type.Optional(Type.String()),
  contribution_reason: Type.Optional(Type.String()),
  operation_id: Type.Optional(Type.String()),
  answers_message: Type.Optional(Type.Integer({ minimum: 1 })),
  // The refusal of a repeated question says when to pass it and what the
  // card then opens with (INF-6523 part 4); its fields are named here, since
  // a nested field carries no description of its own.
  asks_again: Type.Optional(
    Type.Object(
      { card: Type.String(), why: Type.String() },
      { description: CARD_PARAMS.asks_again },
    ),
  ),
  actions: Type.Optional(
    Type.Array(
      actionParam(Type.Union([mergeEffectParam, settleEffectParam, firstmateOpenEffectParam])),
      { description: CARD_PARAMS.actions },
    ),
  ),
};

/**
 * A crewmate's risk assessment, on its merge card alone: every dimension,
 * each rated. Its shape rides the top-level description, which names the
 * dimensions and the {level, why} each takes; the host refuses a declaration
 * that does not read and names the field (`RISK_MISSING_REFUSAL`, `labeledActions`'
 * precedent), so the served schema stays open instead of repeating seven ratings.
 */
const riskParam = Type.Object({}, { additionalProperties: true, description: CARD_PARAMS.risk });

/** The Firstmate's attribution and attach-first fields (task-system P1); no crewmate schema carries them. */
const firstmateCardParams = {
  required_actions: requiredActionsParam("firstmate"),
  // The first mate's fixed context is held to its boundary
  // (tests/firstmate-fixed-context.test.ts), and its descriptor already says
  // what body and id are (`CARD_MECHANICS`: a raw HTML fragment; reuse an open
  // card's id to revise it in place) and when to pass task_id
  // (`FIRSTMATE_CARD_ADDENDUM`), so id and task_id are served bare to it, and
  // body says only what leaving it out does: a reply alone (INF-6128).
  body: Type.Optional(Type.String({ description: CARD_PARAMS.firstmateBody })),
  title: Type.Optional(Type.String({ description: CARD_PARAMS.firstmateTitle })),
  // Top-level, so a Claude first mate reads it whole (INF-6317 part 1).
  signs_off: Type.Optional(Type.Boolean({ description: CARD_PARAMS.firstmateSignsOff })),
  settles: Type.Optional(Type.String({ description: CARD_PARAMS.firstmateSettles })),
  puts_off: Type.Optional(
    Type.Unsafe<UntilParam>({ ...untilParamSchema, description: CARD_PARAMS.firstmatePutsOff }),
  ),
  // Described here though the shared field is served bare: an unquoted id
  // here never reaches the app's refusal (`CARD_PARAMS.firstmateAnswersMessage`).
  answers_message: Type.Optional(
    Type.Integer({ minimum: 1, description: CARD_PARAMS.firstmateAnswersMessage }),
  ),
  id: Type.Optional(Type.String()),
  task_id: Type.Optional(Type.String()),
  review_task_id: Type.Optional(Type.String({ description: CARD_PARAMS.review_task_id })),
  related: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.related })),
  // A crewmate card's reach (docs/live-prototype-security.md, "Who may
  // declare"), described in a few words, since every word counts in the
  // first mate's fixed context.
  reads: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.firstmateReads })),
  sql: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.firstmateSql })),
  files: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.firstmateFiles })),
  // INF-11899 part G: the captain accepts a task's proof gaps on the first
  // mate's card, recorded on that task as its builder's gap card records them.
  validation_request: Type.Optional(
    Type.Object(
      {
        request: Type.String(),
        action: Type.String(),
        gaps: Type.Optional(Type.Array(Type.String())),
      },
      { description: CARD_PARAMS.firstmateValidationRequest },
    ),
  ),
};

export type EmitCardRole = "crewmate" | "firstmate";

type EmitCardParams = Omit<Static<typeof crewmateCardParams>, "actions" | "risk" | "title"> & {
  /** Required by every crewmate's schema; the first mate's leaves it out of a reply alone. */
  title?: string;
  actions?: Static<typeof crewmateBrowserCardParams>["actions"];
  signs_off?: boolean;
  settles?: string;
  puts_off?: UntilParam;
  /** As the call carried it: the host reads it again (`riskDeclarationOf`). */
  risk?: unknown;
  task_id?: string;
  review_task_id?: string;
  related?: string[];
  browser_button?: string;
  validation_request?: { request: string; action: string; gaps?: string[]; checks?: string[] };
  allows?: AllowsMark;
  standing?: { covers: string };
  browser_handoff?: { site: string; reason: string; after: string; saved_failed?: boolean };
  browser_sign_in?: boolean;
  browser_page?: string;
};

/**
 * The yes the app keeps (INF-3170 piece 2): a top-level parameter, so a
 * Claude crewmate reads it whole.
 */
export const ALLOWS_PARAM =
  "Mark the yes action of a consent ask: action names an ordinary action with no effect, covers says what a yes allows, as the card asks it. when, required when the body asks a question with options, lists the answers that mean yes as {question: its control name, values}: the yes is kept once the captain picks any one of them, even beside a no to another question, and never when they pick none, so covers must limit itself to what they pick. The captain's own click on it is recorded and served as already allowed to later turns of this task, its reviewer, a stronger-model retry and a takeover of its work, so none asks again. gate, for a call the action gate stopped, names the action key its refusal gave: the app shows the captain that exact call and its yes lets it run once; a key the gate has not stopped on this task is refused.";

/**
 * The standing yes beside a kept write's send (docs/forge.md, "A yes that
 * still stands"): a top-level parameter, so a Claude crewmate reads it
 * whole. When to offer it is the crewmate's judgment; the host checks only
 * that the card sends one kept write where the project lives.
 */
export function standingParam(): string {
  // i18n-exempt: a tool description served to a crewmate
  return `Only on a card asking to send one write kept by ${appTool("github_write")} on your project, with at most one other action: the host adds another button, Yes, and make it standing, beside its send. Offer it when the task record, the rule's notes or your Already allowed list show the captain approved this same kind of write before. covers is the standing direction in the captain's voice, naming the kind of write and where, such as: Post replies to reporters on this project's issues. That click sends this write and asks the first mate to keep covers as a project direction confirmed by this card, so later writes it covers go with no card, naming it as ${appTool("github_write")} allowance.`;
}

function cardReadsRefusal(what: string): CardRefusedError {
  return new CardRefusedError(`Card refused: ${what}`, "shape", what);
}

/**
 * A crewmate card's declared reads and views, checked: each read one a
 * custom panel may name (`PANEL_READ_NAMES`), each view one this version
 * publishes, each named once in the order given. Refused in words that name
 * what to drop.
 */
export function cardReadsOf(
  reads: readonly string[] | undefined,
  sql: readonly string[] | undefined,
): { reads?: string[]; sql?: SqlViewName[] } {
  const named = [...new Set((reads ?? []).map((read) => read.trim()).filter(Boolean))];
  const unknownRead = named.find((read) => !(PANEL_READ_NAMES as readonly string[]).includes(read));
  if (unknownRead !== undefined)
    throw cardReadsRefusal(
      // i18n-exempt: a refusal served only to the model that emits the card
      `reads names "${unknownRead}", which is not a read a card may use: name only ${PANEL_READ_NAMES.join(", ")}, and emit it again.`,
    );
  const views = [...new Set((sql ?? []).map((view) => view.trim()).filter(Boolean))];
  const unknownView = views.find((view) => !isPublishedView(view));
  if (unknownView !== undefined)
    throw cardReadsRefusal(
      // i18n-exempt: a refusal served only to the model that emits the card
      `sql names "${unknownView}", which is not a view this version publishes: name only ${SQL_VIEWS.join(", ")}, and emit it again.`,
    );
  return {
    ...(named.length ? { reads: named } : {}),
    ...(views.length ? { sql: views as SqlViewName[] } : {}),
  };
}

const crewmateCardParams = Type.Object({
  ...sharedCardParams,
  files: Type.Optional(Type.Array(Type.String(), { description: CARD_FILES_PARAM })),
  reads: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.reads })),
  sql: Type.Optional(Type.Array(Type.String(), { description: CARD_PARAMS.sql })),
  // INF-2884: a revision's reply that names no captain message is refused
  // while one waits, unless it is marked a progress note.
  interim: Type.Optional(Type.Boolean({ description: CARD_PARAMS.interim })),
  title: Type.String({
    description: CARD_PARAMS.title,
  }),
  presentation: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: SAVED_STORY_RULE,
    }),
  ),
  since_seen: Type.Optional(Type.String({ description: SINCE_SEEN_PARAM })),
  parts: Type.Optional(
    // The host parses each entry (`parsePlanParts`) and names a bad one, so the
    // served schema stays open rather than repeating the description's shape.
    Type.Unsafe<unknown[]>({
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: PLAN_PARTS_DESCRIPTION,
    }),
  ),
  actions: Type.Optional(
    Type.Array(
      crewActionParam(
        Type.Union([
          mergeEffectParam,
          settleEffectParam,
          requestWriteEffectParam,
          crewOpenEffectParam,
        ]),
      ),
      {
        description: crewCardActionsDescription(),
      },
    ),
  ),
  body: Type.Optional(sharedCardParams.body),
  risk: Type.Optional(riskParam),
  asking: Type.Optional(Type.Boolean({ description: CARD_PARAMS.asking })),
  design_only: Type.Optional(Type.Boolean({ description: CARD_PARAMS.design_only })),
  continues: Type.Optional(Type.Boolean({ description: CARD_PARAMS.continues })),
  validation_request: Type.Optional(
    Type.Object(
      {
        request: Type.String(),
        action: Type.String(),
        gaps: Type.Optional(
          Type.Array(Type.String(), {
            description: "Other gaps of this version, on one checklist.",
          }),
        ),
        checks: Type.Optional(
          Type.Array(Type.String(), {
            description:
              // i18n-exempt: served only to the crewmate as its card tool's schema
              "Other check requests, on one list with request; the card's words name only the checks listed.",
          }),
        ),
      },
      {
        description:
          "Bind an approval action to a recorded validation request; only the captain's click grants it, never a merge.",
      },
    ),
  ),
  allows: Type.Optional(
    Type.Object(
      {
        action: Type.String(),
        covers: Type.String(),
        when: Type.Optional(
          Type.Array(Type.Object({ question: Type.String(), values: Type.Array(Type.String()) })),
        ),
        gate: Type.Optional(Type.String()),
      },
      { description: ALLOWS_PARAM },
    ),
  ),
  standing: Type.Optional(Type.Object({ covers: Type.String() }, { description: standingParam() })),
  body_file: Type.Optional(
    Type.String({
      description: `Write UTF-8 HTML card bodies in the task's card body folder outside the working copy (absolute or folder-relative path). Revise in place only what the captain's words changed, so the app can mark it; full rewrites are fine if shape changed (say so first). Call ${appTool("emit_card")} with the same id, current title and actions. Give exactly one of body_file or body; read only on this call.`,
    }),
  ),
});

const crewmateBrowserCardParams = Type.Object({
  ...crewmateCardParams.properties,
  actions: Type.Optional(
    Type.Array(
      crewActionParam(
        Type.Union([
          mergeEffectParam,
          settleEffectParam,
          requestWriteEffectParam,
          browserOpenEffectParam,
        ]),
      ),
      {
        description: crewCardActionsDescription(),
      },
    ),
  ),
  browser_button: Type.Optional(Type.String({ description: BROWSER_BUTTON_DESCRIPTION })),
  browser_page: Type.Optional(Type.String({ description: BROWSER_PAGE_DESCRIPTION })),
  browser_handoff: Type.Optional(
    Type.Object(
      {
        site: Type.String(),
        reason: Type.String(),
        after: Type.String(),
        // The saved-sign-in notice says when; it is not fixed context (INF-1849).
        saved_failed: Type.Optional(Type.Boolean()),
      },
      { description: BROWSER_HANDOFF_DESCRIPTION },
    ),
  ),
  browser_sign_in: Type.Optional(Type.Boolean({ description: BROWSER_SIGN_IN_DESCRIPTION })),
});

/**
 * The copies of a saved story's risk and required actions a merge card's
 * call passed, read as the home compares them; one that does not read is
 * no copy of the story, so it is the saved-story refusal (INF-3060).
 */
function savedStoryCopies(params: EmitCardParams): {
  facts: Pick<DeclaredCard, "riskDeclaration" | "requiredActions">;
  names: string[];
} {
  try {
    return {
      facts: {
        ...(params.risk !== undefined ? { riskDeclaration: riskDeclarationOf(params.risk) } : {}),
        ...(params.required_actions !== undefined
          ? { requiredActions: copiedRequiredActionsSchema.parse(params.required_actions) }
          : {}),
      },
      names: [
        ...(params.risk !== undefined ? ["risk"] : []),
        ...(params.required_actions !== undefined ? ["required_actions"] : []),
      ],
    };
  } catch {
    throw new Error(
      savedStoryRefusal([
        ...(params.risk !== undefined ? ["risk (does not read as a risk declaration)"] : []),
        ...(params.required_actions !== undefined
          ? ["required_actions (do not read as required actions)"]
          : []),
      ]),
    );
  }
}

/**
 * What a card write says about the thread it answers and the revision it read,
 * the same on a saved-story merge card as on any other (INF-20337: the
 * saved-story branch dropped answers_message, so a revision answering the
 * captain's waiting message was refused). The host judges where each applies.
 */
function threadWriteFacts(params: EmitCardParams): {
  expectedRevision?: string;
  contributionReason?: string;
  operationId?: string;
  answersMessage?: number;
} {
  return {
    ...(params.expected_revision?.trim()
      ? { expectedRevision: params.expected_revision.trim() }
      : {}),
    ...(params.contribution_reason?.trim()
      ? { contributionReason: params.contribution_reason.trim() }
      : {}),
    ...(params.operation_id?.trim() ? { operationId: params.operation_id.trim() } : {}),
    ...(params.answers_message !== undefined ? { answersMessage: params.answers_message } : {}),
  };
}

function cardTitle(params: EmitCardParams): string {
  if (params.title === undefined) throw new Error(FIRSTMATE_TITLE_REFUSAL);
  return params.title;
}

/** The schema of the tool a call came by, as far as its field names go. */
type CardFieldsSchema = {
  properties: { actions: { items: { properties: Record<string, unknown> } } };
};

/**
 * Refuses a card whose action holds a field actions do not take, since
 * `emittedAction` copies only the ones it knows: a consent's `allows` written
 * inside its button went without a word, so the press kept no yes and Decide
 * automatically answered the card (INF-20645).
 */
function refuseActionFields(
  actions: NonNullable<EmitCardParams["actions"]>,
  schema: CardFieldsSchema,
): void {
  // keeps_open is retired (contract 4.65, FI3-642): dropping it would turn
  // a revise button into a closing choice, so a leftover is refused instead.
  const keptOpen = actions.find((action) => Object.hasOwn(action, "keeps_open"));
  if (keptOpen) {
    throw new Error(
      `Card refused: action "${keptOpen.id}" passes keeps_open, which is retired. Every action closes the card, and the captain asks for changes by reply: drop keeps_open, and drop an action that only asked for a revision.`,
    );
  }
  const taken = schema.properties.actions.items.properties;
  const strays = actions.flatMap((action) =>
    Object.keys(action)
      .filter((field) => !Object.hasOwn(taken, field))
      .map((field) => ({
        // i18n-exempt: a refusal served only to the model that emits the card
        said: `action "${action.id}" holds ${field}`,
        cardField: Object.hasOwn(schema.properties, field),
      })),
  );
  if (strays.length === 0) return;
  const where = strays.map(({ said, cardField }) =>
    cardField
      ? // i18n-exempt: a refusal served only to the model that emits the card
        `${said}, a field of the card itself: pass it beside actions, not inside one.`
      : // i18n-exempt: a refusal served only to the model that emits the card
        `${said}, which no action takes.`,
  );
  const list = strays.some(({ cardField }) => !cardField)
    ? // i18n-exempt: a refusal served only to the model that emits the card
      [`An action takes only ${Object.keys(taken).join(", ")}.`]
    : [];
  const why = [...where, ...list].join(" ");
  throw new CardRefusedError(`Card refused: ${why}`, "shape", why);
}

/**
 * Refuses a card with a button that does not say what follows its press. The
 * app words the line of an action whose effect or put-off it carries out
 * (`appFollowsOf`), so only an action that returns to its author owes one.
 * It asks here and not at the home, so a computer that runs work on an older
 * version still gets its cards up.
 */
function refuseMissingFollows(actions: NonNullable<EmitCardParams["actions"]>): void {
  const silent = actions.filter(
    (action) => !action.effect && !action.until && !action.follows?.trim(),
  );
  if (silent.length === 0) return;
  const named = silent
    .map((action) => `"${action.label?.trim() || action.id}" (${action.id})`)
    .join(", ");
  // i18n-exempt: a refusal served only to the model that emits the card
  const why = `${silent.length === 1 ? "button" : "buttons"} ${named} ${silent.length === 1 ? "has" : "have"} no follows. Give each one its own line of at most 20 words: what the press starts, what stays as it is, what waits and what brings it back.`;
  throw new CardRefusedError(`Card refused: ${why}`, "shape", why);
}

/**
 * One emit_card call, whichever role and runtime made it: the size bound,
 * the stable id, the pictures, then the host, which reads the card as
 * declared. Thrown errors are the loud refusals the tool reports.
 */
async function emitCard(
  params: EmitCardParams,
  options: {
    onCard: (card: DeclaredCard) => CardWriteResult | Promise<CardWriteResult>;
    /** The caller's own emit_card schema, which says what its actions take. */
    schema: CardFieldsSchema;
    firstmate?: boolean;
    /** The first mate's reply alone: absent, a call without body is refused. */
    onReplyAlone?: OnReplyAlone;
    pictures?: CardPictureRoot;
    /** Where a crewmate's card files are kept; absent, a card naming files is refused. */
    files?: CardFileRoot;
    /**
     * The first mate's: the evidence folders of the tasks a card names, by
     * the names it gave; absent, a first mate card naming a file is refused.
     */
    folders?: (refs: string[]) => FirstmateCardFolders;
    cardBodiesDir?: string;
    /** The schema offered `browser_button`: the crewmate's task has its own browser. */
    browserButton?: boolean;
    contributionNotes?: boolean;
  },
): Promise<string> {
  refuseActionFields(params.actions ?? [], options.schema);
  if (!options.firstmate && params.presentation !== undefined) {
    const actions = params.actions ?? [];
    const merges =
      actions.length === 1 && actions[0]?.effect?.kind === "merge" && !actions[0].effect.review;
    // The home alone knows whether this task contributes upstream and may
    // show an actionless story. It refuses that shape on an ordinary task.
    // The risk and required actions of a saved-story merge card are the
    // saved revision's facts. A copy is handed on for the home to hold
    // against the story, which leaves out one that repeats it exactly and
    // refuses one that differs (INF-3060: three repeats refused in a day;
    // the captain's "we should not take any guesses here"). A body is
    // refused here as before: the story's body carries media names the home
    // mints as it shows the card, so no copy could match it.
    // A story note with no action is allowed where contribution notes are.
    const note = options.contributionNotes === true && actions.length === 0;
    const refused = savedStoryRefusedFields(params, note);
    if ((!merges && !note) || refused.length) throw new Error(savedStoryRefusal(refused));
    const copies = savedStoryCopies(params);
    const id = parseStableCardId(params.id);
    const shown = await options.onCard({
      title: cardTitle(params),
      body: "",
      presentationRevision: params.presentation,
      actions: actions.map(emittedAction),
      ...(id ? { id } : {}),
      ...(params.reply?.trim() ? { reply: params.reply.trim() } : {}),
      ...(params.reply?.trim() && params.interim === true ? { interim: true } : {}),
      ...(params.holds_place ? { holdsPlace: true } : {}),
      ...(params.answering ? { answering: true } : {}),
      ...(params.width ? { width: params.width } : {}),
      ...(params.since_seen?.trim() ? { sinceSeen: params.since_seen.trim() } : {}),
      ...threadWriteFacts(params),
      ...copies.facts,
    });
    const dropped = copies.names.length
      ? `The ${copies.names.join(", ")} you passed repeats the saved revision exactly, so the copy was left out.`
      : "";
    if (typeof shown === "object" && "line" in shown)
      return [
        `Card shown from presentation ${params.presentation} (${shown.shown}).`,
        shown.line,
        dropped,
      ]
        .filter(Boolean)
        .join(" ");
    if (typeof shown === "object")
      return [mutationReceipt(shown), dropped].filter(Boolean).join(" ");
    const said = `Card shown from presentation ${params.presentation}${shown ? ` (${shown})` : ""}`;
    return dropped ? `${said}. ${dropped}` : said;
  }
  // The first mate answers in a thread without sending the card again
  // (INF-6128): with a body required, the placeholder it sent beside its
  // answer replaced the card's own body. Left out, only the line is written.
  if (
    options.firstmate &&
    (params.signs_off === true || params.settles !== undefined || params.puts_off !== undefined) &&
    params.body !== undefined
  ) {
    throw new Error(FIRSTMATE_SIGN_OFF_BODY_REFUSAL);
  }
  if (options.firstmate && params.body === undefined && params.body_file === undefined) {
    const reach = replyAloneReachRefusal(params);
    if (reach) throw new Error(reach);
    const text = params.reply?.trim();
    const cardId = params.id?.trim();
    if (!text || !cardId || !options.onReplyAlone) throw new Error(REPLY_ALONE_REFUSAL);
    const related = relatedOf(params.related);
    return await options.onReplyAlone({
      cardId,
      text,
      ...(params.answers_message !== undefined ? { answersMessage: params.answers_message } : {}),
      ...(params.operation_id?.trim() ? { operationId: params.operation_id.trim() } : {}),
      ...(params.signs_off === true ? { signsOff: true } : {}),
      ...(params.settles !== undefined ? { settles: params.settles } : {}),
      ...(params.puts_off !== undefined ? { putsOff: putOffUntil(params.puts_off) } : {}),
      ...((params.settles !== undefined || params.puts_off !== undefined) && params.interim === true
        ? { interim: true }
        : {}),
      ...(params.task_id?.trim() ? { taskId: params.task_id.trim() } : {}),
      ...(related.length > 0 ? { relatedTaskIds: related } : {}),
      ...(params.answering ? { answering: true } : {}),
    });
  }
  const title = cardTitle(params);
  if ((params.body !== undefined) === (params.body_file !== undefined)) {
    // INF-961: a merge card given neither may have meant its saved story.
    const story =
      !options.firstmate &&
      params.body === undefined &&
      (params.actions ?? []).some((action) => action.effect?.kind === "merge");
    throw new Error(
      `Card refused: give exactly one of body or body_file.${story ? ` A saved-story merge card gives presentation: the newest revision ${appTool("prepare_change")} returned at the committed version. Publish it with ${appTool("open_change")} before the card, except on local-only work, which skips publication. After a push the host republishes the published story; a story whose words changed needs a new revision.` : ""}`,
    );
  }
  if (options.firstmate && params.body_file !== undefined) {
    throw new Error("Card refused: the first mate's cards use inline body, not body_file.");
  }
  refuseMissingFollows(params.actions ?? []);
  const sourceBody =
    params.body_file !== undefined
      ? await readCardBodyFile(params.body_file, options.cardBodiesDir)
      : (params.body as string);
  if (sourceBody.length > MAX_CARD_BODY_LENGTH) {
    throw new Error(
      `Card body too large: ${servedNumber(sourceBody.length)} characters, over the ${servedNumber(MAX_CARD_BODY_LENGTH)}-character (64 KB) limit; emit a smaller card.`,
    );
  }
  // Measured as the window will receive it, against the window's own limit (INF-3887).
  const tooLarge = cardSizeRefusal(sourceBody);
  if (tooLarge) throw new Error(tooLarge);
  const id = parseStableCardId(params.id);
  const firstmate = options.firstmate === true;
  // A crewmate's merge card carries its risk, and no other card does
  // (docs/card-authoring.md "The risk chart"): the merge card of its own
  // change always, and one of another pull request when it chooses. The
  // Firstmate's schema has no risk to give.
  const mergeEffects = (params.actions ?? []).flatMap((action) =>
    action.effect?.kind === "merge" ? [action.effect] : [],
  );
  const merges = mergeEffects.some((effect) => !effect.review);
  let riskDeclaration: RiskDeclaration | undefined;
  if (!firstmate && params.risk !== undefined) {
    if (mergeEffects.length === 0) {
      throw new CardRefusedError(
        `Card refused: ${RISK_ELSEWHERE_REFUSAL}`,
        "shape",
        RISK_ELSEWHERE_REFUSAL,
      );
    }
    riskDeclaration = riskDeclarationOf(params.risk);
  } else if (!firstmate && merges) {
    throw new CardRefusedError(
      `Card refused: ${RISK_MISSING_REFUSAL}`,
      "shape",
      RISK_MISSING_REFUSAL,
    );
  }
  const live = cardReadsOf(params.reads, params.sql);
  // A first mate card names files from the evidence folders of the tasks it
  // names (docs/live-prototype-security.md, "Who may declare").
  const folders = firstmate
    ? (options.folders?.(
        relatedOf([...(params.task_id ? [params.task_id] : []), ...(params.related ?? [])]),
      ) ?? { tasks: [] })
    : undefined;
  // Pictures are markup (card pictures, phase 2): every <img> naming a
  // working-copy path is verified, copied under the task and rewritten
  // before the lint reads the card, so the lint never sees a path.
  const { body, pictures } = await verifyCardImages(sourceBody, folders ?? options.pictures);
  // Files for the captain are kept where the crewmate runs; the card holds their references.
  const files = folders
    ? await keepFirstmateCardFiles(params.files ?? [], folders)
    : await keepCardFiles(params.files ?? [], options.files);
  const planParts =
    firstmate || params.parts === undefined ? undefined : parsePlanParts(params.parts);
  if (planParts && !Array.isArray(planParts))
    throw new CardRefusedError(`Card refused: ${planParts.refused}`, "shape", planParts.refused);
  const card: DeclaredCard = {
    title,
    body,
    ...(pictures.length ? { pictures } : {}),
    ...(files.length ? { files } : {}),
    ...live,
    actions: (options.browserButton || firstmate
      ? (params.actions ?? [])
      : withoutBrowserActions(params.actions ?? [])
    ).map(emittedAction),
    ...(id ? { id } : {}),
    ...(params.width ? { width: params.width } : {}),
    ...(params.holds_place ? { holdsPlace: true } : {}),
    ...(params.reply?.trim() ? { reply: params.reply.trim() } : {}),
    ...(params.reply?.trim() && params.interim === true ? { interim: true } : {}),
    // Only the schema of a crewmate whose task has a browser offers them.
    ...(options.browserButton && params.browser_button !== undefined
      ? { browserButton: params.browser_button }
      : {}),
    ...(params.validation_request ? { validationDecision: params.validation_request } : {}),
    ...(params.allows ? { allows: params.allows } : {}),
    ...(!firstmate && params.standing ? { standing: params.standing } : {}),
    ...(!firstmate && params.since_seen?.trim() ? { sinceSeen: params.since_seen.trim() } : {}),
    ...(options.browserButton && params.browser_handoff !== undefined
      ? {
          browserHandoff: {
            site: params.browser_handoff.site,
            reason: params.browser_handoff.reason,
            after: params.browser_handoff.after,
            ...(params.browser_handoff.saved_failed === true ? { savedFailed: true as const } : {}),
            ...(params.browser_sign_in === true ? { signIn: true as const } : {}),
          },
        }
      : {}),
    ...(options.browserButton && params.browser_page !== undefined
      ? { browserPage: params.browser_page }
      : {}),
    ...(riskDeclaration ? { riskDeclaration } : {}),
    ...(params.required_actions !== undefined
      ? {
          requiredActions: parseWithZodRefusal(
            declaredRequiredActionsSchema,
            params.required_actions,
            { prefix: "required_actions", lead: "Card refused" },
          ),
        }
      : {}),
    ...(!firstmate && stepsNowOf(params.required_actions).length
      ? { stepsNow: stepsNowOf(params.required_actions) }
      : {}),
    ...(planParts ? { planParts } : {}),
    ...(params.asking ? { asking: true } : {}),
    ...(params.design_only ? { designOnly: true } : {}),
    ...(params.continues ? { continues: true } : {}),
    ...(params.answering ? { answering: true } : {}),
    ...(params.asks_again?.card.trim() && params.asks_again.why.trim()
      ? { asksAgain: { card: params.asks_again.card.trim(), why: params.asks_again.why.trim() } }
      : {}),
    // The attribution and attach-first fields exist only in the Firstmate's schema; a
    // crewmate's runtime never passes them.
    ...(firstmate && params.task_id?.trim() ? { taskId: params.task_id.trim() } : {}),
    ...(firstmate && params.review_task_id?.trim()
      ? { reviewTaskId: params.review_task_id.trim() }
      : {}),
    ...(firstmate && relatedOf(params.related).length > 0
      ? { relatedTaskIds: relatedOf(params.related) }
      : {}),
    ...threadWriteFacts(params),
  };
  const shown = await options.onCard(card);
  // A write on someone else's card answers what the host saved, typed.
  if (typeof shown === "object" && "line" in shown)
    return `Card shown: ${title} (${shown.shown}). ${shown.line}`;
  if (typeof shown === "object") return mutationReceipt(shown);
  return typeof shown === "string" && shown
    ? `Card shown: ${title} (${shown})`
    : `Card shown: ${title}`;
}

function relatedOf(refs: string[] | undefined): string[] {
  return [...new Set((refs ?? []).map((ref) => ref.trim()).filter(Boolean))];
}

function crewmateEmitCard(
  delegate: CrewmateToolDelegate,
  onCard: NonNullable<CrewmateToolDelegate["onCard"]>,
  browserButton: boolean,
  schema: CardFieldsSchema,
): (params: EmitCardParams & { title: string }, signal?: AbortSignal) => Promise<ToolOutput> {
  const pictures = cardPictureRoot(delegate);
  const files = cardFileRoot(delegate);
  return async (params, signal) => {
    try {
      return {
        text: await emitCard(params, {
          ...(files ? { files } : {}),
          onCard: (card) => callWithSignal(onCard, [card], signal),
          schema,
          cardBodiesDir: delegate.cardBodiesDir,
          contributionNotes: delegate.contributionNotes,
          browserButton,
          ...(pictures ? { pictures } : {}),
        }),
      };
    } catch (error) {
      // A refused merge card is a fact the host keeps, whichever
      // step refused it: the crewmate's report may still say it went up.
      // One whose request went out and was never answered may already be
      // up, so it is no refusal: its error tells the crewmate what to check.
      if (
        !(error instanceof OutcomeUnknownError) &&
        (params.actions ?? []).some(
          (action) => action.effect?.kind === "settle" || action.effect?.kind === "merge",
        )
      ) {
        delegate.onCardRefused?.({ title: params.title, ...cardRefusalOf(error) });
      }
      throw error;
    }
  };
}

/**
 * The crewmate's emit_card, one entry of the crewmate tool spec: the
 * contract plus the merge card, and no task_id or related. A
 * crewmate whose task has its own browser gets `browser_button` beside the
 * rest; every other crewmate's schema stays as it was.
 */
export const EMIT_CARD_TOOL: CrewmateTool<
  typeof EMIT_CARD_TOOL_NAME,
  typeof crewmateBrowserCardParams
> = {
  name: EMIT_CARD_TOOL_NAME,
  label: "Emit card",
  description: CREWMATE_EMIT_CARD_DESCRIPTION,
  // Everything the tool can take; each crewmate's bound schema is its own.
  parameters: crewmateBrowserCardParams,
  bind: (delegate) => {
    const onCard = delegate.onCard;
    if (!onCard) return undefined;
    const browserButton = delegate.browser !== undefined;
    // The narrower schema is the same one less its optional field: a
    // call it validates is one the wider type describes.
    const parameters = (
      browserButton ? crewmateBrowserCardParams : crewmateCardParams
    ) as typeof crewmateBrowserCardParams;
    return boundTool({
      name: EMIT_CARD_TOOL_NAME,
      label: "Emit card",
      description: CREWMATE_EMIT_CARD_DESCRIPTION,
      parameters,
      run: crewmateEmitCard(delegate, onCard, browserButton, parameters),
      refusalHints: EMIT_CARD_REFUSAL_HINTS,
    });
  },
};

/**
 * The emit_card tool for one role: the crewmate's (the default) reads the
 * contract plus the merge card and never sees task_id or related;
 * the Firstmate's reads the contract plus attach-first and carries both.
 */
export function createEmitCardTool(
  onCard: OnCardEmitted,
  lint?: CardLint,
  options: {
    role?: EmitCardRole;
    pictures?: CardPictureRoot;
    /** The first mate's: where a card's files come from (`FirstmateCardFolders`). */
    folders?: (refs: string[]) => FirstmateCardFolders;
    cardBodiesDir?: string;
    /** The first mate's reply alone, which writes a line and no card, so no lint reads it. */
    onReplyAlone?: OnReplyAlone;
  } = {},
) {
  const firstmate = options.role === "firstmate";
  const parameters = firstmate
    ? Type.Object({ ...sharedCardParams, ...firstmateCardParams })
    : crewmateCardParams;
  return boundTool({
    name: EMIT_CARD_TOOL_NAME,
    label: "Emit card",
    description: firstmate ? FIRSTMATE_EMIT_CARD_TOOL_DESCRIPTION : EMIT_CARD_TOOL_DESCRIPTION,
    parameters,
    run: async (params) => {
      const text = await emitCard(params as EmitCardParams, {
        // No host words these buttons, so every action carries its own
        // before the lint reads the card.
        onCard: (declared) => {
          const card: EmittedCard = { ...declared, actions: labeledActions(declared.actions) };
          const refusal = lint?.(card);
          if (refusal) {
            throw new Error(`Card refused: ${refusal}`);
          }
          return onCard(card);
        },
        schema: parameters,
        firstmate,
        cardBodiesDir: options.cardBodiesDir,
        ...(firstmate && options.onReplyAlone ? { onReplyAlone: options.onReplyAlone } : {}),
        ...(options.pictures ? { pictures: options.pictures } : {}),
        ...(firstmate && options.folders ? { folders: options.folders } : {}),
      });
      return { text };
    },
    refusalHints: EMIT_CARD_REFUSAL_HINTS,
  });
}

/** close_card, shared by the Firstmate and every crewmate on both runtimes. */
export const CLOSE_CARD_TOOL = crewmateTool({
  name: CLOSE_CARD_TOOL_NAME,
  label: "Close card",
  description: closeCardToolDescription(),
  parameters: Type.Object({
    card_id: Type.String(),
    reason: Type.Optional(
      Type.String({
        description:
          "Why you ended it, in one plain line; a seen card stays up, marked ended, with it",
      }),
    ),
  }),
  bind: ({ onCloseCard }) =>
    onCloseCard &&
    (async (params, signal) => ({
      text: await callWithSignal(
        onCloseCard,
        [
          {
            cardId: params.card_id,
            ...(params.reason !== undefined ? { reason: params.reason } : {}),
          },
        ],
        signal,
      ),
    })),
});

export function createCloseCardTool(onClose: OnCardClosed) {
  return bindTool(CLOSE_CARD_TOOL, { onCloseCard: onClose });
}
