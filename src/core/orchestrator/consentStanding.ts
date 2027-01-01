import {
  type AllowanceOffer,
  allowanceCovers,
  type CaptainAllowance,
} from "@shared/captainAllowances";
import type { Card, PastCard } from "@shared/cards";
import { PUT_OFF_BY_REPLY_ACTION_ID } from "@shared/endedCard";
import type { CardStore } from "../storage/cardStore";
import type { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";

/**
 * Where a crewmate's consent card stands, the one owner these ask
 * (docs/delivery-rigor.md, "Where a consent card stands"): the task read,
 * its card and its card's words, the card read, the emit's answer and the
 * message a new conversation opens with. It is worked out from typed facts
 * each time - the yes the card offers, the yes the app keeps and how the
 * card ended - so in them a card saved before this reads the same as one
 * shown today. Any other read that quotes a card gives its saved words.
 */

export type ConsentState =
  /** Up, or never closed: the captain has not answered. */
  | "waiting"
  /** The captain's own click, whose yes the app still keeps. */
  | "yes"
  | "declined"
  /** The captain pressed the yes, but the app keeps none from that press. */
  | "not-kept"
  | "put-off"
  /** Closed with no answer from the captain. */
  | "withdrawn"
  /** A kept yes the captain took back. */
  | "taken-back";

/** Who gave the card its state. */
export type ConsentBy = "captain" | "crewmate" | "first mate" | "app" | "nobody yet" | "unknown";

export type ConsentStanding = { card: string; state: ConsentState; by: ConsentBy; words: string };

/** What the record holds about one consent card, each fact typed. */
export type ConsentFacts = {
  offer: AllowanceOffer;
  /** The marked button's own words. */
  label: string;
  /** The yes the app keeps from this card now, whichever version of it was answered. */
  kept?: CaptainAllowance | undefined;
  /** When the version the offer rides went up; unknown on a card saved without it. */
  offeredAt?: number | undefined;
  /** How the card closed; undefined while it is open. */
  ending?: PastCard["ending"] | undefined;
  /** It closed because the captain put it off. */
  putOff?: boolean | undefined;
  /** The captain took back a yes given on this version. */
  takenBack?: boolean | undefined;
};

// i18n-exempt: served to the model, never shown.
const ENDED_BY: Record<NonNullable<PastCard["ending"]["by"]>, ConsentBy> = {
  captain: "captain",
  firstmate: "first mate",
  crewmate: "crewmate",
  // The card's own page runs its author's script.
  frame: "crewmate",
  host: "app",
};

// i18n-exempt: served to the model, never shown.
const WITHDRAWN_BY: Record<ConsentBy, string> = {
  captain: "The captain closed this card without choosing anything on it",
  crewmate: "This card's own crewmate closed it before the captain answered",
  "first mate": "The first mate closed this card before the captain answered it",
  app: "The app closed this card before the captain answered it",
  "nobody yet": "This card closed with no answer from the captain on the record",
  unknown: "This card closed with no answer from the captain on the record",
};

function stateOf(facts: ConsentFacts): { state: ConsentState; by: ConsentBy } {
  const { offer, kept, ending } = facts;
  // i18n-exempt: served to the model, never shown.
  if (!ending) return { state: "waiting", by: "nobody yet" };
  if (facts.putOff) return { state: "put-off", by: "captain" };
  // A choice saved without its closing observation names nobody, and only
  // the captain's was ever saved so (`CardStore.pastForAgent`).
  const chose = ending.how === "chose";
  const by = ending.by ? ENDED_BY[ending.by] : chose ? "captain" : "unknown";
  if (!chose || by !== "captain") return { state: "withdrawn", by };
  if (ending.actionId !== offer.action) return { state: "declined", by };
  if (kept && answersThisVersion(facts, kept)) return { state: "yes", by };
  if (facts.takenBack) return { state: "taken-back", by };
  // A button that sends answers says no through them (`answersSayYes`).
  return { state: offer.when?.length ? "declined" : "not-kept", by };
}

/** Whether the kept yes is this version's: a card shown again under its id leaves the earlier yes standing. */
function answersThisVersion({ offer, offeredAt }: ConsentFacts, kept: CaptainAllowance): boolean {
  return (
    !kept.checks &&
    kept.covers === offer.covers &&
    kept.gate === offer.gate &&
    (offeredAt === undefined || kept.at >= offeredAt)
  );
}

/**
 * The state, who gave it and the words these reads serve for it. `mark` goes
 * around the card author's own words, for a card an unsafe data reader wrote.
 */
export function consentStanding(
  facts: ConsentFacts,
  mark: (words: string) => string = (words) => words,
): ConsentStanding {
  const { offer, kept } = facts;
  const { state, by } = stateOf(facts);
  const button = `"${mark(facts.label)}"`;
  const other = kept && state !== "yes" ? kept : undefined;
  // A yes given on another version stays on the task's list, so only this one allows nothing.
  // i18n-exempt: served to the model, never shown.
  const nothing = other ? "this version of it allows nothing" : "it allows nothing";
  // i18n-exempt: served to the model, never shown.
  const asked = `What it ${state === "waiting" ? "asks" : "asked"} for, as the card says it: "${mark(offer.covers)}".`;
  const keptWords = (entry: CaptainAllowance) =>
    `"${mark(entry.words)}". ${allowanceCovers({ ...entry, covers: mark(entry.covers) })}`;
  // i18n-exempt: served to the model, never shown.
  const still = other
    ? ` An earlier yes on this card still stands, for what it covered then: ${keptWords(other)}`
    : "";
  const declinedBy =
    facts.ending?.actionId === offer.action
      ? // i18n-exempt: served to the model, never shown.
        `${button} with no answer the card names as the yes`
      : // i18n-exempt: served to the model, never shown.
        `"${mark(facts.ending?.label ?? facts.ending?.actionId ?? "")}" and not ${button}`;
  // i18n-exempt: served to the model, never shown.
  const said: Record<ConsentState, () => string> = {
    waiting: () =>
      `This card still waits for the captain: nobody has answered it, so ${nothing} yet. Only the captain's own click on ${button}${offer.when?.length ? ", with an answer the card names as the yes," : ""} gives this yes. ${asked}`,
    yes: () =>
      `The captain said yes on this card, and the app keeps that yes: ${keptWords(kept as CaptainAllowance)}`,
    declined: () =>
      `The captain turned this card's yes down: they chose ${declinedBy}, so ${nothing}. ${asked}`,
    "not-kept": () =>
      `The captain chose ${button}, but the app keeps no yes from that click, so ${nothing}. ${asked}`,
    "put-off": () => `The captain put this card off without answering it, so ${nothing}. ${asked}`,
    "taken-back": () =>
      `The captain said yes on this card and later took that yes back, so ${nothing} now: ask again before anything it covered. ${asked}`,
    withdrawn: () => `${WITHDRAWN_BY[by]}, so ${nothing}. ${asked}`,
  };
  return { card: offer.card, state, by, words: `${said[state]()}${still}` };
}

/** The host's own drawing of a card's marked yes (`allowsStrip`), as every saved body holds it: its fills are escaped, so none closes it early. */
const ALLOWS_STRIP = /<section class="inf-call" data-inf-call="allows">[\s\S]*?<\/section>/g;

/**
 * A consent card's body as an agent reads it: the strip drawn for the person,
 * which says what a click would allow, gives way to where the card stands
 * now. A stopped call's strip shows the exact call and stays beside it.
 */
export function bodyWithStanding(body: string, standing: ConsentStanding): string {
  const now = `<section class="inf-call" data-inf-consent="${standing.state}"><p>${escapeCardText(standing.words)}</p></section>`;
  const served = body.replace(ALLOWS_STRIP, () => now);
  return served === body ? `${body}${now}` : served;
}

type ConsentCard = Pick<Card, "id" | "taskId" | "author">;

export type ConsentHost = {
  tasks: Pick<TaskService, "get" | "eventsOfKindBetween">;
  cardStore: Pick<CardStore, "get" | "past" | "lastEmittedOfferAt">;
  /** The card as the captain's stack holds it; undefined once it closed. */
  openCard(cardId: string): Card | undefined;
  /** The author's own words inside a line, marked when an unsafe data reader wrote them. */
  mark(card: ConsentCard, words: string): string;
};

/** Reads each consent card's facts off the record for every surface that serves one. */
export class ConsentCards {
  constructor(private readonly host: ConsentHost) {}

  /** Where this card stands, or undefined when it asks for no yes the app keeps. */
  of(card: ConsentCard): ConsentStanding | undefined {
    const facts = this.facts(card);
    return facts && consentStanding(facts, (words) => this.host.mark(card, words));
  }

  /** Every consent card of a task, in the order each last went up. */
  forTask(taskId: string): ConsentStanding[] {
    return this.offers(taskId).flatMap((offer) => {
      const card = this.saved(offer.card);
      const standing = card && this.of(card);
      return standing ? [standing] : [];
    });
  }

  /** A saved body of the card with its standing in place of the strip drawn for the person; any other card's body as saved. */
  body(card: ConsentCard & Pick<Card, "body">): string {
    const facts = this.facts(card);
    return facts ? bodyWithStanding(card.body, consentStanding(facts)) : card.body;
  }

  private saved(cardId: string): Card | undefined {
    return this.host.openCard(cardId) ?? this.host.cardStore.get(cardId);
  }

  private offers(taskId: string): readonly AllowanceOffer[] {
    return this.host.tasks.get(taskId)?.delivery?.allowanceOffers ?? [];
  }

  private facts({ id, taskId }: ConsentCard): ConsentFacts | undefined {
    const offer = taskId && this.offers(taskId).find((entry) => entry.card === id);
    if (!taskId || !offer) return undefined;
    const past = this.host.openCard(id) ? undefined : this.host.cardStore.past(id);
    const card = this.saved(id);
    const lifecycle = card?.lifecycleId;
    const offeredAt = lifecycle ? this.host.cardStore.lastEmittedOfferAt(id, lifecycle) : undefined;
    const actions = past?.actions ?? card?.actions ?? [];
    const chosen = past?.ending.actionId;
    return {
      offer,
      label: actions.find((action) => action.id === offer.action)?.label ?? offer.action,
      kept: this.host.tasks
        .get(taskId)
        ?.delivery?.captainAllowances?.find((entry) => entry.card === id),
      offeredAt,
      ending: past?.ending,
      putOff:
        chosen === PUT_OFF_BY_REPLY_ACTION_ID ||
        actions.some((action) => action.id === chosen && action.until !== undefined),
      takenBack: chosen === offer.action && this.takenBack(taskId, id, offeredAt),
    };
  }

  /**
   * Whether a yes given since `since` was taken back, by the row
   * `withdrawAllowance` leaves, since the kept yes itself is gone. One given
   * on an earlier version can be taken back after this one was answered.
   */
  private takenBack(taskId: string, cardId: string, since = 0): boolean {
    return this.host.tasks
      .eventsOfKindBetween(taskId, "note", since, Number.MAX_SAFE_INTEGER)
      .some((event) => {
        const taken = event.data?.allowanceWithdrawn as CaptainAllowance | undefined;
        return taken?.card === cardId && taken.at >= since;
      });
  }
}
