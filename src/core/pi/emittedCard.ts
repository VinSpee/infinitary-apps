import type { AllowsMark } from "@shared/captainAllowances";
import type { CardFile } from "@shared/cardFiles";
import type { CardPicture } from "@shared/cards";
import type { SqlViewName } from "@shared/personal/contracts";
import type { PlanPart } from "@shared/planParts";
import type { PutOffUntil } from "@shared/putOff";
import type { RequiredAction } from "@shared/requiredActions";
import type { RiskDeclaration } from "@shared/risk";
import type { EmittedAction } from "../session/tools";

/** What emit_card hands the host: a card, or the first mate's line on one. */

/** One card shape (ruling D1 a): the emitter declares no kind. */
export type EmittedCard = {
  title: string;
  body: string;
  /** A completion from the current saved change story; resolved by the home before any card lint. */
  presentationRevision?: number;
  /** The crewmate's summary of what changed since the captain's last merge card (`since_seen`). */
  sinceSeen?: string;
  actions: EmittedAction[];
  id?: string;
  /**
   * The task the card is about (task-system P1, attach first): an answer
   * about existing work, or a decision gating it - a settle effect needs
   * it. Consumed at the tool boundary; it does not ride into the rendered
   * card. Only the Firstmate's schema carries it.
   */
  taskId?: string;
  /** The independent review whose findings the first mate relays; host validates reviewOf. */
  reviewTaskId?: string;
  /**
   * The revision of someone else's card the write read (docs/card-threads.md, "Shared cards"):
   * without it, the write is a line on that card's thread alone.
   */
  expectedRevision?: string;
  /**
   * The tasks the card mentions, by id or key (INF-2714): the host links
   * each one's record to the card's own record as related. The card stays
   * the first mate's own. Only the Firstmate's schema carries it.
   */
  relatedTaskIds?: string[];
  /**
   * The pictures the host verified in the body and copied under the task
   * (card pictures, phase 2): written on the card row, never the bytes.
   */
  pictures?: CardPicture[];
  /**
   * The files for the captain the host kept where the crewmate runs
   * (`files`, docs/card-authoring.md "Files for the captain"): references,
   * never the bytes.
   */
  files?: CardFile[];
  /**
   * The author's width hint (`width` on the tool): it can only widen what
   * the body's facts already ask for (`decidedCardWidth`).
   */
  width?: "wide" | "full";
  /** Replies stay shown and arrivals come forward; every choice still closes. */
  holdsPlace?: boolean;
  /** The short answer to the captain's reply in this card's thread, posted beside a revision. */
  reply?: string;
  /**
   * The label of the button that opens the crewmate's task browser
   * (`browser_button`, only on a task that has one): the host resolves it
   * into the card's live attachment, or refuses the card.
   */
  browserButton?: string;
  /**
   * The HTML file in the crewmate's task's project that its browser button
   * opens (`browser_page`, only beside `browser_button`): the host checks it
   * and turns the button into the card's page from the project, or refuses
   * the card.
   */
  browserPage?: string;
  /**
   * The live reads and views a crewmate's card body may use while the card
   * is open (`reads`, `sql`; docs/ui-plugins.md "A card's reads"), checked
   * against the panels' list (`cardReadsOf`).
   */
  reads?: string[];
  sql?: SqlViewName[];
  /**
   * A request that the captain take over the crewmate's task browser
   * (`browser_handoff`, only on a task that has one): the host pauses the
   * browser before the card goes up, or refuses the card; `signIn`
   * (`browser_sign_in`) asks for a sign-in, which the computer keeps.
   */
  browserHandoff?: {
    site: string;
    reason: string;
    after: string;
    savedFailed?: true;
    signIn?: true;
  };
  /** Bind the shown ordinary action to a recorded validation request. */
  validationDecision?: { request: string; action: string; gaps?: string[]; checks?: string[] };
  /** The ordinary action whose click the app keeps as the captain's yes, and what it covers (`allows`). */
  allows?: AllowsMark;
  /** The standing yes a kept write's card offers beside its send, and the direction's words (`standing`). */
  standing?: { covers: string };
  /**
   * The crewmate's risk assessment of its change (`risk`, only on its
   * merge card; docs/card-authoring.md "The risk chart"): the host
   * measures the change beside it and draws both as the card's radar.
   */
  riskDeclaration?: RiskDeclaration;
  requiredActions?: RequiredAction[];
  /** A plan card's parts and what each needs (`parts`; docs/task-graph.md, "An approved plan's chain"). */
  planParts?: PlanPart[];
  /** Declared: this card still asks a question and is not the ready plan. */
  asking?: boolean;
  /** Declared: this offer is design-only. Not inferred from its sentences. */
  designOnly?: boolean;
  /** Declared: the captain's choice on it is not the task's answer (INF-1226). */
  continues?: boolean;
  /** Declared: it answers the captain's message it is about (INF-1610). */
  answering?: boolean;
  /** Declared: it asks again, on purpose, a question answered on this earlier card. */
  asksAgain?: { card: string; why: string };
};

/**
 * The first mate's emit_card with its body left out (INF-6128): one line
 * on the thread of the card its id names, which stays as it is.
 */
export type ReplyAlone = {
  /** The id as the call passed it; the host resolves it as a revision's id. */
  cardId: string;
  text: string;
  answersMessage?: number;
  operationId?: string;
  /** The first mate judged the captain's words say they are done with the card (INF-6317). */
  signsOff?: boolean;
  /** What the first mate judged the captain's words decided, ending its decision (#454). */
  settles?: string;
  /** When the captain's words asked to see the card again, putting it off until then (INF-13176). */
  putsOff?: PutOffUntil;
  /** Passed only beside `settles` or `putsOff`, so the host refuses the mark on a progress line. */
  interim?: boolean;
  /**
   * What the call names beside its words (INF-17128), as it passed them. Only the host knows which
   * task the card is on, so it carries each out or refuses it in words (`lineNamesRefusal`), or says
   * in the receipt that answering did nothing on someone else's card (`answeringOnCommentWords`).
   */
  taskId?: string;
  relatedTaskIds?: string[];
  answering?: true;
};
