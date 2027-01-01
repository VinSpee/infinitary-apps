import { BATCH_CHECK } from "@shared/batches";
import { mergeEffectOf } from "@shared/cardActionEffects";
import { MERGE_HELD_MARK, takesTaskFacts } from "@shared/cardStanding";
import {
  type Card,
  passesHold,
  SETTLE_FACT_VALUE_CLASS,
  SETTLE_FACTS_OPEN,
  SETTLE_LEVELS,
  type SettleFact,
  type SettleLevel,
  splitSettleFacts,
  type TaskFactsPart,
  taskFactsPartOf,
  withMergeClosesLine,
} from "@shared/cards";
import type { ChangeReceipt, ChangeRecord } from "@shared/change";
import {
  CHECKS_ABSENT_WORDS,
  CHECKS_UNREADABLE_WORDS,
  checkQueuedWords,
  checkSnapshotCardSaid,
  checkSnapshotState,
  currentCheckSummary,
  currentCheckTally,
  ownChecks,
} from "@shared/checkSnapshot";
import {
  checksDurationSaid,
  checksFinishedAgoSaid,
  checksRestSaid,
  checksSpanOf,
  queuedInCiForSaid,
  runningForSaid,
} from "@shared/checksSpan";
import { type FactDotState, factDotSvg } from "@shared/factDot";
import { FACT_GAP } from "@shared/factGap";
import { sameRequestLink } from "@shared/forge";
import { changePageUrl } from "@shared/forgeKinds";
import { overrideCellSaid, overrideRestSaid, standingOverride } from "@shared/holds";
import * as m from "@shared/i18n/messages.generated";
import {
  cardWordsMark,
  type Said,
  type SaidSentence,
  said,
  saidMark,
  saidPart,
  saidSentence,
  saidTitle,
  saidWords,
} from "@shared/i18n/said";
import { HELD_LINE, heldMerges, mergeActionsOf } from "@shared/mergeHeld";
import type { ProjectFileChange, ProjectSettingChange } from "@shared/projectFiles";
import { codeOwnerHandles, offersReviewDraft, reviewWho } from "@shared/pullReview";
import { opensPullRequest, type RepoDelivery, reviewGateOn } from "@shared/repos";
import {
  BATCH_CHECK_SAID,
  CHECK_SAID,
  CHECK_WORDS,
  CHECKS_NOT_READ_SAID,
  CHECKS_NOT_READ_WORDS,
  changeLinesSaid,
  changeLinesShortWords,
  DEFAULT_WORKSPACE_WORD,
  MERGE_ANYWAY_SAID,
  MERGE_ANYWAY_WORDS,
  MERGE_NOT_NOW_SAID,
  MERGE_WITHOUT_APPROVAL_SAID,
  MERGE_WITHOUT_APPROVAL_WORDS,
  REVIEW_CAREFULLY_SAID,
  RUN_WATCH_SAID,
  rigorReferenceSaid,
} from "@shared/vocabulary";
import { changeCountFrom } from "../batches/countFrom";
import { recordSections } from "../forge/recordSections";
import type { EmittedCardInput } from "../session/tools";
import { currentChange, currentReceipt, mergingClose } from "../storage/changeProjection";
import type { RunWatch, TaskDelivery, TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";
import { ChangeBase } from "./changeBase";
import { checkVerdicts } from "./checkVerdicts";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { draftApprovalWords, draftNamesChanges, draftOnlyWords } from "./draftApprovalWords";
import { currentHandoff } from "./draftHandoff";
import { LineReadings, type LinesAsked, type Sharing } from "./lineReadings";
import { ownChangeLines } from "./ownChangeLines";
import { offeredDraftReview, offeredPullReview, owedProjectReview } from "./pullReviews";
import { batchCheck } from "./settleBatchCheck";
import { FOLLOWUPS, followupNotice } from "./settleFollowups";
import { projectFilesLine } from "./settleProjectFiles";
import { drawReviewState } from "./settleReviewState";
import { type TheirChange, type TheirStory, theirChangeOf } from "./theirChange";

/**
 * What a settle card carries from the record rather than its author's words
 * (contract v2.0, captain ruling D4; the fact strip at v2.7): the facts the
 * host holds about its task - project, crewmate model, posture, PR link, CI
 * state - with the app's line saying whether its merge closes the task
 * (INF-2490), the words its merge reads now (INF-23), and Merge anyway
 * beside the merge while the host offers it (INF-1137 friction 6). The card
 * stack applies them when a card is emitted and again whenever the task's
 * record changes; they never come from an agent.
 */

/** What the facts are read from: the task's record and the stack, never the card's words. */
export type SettleFactsReading = {
  /** The task's fact strip now, as much of it as the card carries (`taskFactsPartOf`). */
  facts: (part: TaskFactsPart) => string | undefined;
  /** Whether something besides this card keeps the task open past its merge (INF-2525). */
  othersOpen: () => boolean;
  /** The words a settle card's merge reads now, when the host names it; undefined leaves it. */
  mergeLabel?: (card: Card) => string | undefined;
  sendOnlyRound?: (card: Card) => string | null | undefined;
  mergeAnyway?: (card: Card) => string | undefined;
  mergeWithoutApproval?: (card: Card) => string | undefined;
  /**
   * Why a merge card no longer shows its task's current change (`MergeBehind`): null while it
   * shows it, undefined when the card has no offer to compare.
   */
  behind?: (card: Card) => MergeBehind | null | undefined;
  /** The rows of work filed under the task's name now (`SettleFacts.followupNotice`). */
  followups?: () => string | undefined;
  /** Whether the app merges the task's own change from this card (`StoryNoteReads.mergesAlone`). */
  mergesAlone?: (card: Card) => boolean;
  /** The titles of the review's questions about the task still waiting on the captain. */
  reviewQuestions?: () => readonly string[];
};

/**
 * Why an open merge card no longer shows its task's current change
 * (INF-4031): the one fact its click and its drawing both read
 * (`CardActions.mergeBehind`). A push since the card went up, or another of
 * the task's pull requests current now, refuses its click, so the card holds
 * its Merge until it is redrawn; a newer story at the same version keeps the
 * click (INF-3623) and only asks for the redraw.
 */
export type MergeBehind = {
  /**
   * `earlier`: an earlier version of Infinitary saved the card's offer
   * without where its change lives, so its click approves nothing until the
   * card is shown again, though the change itself did not move.
   * `unpushed`: the task's working copy holds commits newer than the card's
   * version that were never pushed (INF-7438), so a merge would leave them out.
   * `committed`: a local-only change's working copy is at a newer commit
   * than the card's version (#483), which no push ever names.
   */
  why: "conflict" | "pushed" | "other" | "earlier" | "unpushed" | "committed" | "story";
  conflict?: { into: string; files: string[] };
  /** The version the card showed. */
  shown?: string;
  /** The change's version now, when the record names one. */
  current?: string;
  /** The newest story revision of the change, which a redraw would show. */
  newest?: number;
  /** Where that revision's publication stands, which a redraw on a hosted project waits for. */
  published?: string;
};

/** Whether a reason refuses the card's click, and so holds its Merge. */
export function holdsMerge(behind: MergeBehind | null | undefined): behind is MergeBehind {
  return behind != null && behind.why !== "story";
}

export function localConflictFills(conflict: { into: string; files: string[] }) {
  return { branch: conflict.into, files: conflict.files.join(", ") };
}

/** The held line itself, keeping the merges it took off. */
export function heldLine(
  why: Exclude<MergeBehind["why"], "story">,
  merges: Card["actions"],
  conflict?: MergeBehind["conflict"],
): string {
  const kept = escapeCardText(JSON.stringify(merges));
  const words = conflict
    ? said("mergeLocalConflict", localConflictFills(conflict))
    : said(
        why === "pushed"
          ? "mergeHeldPushed"
          : why === "earlier"
            ? "mergeHeldEarlier"
            : why === "unpushed"
              ? "mergeHeldUnpushed"
              : why === "committed"
                ? "mergeHeldCommitted"
                : "mergeHeldOther",
      );
  return `<p class="inf-panel" ${MERGE_HELD_MARK}="${kept}">${saidMark(words, "strong")}</p>`;
}

/**
 * The line a merge card carries while the review's questions about its task
 * wait on the captain (INF-5396's audit, finding 2): each question by its
 * title, since the merge waits for their answers.
 */
const REVIEW_QUESTIONS_LINE = /<div class="inf-panel" data-merge-waits[^>]*>[\s\S]*?<\/ul><\/div>/;

function reviewQuestionsLine(titles: readonly string[]): string {
  if (titles.length === 0) return "";
  const items = titles.map((title) => `<li>${escapeCardText(title)}</li>`).join("");
  return `<div class="inf-panel" data-merge-waits style="margin-bottom: var(--space-3)">${saidMark(said("mergeWaitsForReview"), "p")}<ul>${items}</ul></div>`;
}

/**
 * A card's body as its author wrote it: without the fact strip, the
 * follow-up rows, the held line and the review-questions line, which the
 * host draws on the card and keeps current itself.
 */
export function authorWrittenBody(body: string): string {
  return (splitSettleFacts(body)?.body ?? body)
    .replace(FOLLOWUPS, "")
    .replace(HELD_LINE, "")
    .replace(REVIEW_QUESTIONS_LINE, "");
}

/** The merges the host draws beside a card's own, each passing one hold on the click. */
const BESIDE_MERGE = {
  mergeAnyway: {
    label: MERGE_ANYWAY_WORDS,
    marks: { passes: "checks" },
    is: (action: Card["actions"][number]) => action.passes === "checks",
  },
  mergeWithoutApproval: {
    label: MERGE_WITHOUT_APPROVAL_WORDS,
    marks: { withoutApproval: true },
    is: (action: Card["actions"][number]) => action.withoutApproval === true,
  },
} as const;

/**
 * A card with the facts the record holds now: its strip replaced in place, its merge relabeled,
 * and Merge anyway standing beside the merge or gone. The same card back when nothing moved.
 */
export function settleCardFacts(card: Card, read: SettleFactsReading): Card {
  // The follow-up rows follow the record like the strip (INF-4031), and go when none is open. A
  // card that went up with none gains them, since what a change leaves open is filed only after:
  // one with any merge or a Send for review, and one the app merges alone for its task's change.
  const takesFacts = takesTaskFacts(card);
  const alone = read.mergesAlone?.(card) === true;
  if (read.followups && (takesFacts || alone)) {
    const carried = FOLLOWUPS.test(card.body);
    const offers = mergeActionsOf(card).length > 0 || card.actions.some((a) => a.sendDraft);
    if (carried || offers || alone) {
      const rows = read.followups() ?? "";
      const body = carried ? card.body.replace(FOLLOWUPS, () => rows) : `${card.body}${rows}`;
      if (body !== card.body) card = { ...card, body };
    }
  }
  if (!takesFacts) return card;
  // The merge of the task's current change, whose words the checks draw.
  const merges = (action: Card["actions"][number]) => {
    const merge = mergeEffectOf(action);
    return merge !== undefined && !merge.review && !passesHold(action);
  };
  // A card behind its change holds its Merge (INF-4031): the click would
  // only be refused, so no such button is left, and one line says why. A
  // card current again gets back the merge the line kept; a line on a card
  // with no offer to compare is dropped and brings nothing back.
  const line = HELD_LINE.test(card.body);
  const behind =
    line || card.actions.some((a) => merges(a) || a.sendDraft) ? read.behind?.(card) : undefined;
  if (line && read.behind && !holdsMerge(behind)) {
    const ids = new Set(card.actions.map((action) => action.id));
    const back = behind === undefined ? [] : (heldMerges(card.body) ?? []);
    card = {
      ...card,
      body: card.body.replace(HELD_LINE, ""),
      actions: [...back.filter((action) => !ids.has(action.id)), ...card.actions],
    };
  } else if (line && holdsMerge(behind)) {
    // The line follows its reason while it holds (INF-8206's review): a
    // card held for unpushed commits says a newer version was pushed once
    // the push lands, never that the commits still need pushing.
    const why = behind.why === "story" ? "pushed" : behind.why;
    const body = card.body.replace(HELD_LINE, () =>
      heldLine(why, heldMerges(card.body) ?? [], behind.conflict),
    );
    if (body !== card.body) card = { ...card, body };
  } else if (holdsMerge(behind) && card.actions.some(merges)) {
    const taken = card.actions.filter(merges);
    card = {
      ...card,
      body: line
        ? card.body
        : `${heldLine(behind.why === "story" ? "pushed" : behind.why, taken, behind.conflict)}${card.body}`,
      actions: card.actions.filter((action) => !merges(action) && !passesHold(action)),
    };
  }
  // The review's open questions follow the record like the strip: a merge
  // card names each while it waits on the captain, and drops the line once
  // they are answered.
  const offersMerge = mergeActionsOf(card).length > 0;
  if (read.reviewQuestions && (offersMerge || REVIEW_QUESTIONS_LINE.test(card.body))) {
    const titles = offersMerge ? read.reviewQuestions() : [];
    const line = reviewQuestionsLine(titles);
    const rest = card.body.replace(REVIEW_QUESTIONS_LINE, "");
    const body = `${line}${rest}`;
    if (body !== card.body) card = { ...card, body };
  }
  const relabeled = (card: Card): Card => {
    const label = read.mergeLabel?.(card);
    if (!label || !card.actions.some((action) => merges(action) && action.label !== label))
      return card;
    return {
      ...card,
      actions: card.actions.map((action) => (merges(action) ? { ...action, label } : action)),
    };
  };
  // Merge anyway and Merge without an approval follow the record like the
  // merge's words: each stands beside the merge while the host offers it,
  // and goes when it does not.
  const beside = (card: Card, kind: keyof typeof BESIDE_MERGE): Card => {
    const { label, marks, is } = BESIDE_MERGE[kind];
    const offered = card.actions.find(is);
    const wanted = card.actions.some(merges) ? read[kind]?.(card) : undefined;
    if (offered?.id === wanted) return card;
    const actions = card.actions.filter((action) => !is(action));
    if (!wanted) return { ...card, actions };
    const at = actions.findIndex(merges);
    const merge = actions[at];
    const action: Card["actions"][number] = {
      id: wanted,
      label,
      variant: "secondary",
      effect: (merge && mergeEffectOf(merge)) ?? { kind: "merge", after: "close" },
      ...marks,
    };
    return {
      ...card,
      actions: [...actions.slice(0, at), action, ...actions.slice(at)],
    };
  };
  const buttons = (card: Card): Card => beside(beside(card, "mergeAnyway"), "mergeWithoutApproval");
  // Never relabel a merge as a send. Even a stale window must submit a different action ID.
  const sending = card.actions.find((a) => a.sendDraft);
  if ((sending || card.actions.some(merges)) && read.sendOnlyRound) {
    const round = read.sendOnlyRound(card);
    if (round === null || (sending && sending.sendDraft !== round))
      card = {
        ...card,
        body: saidMark(said("draftOnlyOfferEnded"), "p") + card.body,
        actions: card.actions.filter((a) => !merges(a) && !passesHold(a) && !a.sendDraft),
      };
    else if (round && !sending)
      card = {
        ...card,
        actions: card.actions
          .filter((a) => !passesHold(a))
          .map((a) =>
            merges(a)
              ? {
                  id: `send-draft-${round}`,
                  label: m.draftOnlyButton(),
                  default: true,
                  sendDraft: round,
                }
              : a,
          ),
      };
  }
  const facts = withMergeClosesLine(
    read.facts(taskFactsPartOf(card)),
    card.actions,
    read.othersOpen(),
  );
  const split = facts ? splitSettleFacts(card.body) : undefined;
  if (!facts || !split) return buttons(relabeled(card));
  const body = split.body.slice(0, split.at) + facts + split.body.slice(split.at);
  return buttons(relabeled(body === card.body ? card : { ...card, body }));
}

/**
 * An emitted card on a task with the facts the host holds about it, on add
 * and on every in-place revision, so no prompt asks an agent to write them.
 * So does the story note of a task that merges on its own (INF-1219). Every
 * merge card's strip ends with the app's line saying whether its click
 * closes the task (INF-2490). A merge card also says what the crew filed
 * under the task's name (captain, 2026-09-14): deciding whether to land is
 * the one moment those follow-ups bear on the captain's choice, so they are
 * named here rather than met later as a refusal.
 */
export function emittedSettleFacts(
  input: EmittedCardInput,
  read: Pick<SettleFactsReading, "facts" | "othersOpen"> & {
    followups: () => string | undefined;
  },
): EmittedCardInput {
  const facts = takesTaskFacts(input) ? read.facts(taskFactsPartOf(input)) : undefined;
  const strip = withMergeClosesLine(facts, input.actions, read.othersOpen());
  let next = strip ? { ...input, body: `${input.body}${strip}` } : input;
  if (next.actions.some((action) => mergeEffectOf(action))) {
    const notice = read.followups();
    if (notice) next = { ...next, body: `${next.body}${notice}` };
  }
  return next;
}

/** One 10px state dot, the one drawing every fact strip shares (`@shared/factDot`). */
const statusDot = factDotSvg;

/**
 * The change a card's fact strip describes (issue #619): derived from its
 * completion offer or its merge action's review id. When absent or matching the
 * task's current change, the strip reads the task's current delivery slot;
 * otherwise it reads that pull request's own `ChangeRecord`.
 */
export type SettleFactsTarget = {
  prNumber?: number;
  repoId?: string;
  branch?: string;
  headSha?: string;
  reviewId?: string;
  prUrl?: string;
};

/** Extract the strip target from a card's offer or merge review effect. */
export function settleFactsTargetOf(
  card: Pick<Card, "actions"> & { id?: string; offerId?: string },
  record: TaskRecord | undefined,
): SettleFactsTarget | undefined {
  const delivery = record?.delivery;
  const offer =
    card.id && card.offerId
      ? delivery?.completionOffers?.find(
          (entry) => entry.cardId === card.id && entry.offerId === card.offerId,
        )
      : undefined;
  const reviewId = card.actions.map(mergeEffectOf).find((effect) => effect?.review)?.review;
  if (!offer && !reviewId) return undefined;
  const review = reviewId
    ? delivery?.checkTarget?.id === reviewId
      ? delivery.checkTarget
      : delivery?.mergeReviews?.find((entry) => entry.id === reviewId)
    : undefined;
  const prNumber = offer ? (offer.shownFor ?? offer.prNumber) : review?.number;
  const repoId = offer?.destination?.repoId ?? review?.repoId;
  const branch = offer?.destination?.branch ?? review?.branch;
  const headSha = offer?.headSha ?? review?.headSha;
  const prUrl = review
    ? changePageUrl(review.kind, review.host, `${review.owner}/${review.name}`, review.number)
    : undefined;
  return {
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(headSha !== undefined ? { headSha } : {}),
    ...(reviewId !== undefined ? { reviewId } : {}),
    ...(prUrl ? { prUrl } : {}),
  };
}

/** Stable cache key for a strip target within a projection pass. */
function settleFactsTargetKey(target: SettleFactsTarget | undefined): string {
  if (!target) return "";
  return `${target.prNumber ?? ""}\0${target.repoId ?? ""}\0${target.branch ?? ""}\0${target.headSha ?? ""}\0${target.reviewId ?? ""}`;
}

/** Per-pass symbol map so open cards for different targets cache strips separately. */
export function settleFactsOwners(): (
  part: TaskFactsPart,
  target: SettleFactsTarget | undefined,
) => symbol {
  const owners = new Map<string, symbol>();
  return (part, target) => {
    const key = `${part}:${settleFactsTargetKey(target)}`;
    let owner = owners.get(key);
    if (!owner) {
      owner = Symbol(`settle facts ${key}`);
      owners.set(key, owner);
    }
    return owner;
  };
}

/** What the fact strip reads of the supervisor beyond its options. */
export type SettleFactsHost = {
  now(): number;
  taskDelivery(taskId: string): RepoDelivery | undefined;
  reviewOpen(taskId: string): boolean;
  /** Draws the open strips again, once something the record does not keep was read. */
  redraw?(): void;
};

/**
 * The facts a settle card's task writes on the card: its fact strip, read
 * from the record and kept current as the record changes, and the work the
 * crew filed under its name.
 */
export class SettleFacts {
  private readonly lineReadings = new LineReadings((taskId, sharing) =>
    this.takeChangeLines(taskId, sharing),
  );
  /** The version each task's lines were last read at, counted or not (`takeChangeLines`). */
  private readonly linesTried = new Map<string, string | undefined>();
  private readonly base: ChangeBase;

  constructor(
    private readonly options: CrewSupervisorOptions,
    private readonly host: SettleFactsHost,
  ) {
    this.base = new ChangeBase(
      () => this.host.now(),
      () => this.host.redraw?.(),
      this.options.hostDefaultBranch,
    );
  }

  /**
   * What the host knows about a settle card's task and writes on the card
   * itself (contract v2.0, captain ruling D4; the fact strip of v2.7,
   * rebuilt as a status line by INF-3709's plan): the facts the host holds
   * at emit time, so the crewmate's completion card and any Firstmate
   * settle card need not repeat them and cannot get them wrong. The strip
   * is at most two parts, each the card's full width:
   *
   * - The status line: one item per state the task has - its checks, each
   *   requested run the app watches, the batch check, a review, the
   *   captain's override - each a state mark and its words on one line,
   *   sorted failing, warning, running or waiting, passed (`SETTLE_LEVELS`);
   *   and at the line's far end the reference in quiet mono: the project,
   *   the change as a link, its lines, and the rigor level when it is not
   *   Default. Counts, durations, read times and a review's risk ride each
   *   state's `title`, shown on rest; a state with such words is a Tab stop
   *   whose focus shows them on a line under the states.
   * - What needs the captain: the batch's own words under a batch check
   *   that failed or holds, why the checks could not be read, and a row
   *   per failed check (`checkVerdicts`).
   *
   * The model and the computer are not here: the card's top line draws
   * both. A Review finding card's strip (`part` reference) keeps the
   * reference alone, with no states and nothing under the line
   * (`taskFactsPartOf`). Returns an HTML fragment, or undefined when the
   * task is unknown.
   */
  strip(
    taskId: string,
    part: TaskFactsPart = "whole",
    target?: SettleFactsTarget,
  ): string | undefined {
    const record = this.options.tasks.get(taskId);
    if (!record) return undefined;
    const repo = record.repoId ? this.options.repos.get(record.repoId) : undefined;
    const delivery = this.host.taskDelivery(taskId) ?? "local-only";
    const now = this.host.now();
    const scoped = target ? this.resolveNonCurrentTarget(record, target) : undefined;
    const factsDelivery = scoped ? scoped.delivery : record.delivery;
    const states: { level: SettleLevel; html: string }[] = [];
    const needs: string[] = [];
    // Each state names its fact in `data-fact`, so a reader finds a fact by
    // what it is, never by its label's words. Its words on rest are its
    // `title`, and the same words on a line the keyboard's focus shows: a
    // state whose value holds a link rides that link's focus.
    const state = (
      fact: SettleFact,
      dot: FactDotState,
      /** Words, or a fact each window words in its own language. */
      label: string | Said | undefined,
      value: string,
      /** Words, or a sentence of facts each window words in its own language. */
      rest?: string | SaidSentence,
      /** More attributes for the state, such as which section it counts. */
      attributes = "",
    ) => {
      const level = LEVEL_OF_DOT[dot];
      const stop = rest && !value.includes("<a ") ? ' tabindex="0"' : "";
      const restAttributes = `class="inf-foot-rest" data-rest="${fact}" aria-hidden="true"`;
      const [title, restLine] = !rest
        ? ["", ""]
        : typeof rest === "string"
          ? [
              ` title="${escapeCardText(rest)}"`,
              `<span ${restAttributes}>${escapeCardText(rest)}</span>`,
            ]
          : [saidTitle(rest), saidSentence(rest, "span", restAttributes)];
      const named = !label
        ? ""
        : `${typeof label === "string" ? `<span class="inf-foot-k">${label}</span>` : saidMark(label, "span", 'class="inf-foot-k"')} `;
      states.push({
        level,
        html: `<span class="inf-foot-state${label ? "" : " inf-foot-alone"}" data-fact="${fact}"${attributes ? ` ${attributes}` : ""} data-level="${level}"${title}${stop}>${statusDot(dot)}${named}<span class="${SETTLE_FACT_VALUE_CLASS}">${value}</span></span>${restLine}`,
      });
    };
    const ci = factsDelivery?.ci;
    // The Checks state counts and times the change's own checks; where the
    // change stands in its batch has its own Batch check state (INF-3208).
    const own = factsDelivery ? ownDelivery(factsDelivery) : undefined;
    const observed = own ? currentCheckSummary(own) : undefined;
    const ciAt = factsDelivery?.ciAt;
    if ((ci || observed) && ciAt !== undefined) {
      // In the open: the one state word, how long running checks have run
      // and how long ago finished ones finished. On rest: the counts, how
      // long they took, when they started and when the app last read them
      // (INF-587; the captain's answer 4 on INF-3709's plan). The host
      // rewrites the strip on every tick, so both ages stay current while
      // the card is up.
      const span = own ? checksSpanOf(own) : null;
      const counts = observed?.words ?? (ci ? CHECK_WORDS[ci] : CHECKS_NOT_READ_WORDS);
      const countsSaid =
        (own && currentCheckTally(own)) ?? (ci ? CHECK_SAID[ci] : CHECKS_NOT_READ_SAID);
      const dot =
        observed?.dot ??
        (ci === "green" || ci === "merged"
          ? "ok"
          : ci === "red"
            ? "failed"
            : ci === "pending"
              ? "running"
              : "idle");
      const reading =
        own?.checks && (!own.headSha || own.checks.headSha === own.headSha)
          ? own.checks
          : undefined;
      const word = reading ? checkSnapshotState(reading) : counts;
      // Running checks, and a run waiting in its CI's queue, say how long
      // they have; any other state says itself, each window wording it in
      // its own language.
      const running = span !== null && word === CHECK_WORDS.pending;
      const queued = span !== null && word === checkQueuedWords();
      const open: Said = running
        ? runningForSaid(span.startedAt, now)
        : queued
          ? queuedInCiForSaid(span.startedAt, now)
          : reading
            ? checkSnapshotCardSaid(reading)
            : countsSaid;
      const age =
        span?.finishedAt != null
          ? `<span class="inf-foot-age">${FACT_GAP}${saidMark(checksFinishedAgoSaid(span.finishedAt, now))}</span>`
          : "";
      const alone = STANDALONE_CHECK_WORDS.has(word);
      // On rest the counts and how long the checks took lead, unless the
      // words in the open already say all of it: a single check's state,
      // with no time beside it.
      const sameAsOpen = counts === word && (span === null || running || queued);
      state("checks", dot, alone ? undefined : CHECKS_LABEL_SAID, `${saidMark(open)}${age}`, [
        checksRestSaid(span, ciAt, now, sameAsOpen ? undefined : countsSaid),
      ]);
      // Why the app could not read them all, in the open under the line.
      if (observed?.problem) needs.push(why("checks", escapeCardText(observed.problem)));
    } else if (opensPullRequest(delivery)) {
      state("checks", "idle", CHECKS_LABEL_SAID, saidMark(CHECKS_NOT_READ_SAID));
    }
    // Each requested run the app watches for the version on offer, such as
    // a phone check, in a state of its own named by the run: the Checks
    // state counts only the pull request's own checks, so a long wait for a
    // machine would otherwise show nowhere.
    for (const run of factsDelivery ? watchedRuns(factsDelivery) : []) {
      state(
        "run",
        run.reading.state === "running" ? "running" : "idle",
        escapeCardText(run.name),
        runLink(
          run.reading.url,
          saidMark(
            said(RUN_WATCH_SAID[run.reading.state], {
              duration: checksDurationSaid(now - run.reading.since),
            }),
          ),
        ),
        [
          said("settleRunRest", {
            run: String(run.runId),
            head: run.reading.head.slice(0, 7),
            age: checksFinishedAgoSaid(run.reading.at, now),
          }),
        ],
      );
    }
    const batch = factsDelivery ? batchCheck(factsDelivery) : undefined;
    if (batch) {
      state("batch", batch.dot, BATCH_CHECK_SAID.label, batch.value, batch.rest);
      if (batch.why) needs.push(why("batch", batch.why));
      if (batch.history) needs.push(batch.history);
    }
    const verdicts = factsDelivery ? checkVerdicts(factsDelivery, now) : "";
    if (verdicts) needs.push(verdicts);
    // The independent review's word on a change (delivery rigor phase 2,
    // at any care since INF-1875): the verdict in the open, the head it
    // read and the risk beside CI on rest, never a hold (Q4), or where the
    // review stands while it is live; only a Careful task awaits one.
    const offered = factsDelivery?.headSha;
    // Someone else's pull request reads like the captain's own: its author's
    // Infinitary record fills the slot the crew's own review leaves empty,
    // and a missing review shows instead of hiding (docs/delivery-rigor.md,
    // "Someone else's pull request"). The record is display only.
    const their = this.theirChange(record.delivery, target?.reviewId, offered);
    drawReviewState(state, {
      review: factsDelivery,
      offered,
      their,
      open: !scoped && this.host.reviewOpen(record.id),
    });
    // A review the host requires of the pull request on offer (docs/forge.md,
    // "A review the host requires"): who it waits on or who asked for
    // changes. Its own fact, beside the crew's Review above.
    const gateOn = reviewGateOn(record.repoId ? this.options.repos.get(record.repoId) : undefined);
    const offeredReview = offeredPullReview(factsDelivery);
    const approval = offeredReview?.projectRule && !gateOn ? undefined : offeredReview;
    // The crew's review draft (docs/forge.md, "A project whose merges need a
    // review"): who the click would ask, before anyone has seen it.
    const handoff = currentHandoff(factsDelivery);
    const sendOnly = handoff?.draft;
    const draft = sendOnly || offersReviewDraft(factsDelivery);
    if (draft) {
      const kept = offeredDraftReview(factsDelivery);
      state(
        "approval",
        !sendOnly && draftNamesChanges(kept, own) ? "warn" : "idle",
        saidMark(said("settleApprovalLabel")),
        saidMark(sendOnly ? draftOnlyWords(handoff) : draftApprovalWords(kept, gateOn, own)),
      );
    } else if (approval) {
      const who = reviewWho(approval);
      // Each reviewer asked as a code owner is marked; all of them in one word.
      const owners = codeOwnerHandles(approval);
      const held =
        approval.state === "changes-requested"
          ? who
            ? saidPart("settleApprovalChangesBy", { who })
            : saidPart("settleApprovalChanges")
          : who
            ? !owners
              ? saidPart("settleApprovalWaitsOn", { who })
              : owners === who
                ? saidPart("settleApprovalWaitsOnOwners", { who })
                : saidPart("settleApprovalWaitsOnSomeOwners", { who, owners })
            : saidPart("settleApprovalNoOne");
      state(
        "approval",
        approval.state === "changes-requested" ? "warn" : "idle",
        saidMark(said("settleApprovalLabel")),
        // The button then merges at once, so the strip promises no wait.
        saidMark(
          approval.signInMaySkip ? said("settleApprovalSignInMaySkip", { state: held }) : held,
        ),
      );
    } else if (owedProjectReview(factsDelivery, gateOn)) {
      state(
        "approval",
        "idle",
        saidMark(said("settleApprovalLabel")),
        saidMark(said("settleApprovalUnread")),
      );
    }
    // The captain's standing override (docs/delivery-rigor.md, "The
    // holds"): what his words passed, with his words and how long on rest.
    // One for an earlier version passes nothing now, so it shows nothing.
    const override = standingOverride(factsDelivery, factsDelivery?.headSha);
    if (override) {
      state("override", "warn", OVERRIDE_LABEL_SAID, saidMark(overrideCellSaid(override.holds)), [
        overrideRestSaid(override),
      ]);
    }
    // A state for each section of the offered change's story that counts
    // something (docs/card-authoring.md, "The fact strip"): its runbook's
    // words in each language, saved with the story, so whoever draws the
    // strip words it in its own language and a reader that does not shows
    // the English. A section the host draws from its record, such as a
    // runbook's Live validation, counts the record as its card draws it.
    const story = this.options.tasks.delivery
      .changePresentation(taskId, scoped?.branch, scoped?.prNumber)
      ?.revisions.at(-1);
    if (story && (offered === undefined || story.head === offered)) {
      const records = recordSections(story, (id) =>
        this.options.runbooks?.cardSection(id, record.repoId ?? undefined),
      );
      for (const section of [...records, ...(story.cardSections ?? [])]) {
        if (!section.foot) continue;
        state(
          "section",
          "ok",
          saidMark(saidWords(section.foot.label)),
          saidMark(saidWords(section.foot.value)),
          section.foot.rest,
          section.id ? `data-section="${escapeCardText(section.id)}"` : "",
        );
      }
    }
    // The reference, at the line's far end: what the card is about, never
    // a state.
    const refs: string[] = [];
    const ref = (
      fact: SettleFact,
      value: string,
      /** Words, or a sentence of facts each window words in its own language. */
      title?: string | SaidSentence,
      after = "",
    ) =>
      refs.push(
        `<span data-fact="${fact}"${!title ? "" : typeof title === "string" ? ` title="${escapeCardText(title)}"` : saidTitle(title)}><span class="${SETTLE_FACT_VALUE_CLASS}">${value}</span>${after}</span>`,
      );
    ref("project", repo ? escapeCardText(repo.name) : DEFAULT_WORKSPACE_WORD);
    // The change by the forge's own label (`#N`, or the sent-up branch) and
    // its page where the host has one - never parsed back out of a link.
    const changeLabel =
      factsDelivery?.changeLabel ??
      (factsDelivery?.prNumber !== undefined ? `#${factsDelivery.prNumber}` : undefined);
    const prUrl = factsDelivery?.prUrl;
    const link = prUrl && /^https:\/\//.test(prUrl) ? escapeCardText(prUrl) : undefined;
    // A change open_change opened in another managed project names that
    // project beside its number (INF-2510).
    const targetRepo = scoped ? scoped.repoId : record.delivery?.checkTarget?.repoId;
    const elsewhere =
      targetRepo && targetRepo !== record.repoId
        ? this.options.repos.get(targetRepo)?.name
        : undefined;
    const into = this.base.of(record, repo, factsDelivery, {
      elsewhere: Boolean(targetRepo && targetRepo !== record.repoId),
      local: !opensPullRequest(delivery) && !scoped,
    });
    if (into) ref("into", saidMark(said("settleIntoBranch", { branch: into })));
    if (changeLabel || link) {
      const label = escapeCardText(
        `${elsewhere ? `${elsewhere} ` : ""}${changeLabel ?? (prUrl as string)}`,
      );
      ref(
        "change",
        link ? `<a href="${link}">${label}</a>` : label,
        undefined,
        draft
          ? `${FACT_GAP}${saidMark(said("settleChangeDraft"))}`
          : // A pull request opened before the task's delivery moved to
            // local-only: the local merge closes it (`landTaskOnce`).
            !opensPullRequest(delivery) && factsDelivery?.prNumber !== undefined
            ? `${FACT_GAP}${saidMark(said("settleChangeClosesOnMerge"))}`
            : "",
      );
    }
    // What the whole offered change adds and deletes (INF-820), read from
    // git by the host, beside the change it measures: the signed counts in
    // the open, the words on rest. Shown only while it was read at the
    // version on offer; an unread change shows nothing, never a zero.
    // Files the project marks generated are counted apart and named after
    // the written lines, so a regenerated table neither swells the count nor
    // hides.
    const lines = factsDelivery?.changeLines;
    if (lines && (offered === undefined || lines.head === offered)) {
      const made = lines.generated;
      ref(
        "lines",
        made
          ? `${changeLinesShortWords(lines.added, lines.deleted)}${FACT_GAP}${saidMark(said("settleLinesGenerated", { lines: changeLinesShortWords(made.added, made.deleted) }))}`
          : changeLinesShortWords(lines.added, lines.deleted),
        made
          ? [
              changeLinesSaid(lines.added, lines.deleted),
              FACT_GAP,
              said("settleLinesGeneratedRest", {
                lines: changeLinesSaid(made.added, made.deleted),
              }),
            ]
          : [changeLinesSaid(lines.added, lines.deleted)],
      );
    }
    // What merging changes in the repository's own rules (docs/project-files.md,
    // "On a merge card"), from the paths the same reading found.
    const filesLine =
      part === "whole" && lines?.projectFiles && (offered === undefined || lines.head === offered)
        ? this.projectFilesLine(
            record.repoId ?? undefined,
            lines.projectFiles,
            lines.projectSettings ?? [],
          )
        : "";
    if (!scoped) this.readChangeLines(record);
    // The stamped tier is the care this task actually ran at, including
    // the captain's per-task ask, not the project's standing setting; it
    // shows only when it is not Default (the captain's answer 3).
    // Someone else's pull request whose author's record covers the version on
    // offer names the care that record says it ran at, as the author's word.
    const policies = this.options.tasks.policiesOf(record);
    if (their?.record?.covers && policies?.rigor.value !== "reviewed")
      ref("care", saidMark(rigorReferenceSaid("reviewed")), [
        said("settleCareAuthorRecordRest", { handle: their.author.handle }),
      ]);
    else if (policies && policies.rigor.value !== "standard")
      ref("care", saidMark(rigorReferenceSaid(policies.rigor.value)));
    // A Review finding card names the change it asks about and none of its
    // states or what needs the captain under them.
    const shown = part === "whole" ? states : [];
    const needed = part === "whole" ? needs : [];
    const line = `<p class="inf-foot-line">${
      shown.length > 0
        ? `<span class="inf-foot-states">${shown
            .map((each, index) => ({ ...each, index }))
            .sort(
              (a, b) =>
                SETTLE_LEVELS.indexOf(a.level) - SETTLE_LEVELS.indexOf(b.level) ||
                a.index - b.index,
            )
            .map((each) => each.html)
            .join("")}</span>`
        : ""
    }<span class="inf-foot-ref">${refs.join("")}</span></p>${filesLine}`;
    // The host's own buttons beside the merge carry English labels, which
    // the served record and the crew read; the facts they were worded from
    // ride the strip, so each window and phone words them in its own
    // language (`wordedCardText`).
    const buttons = part === "whole" ? HOST_BUTTONS_MARK : "";
    return `${SETTLE_FACTS_OPEN}${buttons}${line}${needed.length > 0 ? `<section class="inf-foot-needs">${needed.join("")}</section>` : ""}</div>`;
  }

  /**
   * The mark in the head of a card about someone else's pull request: every
   * card of its task about that change, the one its merge effect names or
   * the task's current change, the run card included.
   */
  theirMark(card: Pick<Card, "taskId" | "actions">): Card["theirs"] {
    const their = this.theirsOf(card);
    if (!their) return undefined;
    return {
      handle: their.author.handle,
      host: their.review.host,
      request: their.review.kind === "gitlab" ? "merge" : "pull",
      ...(their.record?.covers ? { careful: true as const } : {}),
    };
  }

  /**
   * The author's own story a merge card about someone else's pull request
   * draws (`TheirStories.draw`): only a card that merges it, never the
   * task's other cards.
   */
  theirStory(card: Pick<Card, "taskId" | "actions">): TheirStory | undefined {
    if (!card.actions.some((action) => mergeEffectOf(action))) return undefined;
    return this.theirsOf(card)?.story;
  }

  /** Someone else's pull request a card is about, read at the version on offer. */
  private theirsOf(card: Pick<Card, "taskId" | "actions">): TheirChange | undefined {
    if (!card.taskId) return undefined;
    const reviewId = card.actions.map(mergeEffectOf).find((effect) => effect?.review)?.review;
    const delivery = this.options.tasks.get(card.taskId)?.delivery;
    // The version on offer is the delivery's while the card is about the
    // task's current change, as the strip reads it; else the review's own.
    const current = !reviewId || delivery?.checkTarget?.id === reviewId;
    return this.theirChange(delivery, reviewId, current ? delivery?.headSha : undefined);
  }

  /**
   * Someone else's pull request a card is about, or undefined for the
   * captain's own (`theirChangeOf`): the one owner of the mark in the card's
   * head, the strip's Review and care slots and Review carefully's
   * confirmation, so all of them agree.
   */
  theirChange(
    delivery: TaskDelivery | null | undefined,
    reviewId: string | undefined,
    offered?: string,
  ): TheirChange | undefined {
    const held = this.options.forgeAccounts;
    return held ? theirChangeOf(delivery, reviewId, held, offered) : undefined;
  }

  /**
   * When a card targets a change other than the task's current one (issue #619),
   * build a scoped delivery view from that change's own `ChangeRecord`, omitting
   * current-only facts such as line counts. Returns undefined when `target` is
   * already the task's current change.
   */
  private resolveNonCurrentTarget(
    record: TaskRecord,
    target: SettleFactsTarget,
  ):
    | {
        delivery: TaskDelivery;
        repoId: string | undefined;
        branch: string | undefined;
        prNumber: number | undefined;
      }
    | undefined {
    const delivery = record.delivery;
    const current = currentChange(delivery, record.branch);
    const currentRepoId = delivery?.checkTarget?.repoId ?? record.repoId ?? undefined;
    const prNumber = target.prNumber;
    const branch = target.branch;
    const repoId = target.repoId ?? record.repoId ?? undefined;
    const headSha = target.headSha;
    const nonCurrent =
      (prNumber !== undefined && prNumber !== current.number) ||
      (branch !== undefined && branch !== current.branch) ||
      (repoId !== undefined && repoId !== currentRepoId);
    if (!nonCurrent) return undefined;
    const changes = this.options.tasks.changesFor?.(record.id) ?? [];
    const change =
      changes.find(
        (item) =>
          (repoId === undefined || item.repoId === repoId) &&
          (prNumber !== undefined
            ? item.handle?.number === prNumber &&
              (branch === undefined || item.head.branch === branch)
            : branch !== undefined && item.head.branch === branch),
      ) ??
      (prNumber !== undefined
        ? changes.find(
            (item) =>
              (repoId === undefined || item.repoId === repoId) && item.handle?.number === prNumber,
          )
        : undefined);
    return nonCurrentDelivery(record, change, {
      prNumber,
      repoId,
      branch,
      headSha,
      prUrl: target.prUrl,
    });
  }

  /** What merging changes in the repository's own files (`projectFilesLine`), or nothing. */
  private projectFilesLine(
    repoId: string | undefined,
    changes: readonly ProjectFileChange[],
    settings: readonly ProjectSettingChange[],
  ): string {
    return projectFilesLine(this.options, repoId, changes, settings);
  }

  /**
   * Counts a pushed version's lines as its checks are first read: on a busy computer git takes
   * longer than the person does to open its merge card. Once per version, counted or not, since its
   * checks are read every minute; the card reads it again (`strip`).
   */
  countAhead(taskId: string): void {
    const record = this.options.tasks.get(taskId);
    const head = record?.delivery?.headSha;
    if (!record || !head || this.linesTried.get(taskId) === head) return;
    if (record.delivery?.changeLines?.head !== head) this.readChangeLines(record);
  }

  /** Asks for the lines the task's offered change adds and deletes (`takeChangeLines`). */
  private readChangeLines(record: TaskRecord): void {
    const asked = this.linesToRead(record);
    if (asked) this.lineReadings.ask(record.id, asked);
  }

  /** How the task's lines are asked for now: a version's first count goes ahead of the recounts. */
  private linesToRead(record: TaskRecord): LinesAsked | undefined {
    if (!record.deviceId && (!record.repoDir || !record.branch)) return undefined;
    const head = record.delivery?.headSha;
    const kept = record.delivery?.changeLines;
    const counted = head ? kept?.head === head : kept !== undefined;
    const tried = this.linesTried.has(record.id) && this.linesTried.get(record.id) === head;
    return { computer: record.deviceId ?? "", first: !counted && !tried };
  }

  /**
   * Read the lines the task's offered change adds and deletes and keep them
   * on its delivery facts (INF-820), when the version on offer or its base
   * moved since the last reading. Recording the reading refreshes
   * the open cards' strips; a closed card keeps the strip it was shown.
   */
  private async takeChangeLines(taskId: string, sharing: Sharing): Promise<LinesAsked | undefined> {
    const record = this.options.tasks.get(taskId);
    if (!record) return undefined;
    this.linesTried.set(taskId, record.delivery?.headSha);
    // An unreadable change keeps no reading: the strip shows no Lines cell.
    const reading = await this.countChangeLines(record, sharing).catch(() => undefined);
    const current = this.options.tasks.get(taskId);
    if (!current) return undefined;
    // A read crossing the connection may finish after the offered version or placement moved.
    if (
      current.deviceId !== record.deviceId ||
      current.delivery?.headSha !== record.delivery?.headSha
    )
      return this.linesToRead(current);
    if (!reading) return undefined;
    const kept = current.delivery?.changeLines;
    if (
      kept?.head === reading.head &&
      kept.base === reading.base &&
      kept.added === reading.added &&
      kept.deleted === reading.deleted &&
      kept.generated?.added === reading.generated?.added &&
      kept.generated?.deleted === reading.generated?.deleted &&
      JSON.stringify(kept.projectFiles ?? []) === JSON.stringify(reading.projectFiles ?? []) &&
      JSON.stringify(kept.projectSettings ?? []) === JSON.stringify(reading.projectSettings ?? [])
    )
      return undefined;
    this.options.tasks.delivery.recordChangeEvidence(taskId, {
      changeLines: { ...reading, at: this.host.now() },
    });
    return undefined;
  }

  /**
   * The lines of the task's change at the version on offer: the head the last
   * check reading saw, else the task's branch, read on the computer holding
   * that working copy. Undefined where they cannot be counted.
   */
  private async countChangeLines(record: TaskRecord, sharing: Sharing) {
    const workspace = this.options.workspace;
    const batch = record.repoId ? this.options.repos.get(record.repoId)?.batch : undefined;
    const { bases: batchBases, ownEarlier } = batch
      ? changeCountFrom(batch, record.id, record.delivery?.headSha)
      : { bases: [], ownEarlier: [] };
    const { deviceId } = record;
    const machines = this.options.machines;
    const startedOn = this.options.tasks.graph.startedOn(record)?.head;
    const offered = record.delivery?.headSha;
    const ask = (machine: string) =>
      ownEarlier.length
        ? machines?.revision(
            machine,
            record.id,
            offered,
            startedOn,
            batchBases,
            undefined,
            undefined,
            undefined,
            ownEarlier,
          )
        : batchBases.length
          ? machines?.revision(machine, record.id, offered, startedOn, batchBases)
          : machines?.revision(machine, record.id, offered, startedOn);
    const there = deviceId
      ? await ask(deviceId)?.then((reading) => ({ machine: deviceId, reading }))
      : undefined;
    const head = deviceId
      ? there?.reading.headSha
      : (offered ??
        (await sharing(() => workspace.branchHead(record.repoDir, record.branch as string))));
    if (!head || (offered && offered !== head)) return undefined;
    const count = async () =>
      ownChangeLines(this.options, record, {
        head,
        batchBases,
        ownEarlier,
        ...(there
          ? { there }
          : {
              // A task's own branch is counted from, as its review reads it.
              defaultBranch: await workspace.taskReviewBase(record.repoDir, record.id, false),
            }),
      });
    const lines = await (there ? count() : sharing(count));
    return lines ? { ...lines, head } : undefined;
  }

  /** The rows of work the crew filed under this task's name (`followupNotice`). */
  followupNotice(taskId: string): string | undefined {
    return followupNotice(this.options.tasks, taskId);
  }
}

function nonCurrentDelivery(
  record: TaskRecord,
  change: ChangeRecord | undefined,
  target: {
    prNumber?: number;
    repoId?: string;
    branch?: string;
    headSha?: string;
    prUrl?: string;
  },
): {
  delivery: TaskDelivery;
  repoId: string | undefined;
  branch: string | undefined;
  prNumber: number | undefined;
} {
  const version =
    (target.headSha ? change?.versions.find((v) => v.head === target.headSha) : undefined) ??
    change?.versions.at(-1);
  const headSha = target.headSha ?? version?.head;
  const checks = version?.checks ?? undefined;
  const reviewedVersion = version?.review
    ? version
    : change
      ? [...change.versions].reverse().find((v) => v.review !== null)
      : undefined;
  const review = reviewedVersion?.review ?? undefined;
  const prNumber = change?.handle?.number ?? target.prNumber;
  const prUrl = change?.handle?.url ?? target.prUrl;
  const changeLabel =
    change?.handle?.label ?? (prNumber !== undefined ? `#${prNumber}` : undefined);
  const override = version?.consent?.override ?? change?.override ?? undefined;
  const pullReview =
    prNumber !== undefined && record.delivery?.pullReview?.number === prNumber
      ? record.delivery.pullReview
      : undefined;
  const reviewDraft =
    prNumber !== undefined && record.delivery?.reviewDraft?.number === prNumber
      ? record.delivery.reviewDraft
      : undefined;
  return {
    repoId: change?.repoId ?? target.repoId ?? record.repoId ?? undefined,
    branch: change?.head.branch ?? target.branch,
    prNumber,
    delivery: {
      mode: record.delivery?.mode ?? "local-only",
      ...(prNumber !== undefined ? { prNumber } : {}),
      ...(prUrl ? { prUrl } : {}),
      ...(changeLabel ? { changeLabel } : {}),
      ...(change?.base ? { prBase: change.base } : {}),
      ...(headSha ? { headSha } : {}),
      ...(checks?.state ? { ci: checks.state } : {}),
      ...(checks?.snapshot ? { checks: checks.snapshot } : {}),
      ...(checks?.at !== undefined
        ? { ciAt: checks.at }
        : version?.at != null
          ? { ciAt: version.at }
          : {}),
      ...(checks?.startedAt !== undefined ? { ciStartedAt: checks.startedAt } : {}),
      ...(checks?.finishedAt !== undefined ? { ciFinishedAt: checks.finishedAt } : {}),
      ...(checks?.main && version ? { mainChecks: { head: version.head, ...checks.main } } : {}),
      ...(review && reviewedVersion
        ? {
            reviewVerdict: review.verdict,
            reviewSha: reviewedVersion.head,
            ...(review.risk ? { reviewRisk: review.risk } : {}),
            ...(review.riskNote ? { reviewRiskNote: review.riskNote } : {}),
            ...(review.at !== undefined ? { reviewedAt: review.at } : {}),
          }
        : {}),
      ...(override ? { override: override as TaskDelivery["override"] } : {}),
      ...(pullReview ? { pullReview } : {}),
      ...(reviewDraft ? { reviewDraft } : {}),
      ...(record.delivery?.draftHandoff?.number === prNumber &&
      !record.delivery?.checkTarget &&
      sameRequestLink(prUrl, record.delivery?.draftHandoff?.url)
        ? { draftHandoff: record.delivery?.draftHandoff }
        : {}),
    },
  };
}

/**
 * The delivery facts the Checks cell reads (INF-3208): the reading without
 * the batch check. The reading's times span that check too, so the cell
 * shows no duration rather than one the change's place in line stretched.
 */
function ownDelivery(delivery: TaskDelivery): TaskDelivery {
  const reading = delivery.checks;
  if (!reading?.items.some((item) => item.name === BATCH_CHECK)) return delivery;
  return {
    ...delivery,
    checks: ownChecks(reading),
    ciStartedAt: undefined,
    ciFinishedAt: undefined,
  };
}

/**
 * The requested runs the app watches that a read found unfinished at the
 * version on offer, in the order they were watched; at any version while
 * none is on offer.
 */
function watchedRuns(
  delivery: TaskDelivery,
): (RunWatch & { reading: NonNullable<RunWatch["reading"]> })[] {
  return (delivery.runWatches ?? []).flatMap((watch) =>
    watch.reading && (delivery.headSha === undefined || watch.reading.head === delivery.headSha)
      ? [{ ...watch, reading: watch.reading }]
      : [],
  );
}

function runLink(url: string, words: string): string {
  return /^https:\/\//.test(url) ? `<a href="${escapeCardText(url)}">${words}</a>` : words;
}

/** A line under the status line saying why a state needs the captain, in the open. */
function why(fact: SettleFact, words: string): string {
  return `<p class="inf-foot-why" data-why="${fact}">${words}</p>`;
}

/** How much a state needs the captain, by the mark it draws. */
const LEVEL_OF_DOT: Record<FactDotState, SettleLevel> = {
  failed: "problem",
  warn: "warn",
  running: "waiting",
  idle: "waiting",
  ok: "ok",
};

const CHECKS_LABEL_SAID = said("settleChecksLabel");
const OVERRIDE_LABEL_SAID = said("settleOverrideLabel");

const HOST_BUTTONS_MARK = cardWordsMark([
  MERGE_NOT_NOW_SAID,
  REVIEW_CAREFULLY_SAID,
  MERGE_ANYWAY_SAID,
  MERGE_WITHOUT_APPROVAL_SAID,
]);

/**
 * Checks words that say the whole state by themselves, so the status line
 * reads them without the Checks label before them, their first letter drawn
 * as a capital: `No checks`, never `Checks no checks`.
 */
const STANDALONE_CHECK_WORDS: ReadonlySet<string> = new Set([
  CHECKS_ABSENT_WORDS,
  CHECKS_UNREADABLE_WORDS,
  CHECK_WORDS["no-pr"],
  CHECK_WORDS.merged,
]);

/**
 * The merge a story note's line tells (INF-2678): its change's receipt once
 * it says merged. A close that merged tells every note. A merge that kept
 * the task open tells only notes made before it, and a local one only the
 * story version it landed (`landedHead`): a note made, or revised under
 * its id, for a later version waits for its own merge, and a later close
 * that merged nothing does not lend it the earlier merge's line. A local
 * merge let past its story's check names a version its story does not, so
 * its note shows at the close (INF-2678).
 */
export function storyNoteMergeReceipt(record: TaskRecord, card: Card): ChangeReceipt | undefined {
  const receipt = currentReceipt(record);
  if (receipt?.outcome !== "merged") return undefined;
  // The close that merged is the change's last merge: every note tells it.
  if (TaskService.isClosed(record) && mergingClose(record.closedReason)) return receipt;
  // A note made after this merge tells a later one; a note revised under
  // its first id keeps its first time, so its story's version decides. A
  // local merge names the version it landed; a pull request's later story
  // needs a change of its own, so one merged past its story still tells it.
  if (receipt.at !== null && receipt.at < card.createdAt) return undefined;
  const story = record.delivery?.presentation?.revisions.at(-1)?.head;
  const landed = record.delivery?.landedHead;
  if (story && landed && story !== landed) return undefined;
  return receipt;
}
