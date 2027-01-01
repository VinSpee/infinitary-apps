import type { Card, CardMessage } from "@shared/cards";
import type { ChangeEvent, ChangeOutcome, ChangePress } from "@shared/changePresses";
import {
  CONVERSATION_PAGE_MAX,
  type ConversationCursor,
  type ConversationRound,
} from "@shared/conversation";
import type { CrewTranscript } from "@shared/crewTranscript";
import type { ThisMac } from "@shared/devices";
import type { FirstmateTurnView } from "@shared/firstmateTurn";
import * as m from "@shared/i18n/messages.generated";
import type { LastTurn } from "@shared/lastTurn";
import type { SteerIntent, TaskIntent } from "@shared/taskIntents";
import type { TaskDetail } from "@shared/tasks";
import {
  markedTakenBack,
  markedTriedAgain,
  roundHolds,
  type ShownTurn,
  turnEvidence,
  turnHolds,
} from "@shared/turnIntents";
import { retainCardReadingPlaces } from "../cards/cardReadingPlace";
import { noteMessageDrawn } from "../cards/drawnMessages";
import { requestCharacterNotice } from "../character/emoteSignal";
import { changesOffWords, firstMatePlace, isView } from "../devices/viewWords";
import { isCardOverlayPage } from "../overlay/overlayPage";
import { askThread } from "./askThread";
import { readCardsAgain } from "./cardsReadAgain";
import { heldCrew, heldTasks, namedTaskPress } from "./homeTasks";
import { pressesSoFar } from "./presses";
import {
  answeredBy,
  drawnCards,
  drawnPress,
  drawnRunning,
  drawnThread,
  drawnTurn,
  type EndedPress,
  type HomeLists,
  isCardIntent,
  isInterrupt,
  isSteer,
  isTaskIntent,
  isTurnIntent,
  PRESS_WAIT_MS,
  type Press,
  type PressEvent,
  type Reading,
  sendsIn,
  sharePlace,
  stepLedger,
  type ThreadLine,
} from "./pressLedger";
import type { PressEnd } from "./pressSteps";
import {
  type DropReason,
  stepWait,
  type WaitCard,
  type WaitEvent,
  type WaitingPress,
  type WaitOutput,
  waitLeft,
} from "./pressWait";
import { linkNow, noteChange, sendWatched } from "./sentChanges";
import { heldEntryId, LIST_LEAST, listRests, reconcileStack, shownEntry, stackOf } from "./stack";
import type { ShellGet, ShellSet, ShellState } from "./store";
import { typingInShownCard } from "./typingInCard";

/**
 * What the window draws over the home's lists (primitives/predicted-changes.md):
 * the press ledger (./pressLedger.ts) joined to the change door that tells of
 * each request (src/preload/changeDoor.ts) and to the store. Every list the home
 * sends or this window reads comes in through `applyCards`, `applyThread` and
 * `applyTurn`, or for a task through its running reads (`heardTasks`), and every
 * press through `followChange`, so no control draws a change of its own.
 */
export type PredictionSlice = {
  /** The presses drawn over the home's lists, in the order sent. Window memory only. */
  presses: readonly Press[];
  /** The home's last cards while a press is drawn over them in `cards`; null while `cards` is that list itself. */
  homeCards: Card[] | null;
  /** The home's last thread of each card with a reply drawn under it in `threads`. */
  homeThreads: Record<string, ThreadLine[]>;
  /** The home's last turn, and how many messages it has sent this window, while a press is drawn over them. */
  homeTurn: { turn: LastTurn | null; seq: number } | null;
  /** The first mate's turn as its computer last told it, while an interrupt is drawn over it in `firstmateTurn`. */
  homeRunning: { turn: FirstmateTurnView | null | undefined } | null;
  /** The last message `lastTurnSeq` counted by its id, since a read may show it before its own event tells of it. */
  countedAsk: string | null;
  /** Cards a refusal brought back behind the one being read: new until shown. */
  returnedCardIds: string[];
  /**
   * What became of a press whose own place is not on screen to say it, such as a
   * refused bring back or a change in a part of Settings since left.
   */
  pressNotice: PressNotice | null;
  dismissPressNotice: () => void;
  showPressNotice: (notice: PressNotice) => void;
  /**
   * The press Undo can take back, drawn in `presses` and not sent yet
   * (./pressWait.ts); `label` is the choice's own words.
   */
  waitingPress: (WaitingPress & { label: string }) | null;
  /**
   * Draws a press that closes its card and sends it once its wait is over.
   * False when the window draws nothing of it, so its caller sends it now.
   */
  holdPress: (hold: PressHold) => boolean;
  /** Undo: the card is back as it was, and nothing is sent. */
  undoPress: () => void;
  /** The pointer or the keyboard came to Undo, or left it: the time stands still while either is there. */
  restOnUndo: (on: boolean) => void;
  /** A press on `cardId` goes at once: one waiting on another card goes first. */
  pressGoesNow: (cardId: string) => void;
  /** The window is going: what waits is sent now. Settles once it has been answered. */
  letPressGo: () => Promise<void>;
  /** The link went: what waits is dropped, and its card says why. */
  dropWaitingPress: () => void;
  /** One change request left or settled (`FirstmateApi.changes`). */
  followChange: (event: ChangeEvent) => void;
  /** The home's own cards list: pushed, or read when `reading` says so. */
  applyCards: (cards: Card[], reading?: Reading) => void;
  /** The home's own thread of one card (`inf:cards:thread`): pushed, or read when `reading` says so. */
  applyThread: (cardId: string, messages: CardMessage[], reading?: Reading) => void;
  /** The home's own last turn: one a message just began when `began`, read when `reading` says so, or as a press's answer says when `answered`. */
  applyTurn: (
    turn: LastTurn | null,
    how?: { began?: true; reading?: Reading; answered?: true },
  ) => void;
  /** The first mate's turn as its computer tells it: pushed, or read when `reading` says so. */
  applyRunning: (turn: FirstmateTurnView | null | undefined, reading?: Reading) => void;
  /** A page of the conversation was read, which a Try again on an older message may have waited for. */
  heardPage: (rounds: readonly ConversationRound[]) => void;
  /** A running read of tasks delivered (./homeTasks.ts), which a press on one may have waited for. */
  heardTasks: () => void;
  /** A reading a push already took the place of: it still says whether a lost press was made. */
  noteReading: (reading: Reading, heard: Heard) => void;
  /** Reads again what a lost answer left in doubt. */
  confirmLost: () => void;
  /** This window shows nothing of the first mate any more: its cards, threads and presses go. */
  forgetCards: () => void;
};

/** What a sender gets back: the answer, or that it was lost with the press still drawn. */
export type PressAnswer<T> =
  | { answer: T }
  /** `ended` says how the press ended, once it has: only `held` means a list showed it made. */
  | { lost: true; ended: Promise<PressEnd> };

/** A press that waits for Undo, as its control hands it over (./cardActions.ts). */
export type PressHold = {
  /** The card and the version of it that was pressed. */
  card: WaitCard;
  change: Extract<ChangePress, { card: string }>;
  label: string;
  /** Sends it, within its own call: a closing page has no later turn. */
  send: () => Promise<unknown>;
  /** It was taken back or dropped, and is never sent; `gone` says why when its question no longer stands. */
  ended: (gone?: string) => void;
};

type Held = PressHold & {
  id: number;
  /** The captain's presses counted as it was made. */
  pressesThen: number;
  /** It was pressed from the resting list, where its row comes back. */
  listed: boolean;
};

/** What it is about: a card, a task, a message, or with none of them a change in Settings. */
export type PressNotice = {
  card?: string | null;
  task?: string;
  message?: true;
  words: string;
};

type Heard = {
  cards?: Card[];
  thread?: { cardId: string; messages: CardMessage[] };
  turn?: { turn: LastTurn | null };
  pages?: readonly ConversationRound[];
  running?: { turn: FirstmateTurnView | null | undefined };
  task?: TaskDetail;
  crew?: CrewTranscript;
};

type ReleasedEvent = Extract<PressEvent, { kind: "released" }>;

type SentEvent = Extract<ChangeEvent, { phase: "sent" }>;

type Sent = {
  outcome?: ChangeOutcome;
  /** Whether the window draws it. */
  drawn: boolean;
  /** Puts back what the press took from its field, once a lost press turns out not to have been made. */
  unconfirmed?: (() => void) | undefined;
  /** How it ended, once it has; `unconfirmed` when this window forgot it first. */
  ended: Promise<PressEnd>;
  settle: (end: PressEnd) => void;
  /** The captain's presses counted as this one left. */
  pressesThen: number;
  /** One of several sent together, which brings no single card forward. */
  together: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

const sentRequests = new Map<number, Sent>();
/** Presses held until everything pressed together has left, so the stage moves once. */
let gathering: { event: SentEvent; at: number }[] | null = null;
/** Draws what gathered: set by the slice, which alone writes the store. */
let drawGathered: (sent: readonly { event: SentEvent; at: number }[]) => void = () => {};
/** The press Undo can take back: what sends it and what its card is told. The machine's own state is in the store. */
let held: Held | null = null;
/** Counts down, so no waiting press shares a number with a request's. */
let holdIds = 0;
let waitTimer: ReturnType<typeof setTimeout> | undefined;
/** The press count a waited press was made at, while it is being sent: a refusal is told as of the press, not the send. */
let pressesAtHold: number | undefined;
/**
 * Why no press can go now, in words; null while the home hears them. Narrower than `linkNow`, since a
 * window that only reads may still send a message. Set by the slice, which reads the store.
 */
let awayWords: () => string | null = () => null;
let readings = 0;
/** The count of readings as the last turn was last told of (`turnTold`), and the newest reading of it drawn. */
let turnAnsweredAt = 0;
let turnReadAt = 0;
let confirming = false;
/** An answer was lost while a confirming read was out, which cannot speak for it. */
let lostMeanwhile = false;
let confirmAgain: ReturnType<typeof setTimeout> | undefined;

/** Counts one reading as it is asked for (`Reading`). */
export function askingFor(of: Reading["of"]): Reading {
  readings += 1;
  return { of, asked: readings };
}

/**
 * Marks every reading of the last turn asked for so far as one that may be older than what the window
 * just heard: a press's answer, or a line of the first mate's (docs/architecture.md, section 17).
 */
export function turnTold(): void {
  turnAnsweredAt = readings;
}

/**
 * Whether a reading of the last turn is behind what the window has heard of it:
 * `again` when it was asked for before the last answer or line heard (`turnTold`), `past` when a
 * reading asked for after it is already drawn.
 */
export function turnReadBehind({ asked }: Reading): "again" | "past" | undefined {
  if (asked < turnReadAt) return "past";
  return asked <= turnAnsweredAt ? "again" : undefined;
}

/** The home's own cards, whatever this window draws over them. */
export function homeCardsOf(s: Pick<ShellState, "cards" | "homeCards">): Card[] {
  return s.homeCards ?? s.cards;
}

const waitCardOf = ({ id, lifecycleId, offerId, ended }: Card): WaitCard => ({
  id,
  lifecycle: lifecycleId,
  offer: offerId,
  ...(ended ? { ended: true } : {}),
});

/** Why a waiting press was not sent as the link went, in words that still stand once it is back. */
const linkLostWords = (mac: ThisMac | null): string =>
  isView(mac) && mac.readOnly !== null
    ? changesOffWords(mac)
    : m.phoneCardsSwipeNotSentOutOfReach({ computer: firstMatePlace(mac).this });

/** The home's own thread of one card, or nothing while it has not been read. */
export function homeThreadOf(
  s: Pick<ShellState, "threads" | "homeThreads">,
  cardId: string,
): ThreadLine[] | undefined {
  return s.homeThreads[cardId] ?? s.threads[cardId];
}

/** The home's own last turn and its count of them, whatever this window draws over them. */
export function homeTurnOf(s: Pick<ShellState, "lastTurn" | "lastTurnSeq" | "homeTurn">): {
  turn: LastTurn | null;
  seq: number;
} {
  return s.homeTurn ?? { turn: s.lastTurn, seq: s.lastTurnSeq };
}

let triedAgain: readonly string[] = [];

/** The messages with a Try again on its way, for a page of the conversation to draw (`foldPage`). */
export function drawnTries(s: Pick<ShellState, "presses">): readonly string[] {
  const next = s.presses.flatMap(({ intent }) => (intent.kind === "tryAgain" ? [intent.ask] : []));
  if (next.join() !== triedAgain.join()) triedAgain = next;
  return triedAgain;
}

export type DrawnTask = { id: number; at: number; intent: TaskIntent };
export type DrawnSteer = { id: number; at: number; intent: SteerIntent };

/** The same list again while `next` names the same presses, so a reader repaints only when one came or went. */
function samePresses<T extends { id: number }>(last: readonly T[], next: readonly T[]) {
  return last.length === next.length && next.every((press, at) => press.id === last[at]?.id)
    ? last
    : next;
}

let taskPresses: readonly DrawnTask[] = [];
let steerPresses: readonly DrawnSteer[] = [];

/** The presses drawn over the home's tasks. */
export function drawnTaskPresses(s: Pick<ShellState, "presses">): readonly DrawnTask[] {
  taskPresses = samePresses(
    taskPresses,
    s.presses.filter((press): press is Press & DrawnTask => isTaskIntent(press.intent)),
  );
  return taskPresses;
}

/** The lines drawn at the end of the crewmates' transcripts. */
export function drawnSteers(s: Pick<ShellState, "presses">): readonly DrawnSteer[] {
  steerPresses = samePresses(
    steerPresses,
    s.presses.filter(
      (press): press is Press & DrawnSteer => !press.counted && isSteer(press.intent),
    ),
  );
  return steerPresses;
}

/**
 * Sends one change request and answers as its caller would hear it, except
 * that a lost answer is no error while the press is drawn: it stays until a
 * reading settles it, and `unconfirmed` runs if it was never made. Out of the
 * home's reach nothing is sent or drawn: it is refused here, in words.
 */
export async function sendPress<T>(
  send: () => Promise<T>,
  unconfirmed?: () => void,
): Promise<PressAnswer<T>> {
  const away = awayWords();
  if (away) throw new Error(away);
  const { answered, request } = sendWatched(send);
  const sent = request.id === undefined ? undefined : sentRequests.get(request.id);
  if (sent) sent.unconfirmed = unconfirmed;
  try {
    return { answer: await answered };
  } catch (error) {
    if (request.outcome !== "lost") throw error;
    if (sent?.drawn) return { lost: true, ended: sent.ended };
    throw new Error(m.phoneJoinUnconfirmed());
  }
}

/**
 * The same, for a change the window draws nothing of: its control works until
 * this answers with the home's own answer, or with why it was not made.
 */
export async function sendForAnswer<T>(send: () => Promise<T>): Promise<T> {
  const sent = await sendPress(send);
  if ("lost" in sent) throw new Error(m.phoneJoinUnconfirmed());
  return sent.answer;
}

/** Whether a press whose answer was lost may still put back what it took from its field. */
export function lostPressCarries({ presses }: Pick<ShellState, "presses">): boolean {
  return presses.some(
    (press) => press.state === "lost" && sentRequests.get(press.id)?.unconfirmed !== undefined,
  );
}

/**
 * The same, for a control that says a refusal in its own line: a lost press
 * answers once a reading settles it, as done or as the words that it could not
 * be confirmed, so the control stands as pressed until then.
 */
export async function sendChange<T extends { ok: boolean }>(
  send: () => Promise<T>,
): Promise<T | { ok: true; text: "" }> {
  const sent = await sendPress(send);
  if (!("lost" in sent)) return sent.answer;
  if ((await sent.ended) !== "unconfirmed") return { ok: true, text: "" };
  throw new Error(m.phoneJoinUnconfirmed());
}

const cardPressIds = (presses: readonly Press[]): string =>
  presses.flatMap(({ id, intent }) => (isCardIntent(intent) ? [id] : [])).join();

const taskIds = (presses: readonly Press[]): string[] =>
  presses.flatMap(({ intent }) => (isTaskIntent(intent) ? [intent.task] : []));

const crewIds = (presses: readonly Press[]): string[] =>
  presses.flatMap(({ intent }) => (isSteer(intent) ? [intent.task] : []));

const replyCards = (presses: readonly Press[]): string[] =>
  presses.flatMap(({ intent }) => (intent.kind === "reply" ? [intent.card] : []));

const keyedBy = <T>(values: Record<string, T>, keeps: (id: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(values).filter(([id]) => keeps(id)));

/** What this window keeps for each card, for the cards the home still has: a pressed card may come back. */
function keptFor(s: ShellState, homeCards: readonly Card[]): Partial<ShellState> {
  const cards = new Set(homeCards.map((card) => card.id));
  const has = (id: string) => cards.has(id);
  const held = new Set(s.records.map(heldEntryId));
  const hasEntry = (id: string) => cards.has(id) || held.has(id);
  return {
    pendingCardActions: keyedBy(s.pendingCardActions, has),
    cardActionErrors: keyedBy(s.cardActionErrors, has),
    cardAnswers: keyedBy(s.cardAnswers, has),
    reviewModelPicks: keyedBy(s.reviewModelPicks, has),
    buildSettings: keyedBy(s.buildSettings, has),
    allowPicks: keyedBy(s.allowPicks, has),
    unsentPicks: keyedBy(s.unsentPicks, has),
    broughtOver: keyedBy(s.broughtOver, has),
    cardDrags: keyedBy(s.cardDrags, hasEntry),
    menuReads: keyedBy(s.menuReads, hasEntry),
    closedThreadIds: s.closedThreadIds.filter(has),
    openedThreadIds: s.openedThreadIds.filter(has),
    requestColumns: keyedBy(s.requestColumns, hasEntry),
  };
}

/**
 * `holdOf` is handed in, not imported: the project focus it reads reaches the
 * store, which reads this file as it is built, so an import here would stop
 * every module that loads this file before the store.
 */
export function predictionSlice(
  set: ShellSet,
  get: ShellGet,
  holdOf: (s: ShellState) => (card: Card) => boolean,
): PredictionSlice {
  /** `pressing` names a task or crewmate no press waits on yet. */
  const homeOf = (
    s: ShellState,
    heard: Heard = {},
    pressing: readonly string[] = [],
  ): HomeLists => ({
    cards: heard.cards ?? homeCardsOf(s),
    threads: {
      // A thread asked for and not yet answered stands empty, which says nothing of its messages.
      ...keyedBy(s.threads, (id) => s.threadsLoaded[id] === true),
      ...s.homeThreads,
      ...(heard.thread ? { [heard.thread.cardId]: heard.thread.messages } : {}),
    },
    turn: heard.turn ? heard.turn.turn : homeTurnOf(s).turn,
    pages: heard.pages,
    running: (heard.running ?? s.homeRunning ?? { turn: s.firstmateTurn }).turn,
    tasks: {
      ...heldTasks([...taskIds(s.presses), ...pressing]),
      ...(heard.task ? { [heard.task.id]: [heard.task] } : {}),
    },
    crew: {
      ...heldCrew([...crewIds(s.presses), ...pressing]),
      ...(heard.crew ? { [heard.crew.taskId]: heard.crew } : {}),
    },
  });

  /** The last turn as drawn, while the home's own or a press over it moved. */
  const drawTurn = (
    s: ShellState,
    presses: readonly Press[],
    home: HomeLists,
    seq: number,
  ): Partial<ShellState> => {
    if (!s.homeTurn && !presses.some(({ intent }) => isTurnIntent(intent)))
      return home.turn === s.lastTurn && seq === s.lastTurnSeq
        ? {}
        : { lastTurn: home.turn, lastTurnSeq: seq };
    const lastTurn: ShownTurn | null = drawnTurn(home.turn, presses);
    return {
      lastTurn,
      // A message counts from its press, so the home's own round takes the drawn one's place where it stands.
      lastTurnSeq: seq + sendsIn(presses),
      homeTurn: lastTurn === home.turn ? null : { turn: home.turn, seq },
    };
  };

  /** The first mate's turn as drawn, while its own or an interrupt over it moved. */
  const drawRunning = (
    s: ShellState,
    presses: readonly Press[],
    { running }: HomeLists,
  ): Partial<ShellState> => {
    const firstmateTurn = drawnRunning(running, presses);
    if (firstmateTurn === running && !s.homeRunning && s.firstmateTurn === running) return {};
    return {
      firstmateTurn,
      homeRunning: firstmateTurn === running ? null : { turn: running },
    };
  };

  /** The threads as drawn, for the cards whose own thread or replies moved. */
  const drawThreads = (
    s: ShellState,
    presses: readonly Press[],
    home: HomeLists,
    heard: Heard,
  ): Partial<ShellState> => {
    const waiting = new Set(replyCards(presses));
    const moved = new Set([
      ...replyCards(s.presses),
      ...waiting,
      ...(heard.thread ? [heard.thread.cardId] : []),
    ]);
    if (moved.size === 0) return {};
    const threads = { ...s.threads };
    const homeThreads: Record<string, ThreadLine[]> = {};
    const grown = new Set<string>();
    for (const cardId of moved) {
      const own = home.threads[cardId] as ThreadLine[] | undefined;
      if (!own) continue;
      const lines = drawnThread(cardId, own, presses);
      if (lines.length > (s.threads[cardId]?.length ?? 0)) grown.add(cardId);
      threads[cardId] = lines;
      if (waiting.has(cardId)) homeThreads[cardId] = own;
    }
    return {
      threads,
      homeThreads,
      ...(heard.thread
        ? { threadsLoaded: { ...s.threadsLoaded, [heard.thread.cardId]: true as const } }
        : {}),
      // A line joining a thread the captain collapsed opens it again (his FI3-1130 answers):
      // the author answered, or his own reply went, and either is read beside the card.
      ...(grown.size > 0
        ? { closedThreadIds: s.closedThreadIds.filter((id) => !grown.has(id)) }
        : {}),
    };
  };

  /** The one step: what happened moves the ledger, and the window draws its lists again. */
  const advance = (
    event: PressEvent,
    heard: Heard = {},
    { began, released }: { began?: boolean; released?: ReleasedEvent } = {},
  ): void => {
    let home = homeOf(get(), heard);
    const first = stepLedger(get().presses, event, home);
    const then = released && stepLedger(first.presses, released, home);
    const presses = then?.presses ?? first.presses;
    const ended = [...first.ended, ...(then?.ended ?? [])];
    const arrived = ended.flatMap(({ press: { intent }, end }) =>
      end === "held" && intent.kind === "send" ? [intent] : [],
    );
    // The home takes a replaced message back as it saves the new one; only its next answer says so.
    for (const { replaces } of arrived)
      if (replaces) home = { ...home, turn: markedTakenBack(home.turn, replaces) };
    const newest = home.turn?.askId;
    const counted = began && newest !== undefined && newest === get().countedAsk;
    // A read that shows a message its own event has not told of yet counts it as that event would.
    const more = counted ? 0 : began ? 1 : arrived.length;
    const turnSeq = homeTurnOf(get()).seq + more;
    if (heard.cards) retainCardReadingPlaces(new Set(heard.cards.map((card) => card.id)));
    for (const { press, end } of ended) {
      if (end !== "held" || press.intent.kind !== "reply") continue;
      // The home's own line takes the place of the one drawn at the press, with no second entrance.
      const line = answeredBy(press, home.threads[press.intent.card] ?? []);
      if (line) noteMessageDrawn(line.id);
    }
    const back = ended.filter(
      ({ press, end }) =>
        (end === "refused" || end === "unconfirmed" || end === "undone" || end === "dropped") &&
        isCardIntent(press.intent) &&
        press.intent.kind !== "seen" &&
        press.intent.kind !== "bringBack",
    );
    let noticed = 0;
    set((s) => {
      const cards = home.cards as Card[];
      const drawn = drawnCards(cards, presses);
      const next: Partial<ShellState> = {
        presses,
        homeCards: drawn === cards ? null : cards,
        ...drawThreads(s, presses, home, heard),
        ...drawTurn(s, presses, home, turnSeq),
        ...drawRunning(s, presses, home),
        ...(more > 0 ? { countedAsk: newest ?? null } : {}),
      };
      if (!heard.cards && cardPressIds(s.presses) === cardPressIds(presses)) return next;
      const returning = new Set(
        back.flatMap(({ press: { intent } }) => (isCardIntent(intent) ? [intent.card] : [])),
      );
      const reconciled = reconcileStack(
        s,
        // A card a refusal returns is no arrival, so it never takes the stage by its own claim.
        drawn.map((card) => (returning.has(card.id) ? { ...card, holdsPlace: undefined } : card)),
        holdOf(s),
        typingInShownCard(),
      );
      noticed = reconciled.noticed;
      const after = { ...s, ...reconciled.state, cards: drawn };
      const front = shownEntry(after)?.id;
      const onStack = new Set(stackOf(after).map((entry) => entry.id));
      // One the captain took back comes to the front by their own press, so it is never new.
      const undone = new Set(
        back.flatMap(({ press: { intent }, end }) =>
          end === "undone" && isCardIntent(intent) ? [intent.card] : [],
        ),
      );
      const returned = [...new Set([...s.returnedCardIds, ...returning])].filter(
        (id) => id !== front && onStack.has(id) && !undone.has(id),
      );
      return {
        ...next,
        ...(heard.cards ? keptFor({ ...s, ...next }, cards) : {}),
        cards: drawn,
        ...reconciled.state,
        returnedCardIds: returned,
        unreadCardIds: [...new Set([...reconciled.state.unreadCardIds, ...returned])],
      };
    });
    // A card landed behind the shown one: the character's notice pulse, a
    // side channel like the emotes - never shell state.
    if (noticed > 0) requestCharacterNotice();
    for (const one of ended) finish(one);
    for (const { id, state } of presses) {
      const sent = sentRequests.get(id);
      if (state === "accepted" && sent?.outcome && !sent.timer) waitForList(id, sent);
    }
    // A lost press behind one that just ended was not read about: only the first on its place is.
    if (
      ended.some(({ press }) =>
        presses.some((next) => next.state === "lost" && sharePlace(press, next)),
      )
    )
      get().confirmLost();
  };

  /** What an ended press leaves behind: nothing, unless it was not made. */
  const finish = ({ press, end }: EndedPress): void => {
    const sent = sentRequests.get(press.id);
    clearTimeout(sent?.timer);
    sent?.settle(end);
    // A list may show a press before its answer comes: the answer still tells its sender what became of it.
    if (sent?.outcome && !get().presses.some(({ id }) => id === press.id))
      sentRequests.delete(press.id);
    const { intent } = press;
    if ((end !== "refused" && end !== "unconfirmed") || intent.kind === "seen") return;
    if (end === "unconfirmed") {
      const words = m.phoneJoinUnconfirmed();
      sent?.unconfirmed?.();
      if (intent.kind === "takeBack" || intent.kind === "tryAgain" || isInterrupt(intent))
        set({ pressNotice: { message: true, words } });
      if (!isCardIntent(intent) && intent.kind !== "reply") return;
      if (intent.kind === "reply")
        set((s) => ({ replyErrors: { ...s.replyErrors, [intent.card]: words } }));
      else if (intent.kind === "bringBack") set({ pressNotice: { card: intent.card, words } });
      else set((s) => ({ cardActionErrors: { ...s.cardActionErrors, [intent.card]: words } }));
    }
    if (!isCardIntent(intent) || intent.kind === "bringBack") return;
    if (!stackOf(get()).some((entry) => entry.id === intent.card)) return;
    // The card comes back in front, to say why, unless the captain went on to something else.
    if (sent && !sent.together && pressesSoFar() === sent.pressesThen)
      get().focusCard(intent.card, sent.pressesThen);
    else requestCharacterNotice();
  };

  /**
   * Lets an accepted press go once `PRESS_WAIT_MS` pass with no list showing
   * it. Its answer may have gone ahead of the very list that does, which a slow
   * link takes minutes to bring, so while one is on its way the wait starts over,
   * as it does while the window reads the cards again after a drop that ended
   * with no replay, until that read lands or fails.
   */
  const waitForList = (id: number, sent: Sent): void => {
    sent.timer = setTimeout(() => {
      const { cardsSnapshotLoaded, cardsReadFailed } = get();
      if (linkNow().behind || (!cardsSnapshotLoaded && !cardsReadFailed)) waitForList(id, sent);
      else advance({ kind: "waited", id });
    }, PRESS_WAIT_MS);
  };

  /** What an earlier press on these cards was answered with no longer stands once they are pressed or answered again. */
  const clearWords = (sent: readonly { event: SentEvent }[]): void => {
    const again = new Set(
      sent.flatMap(({ event: { press } }) =>
        press && "card" in press && press.kind !== "seen" ? [press.card] : [],
      ),
    );
    const tasks = new Set(
      sent.flatMap(({ event: { press } }) =>
        press && "task" in press && press.kind !== "steer" ? [press.task] : [],
      ),
    );
    // A notice that names no card or task is about the messages or the first mate's turn.
    const message = sent.some(
      ({ event: { press } }) => press && !("card" in press) && !("task" in press),
    );
    if (again.size === 0 && tasks.size === 0 && !message) return;
    set((s) => {
      const { card, task, message: said } = s.pressNotice ?? {};
      const stale = (card && again.has(card)) || (task && tasks.has(task)) || (message && said);
      return {
        ...(again.size > 0
          ? { cardActionErrors: keyedBy(s.cardActionErrors, (id) => !again.has(id)) }
          : {}),
        pressNotice: stale ? null : s.pressNotice,
      };
    });
  };

  const draw = (sent: readonly { event: SentEvent; at: number }[]): void => {
    clearWords(sent);
    const pressing = sent.flatMap(({ event: { press } }) =>
      press && "task" in press ? [press.task] : [],
    );
    const home = homeOf(get(), {}, pressing);
    const pressed: Press[] = [];
    for (const { event, at } of sent) {
      const press =
        event.press &&
        drawnPress(event.press, event.id, at, home, [...get().presses, ...pressed], namedTaskPress);
      if (!press) continue;
      const request = sentRequests.get(event.id);
      if (request) request.drawn = true;
      pressed.push(press);
    }
    if (pressed.length > 0) advance({ kind: "pressed", presses: pressed });
  };
  awayWords = () => {
    const { thisMac } = get();
    return isView(thisMac) && thisMac.contact !== "in-reach" ? changesOffWords(thisMac) : null;
  };
  drawGathered = draw;

  /** Rings when the time is up; a rest or an end of the wait stops it. */
  const armWait = (): void => {
    clearTimeout(waitTimer);
    const waiting = get().waitingPress;
    if (waiting && waiting.since !== null)
      waitTimer = setTimeout(
        () => stepHeld({ kind: "time" }),
        Math.max(1, waitLeft(waiting, performance.now())),
      );
  };

  /** Sends a press whose wait is over: its request's own press is drawn before the waiting one goes, so nothing moves. */
  const sendHeld = (hold: Held): Promise<void> => {
    pressesAtHold = hold.pressesThen;
    let answered: Promise<unknown>;
    try {
      answered = hold.send();
    } finally {
      pressesAtHold = undefined;
    }
    advance({ kind: "released", id: hold.id, end: "sent" });
    return answered.then(
      () => {},
      () => {},
    );
  };

  const undoHeld = (hold: Held): void => {
    // A list pressed down to its last card gave way to that card, open (`LIST_LEAST`).
    const gaveWay = stackOf(get()).length < LIST_LEAST;
    advance({ kind: "released", id: hold.id, end: "undone" });
    hold.ended();
    const index = stackOf(get()).findIndex((entry) => entry.id === hold.card.id);
    // Put aside in another window meanwhile: it is back there, and Undo sends nothing.
    if (index < 0) return;
    if (get().view !== "home") set({ view: "home" });
    if (hold.listed && gaveWay && stackOf(get()).length >= LIST_LEAST) set({ listOpen: false });
    if (hold.listed && listRests(get())) get().lightListRow(index);
    else get().focusCard(hold.card.id, pressesSoFar(), true);
  };

  /** A dropped press's card is back already, with the list or the link's word that ended it. */
  const endDropped = (hold: Held, why: DropReason): void => {
    if (why === "forgotten") {
      hold.ended();
      return;
    }
    const { id, lifecycle } = hold.card;
    const words =
      why === "changed"
        ? m.phoneCardsSwipeNotSentChanged()
        : why === "closed"
          ? m.phoneCardsSwipeNotSentClosed()
          : linkLostWords(get().thisMac);
    const now = homeCardsOf(get()).find((card) => card.id === id);
    // Another question under the same id is not what was pressed, so it says nothing of the press.
    if (!now || (lifecycle !== undefined && now.lifecycleId !== lifecycle)) {
      set({ pressNotice: { card: null, words } });
      hold.ended(words);
      return;
    }
    hold.ended();
    set((s) => ({ cardActionErrors: { ...s.cardActionErrors, [id]: words } }));
    if (!stackOf(get()).some((entry) => entry.id === id)) return;
    if (pressesSoFar() === hold.pressesThen) get().focusCard(id, hold.pressesThen);
    else requestCharacterNotice();
  };

  /** Does what the wait says, in order; settles once what it sent has been answered. */
  const obey = (out: readonly WaitOutput[], hold: Held | null): Promise<void> => {
    let sent = Promise.resolve();
    for (const one of out) {
      if (!hold || one.press !== String(hold.id)) continue;
      if (one.do === "send") sent = sendHeld(hold);
      else if (one.do === "back") undoHeld(hold);
      else {
        advance({ kind: "released", id: hold.id, end: "dropped" });
        endDropped(hold, one.why);
      }
    }
    return sent;
  };

  /** One step of the wait (./pressWait.ts) for the press held now. */
  const stepHeld = (event: WaitEvent): Promise<void> => {
    const before = get().waitingPress;
    const { waiting, out } = stepWait(before, event, performance.now());
    if (waiting === before && out.length === 0) {
      if (event.kind === "time") armWait();
      return Promise.resolve();
    }
    const hold = held;
    if (!waiting) held = null;
    set({ waitingPress: waiting && before ? { ...waiting, label: before.label } : null });
    armWait();
    return obey(out, hold);
  };

  const hold = (press: PressHold): boolean => {
    const id = -(holdIds + 1);
    const at = Date.now();
    const drawnAs = drawnPress(press.change, id, at, homeOf(get()), get().presses, namedTaskPress);
    if (!drawnAs) return false;
    const { waiting, out } = stepWait(
      get().waitingPress,
      { kind: "press", press: String(id), card: press.card, waits: true },
      performance.now(),
    );
    // Its card already waits: the press is an echo, and ends as nothing.
    if (waiting?.press !== String(id)) {
      press.ended();
      return true;
    }
    holdIds += 1;
    const earlier = held;
    held = null;
    void obey(out, earlier);
    held = { ...press, id, pressesThen: pressesSoFar(), listed: listRests(get()) };
    set((s) => ({
      waitingPress: { ...waiting, label: press.label },
      cardActionErrors: keyedBy(s.cardActionErrors, (card) => card !== press.card.id),
      pressNotice: s.pressNotice?.card === press.card.id ? null : s.pressNotice,
    }));
    advance({ kind: "pressed", presses: [{ ...drawnAs, state: "waiting" }] });
    armWait();
    // What changed between the press and here is told now, not when the time is up.
    void stepHeld({ kind: "cards", cards: homeCardsOf(get()).map(waitCardOf) });
    if (linkNow().off !== null) void stepHeld({ kind: "unreachable" });
    // The panel over another app goes with its last card, and Undo with it (docs/card-overlay.md).
    if (isCardOverlayPage() && stackOf(get()).length === 0) void stepHeld({ kind: "leave" });
    return true;
  };

  /** Reads the conversation back to each message of a lost Try again that the last turn does not hold. */
  const readTries = async (): Promise<void> => {
    let sought = get().presses.flatMap(({ state, intent }) =>
      state === "lost" &&
      intent.kind === "tryAgain" &&
      !turnHolds(homeTurnOf(get()).turn, intent.ask)
        ? [intent.ask]
        : [],
    );
    if (sought.length === 0) return;
    const reading = askingFor("pages");
    const pages: ConversationRound[] = [];
    let before: ConversationCursor | undefined;
    do {
      const { rounds, more } = await window.infinitary.conversation.thread({
        limit: CONVERSATION_PAGE_MAX,
        ...(before ? { before } : {}),
      });
      pages.push(...rounds);
      sought = sought.filter((ask) => !rounds.some((round) => roundHolds(round, ask)));
      const oldest = rounds.at(-1);
      before = more && oldest ? { at: oldest.at, id: oldest.id } : undefined;
    } while (sought.length > 0 && before);
    get().noteReading(reading, { pages });
    // One that was made stays drawn until an open conversation has read its own page again.
    if (drawnTries(get()).length > 0) set((s) => ({ lastTurnReplySeq: s.lastTurnReplySeq + 1 }));
  };

  return {
    presses: [],
    homeCards: null,
    homeThreads: {},
    homeTurn: null,
    homeRunning: null,
    countedAsk: null,
    returnedCardIds: [],
    pressNotice: null,
    dismissPressNotice: () => set({ pressNotice: null }),
    showPressNotice: (pressNotice) => set({ pressNotice }),
    waitingPress: null,
    holdPress: hold,
    undoPress: () => void stepHeld({ kind: "undo" }),
    restOnUndo: (on) => void stepHeld({ kind: "rest", on }),
    pressGoesNow: (cardId) =>
      void stepHeld({ kind: "press", press: "now", card: { id: cardId }, waits: false }),
    letPressGo: () => stepHeld({ kind: "leave" }),
    dropWaitingPress: () => void stepHeld({ kind: "unreachable" }),
    followChange: (event) => {
      noteChange(event);
      if (event.phase === "sent") {
        let settle: Sent["settle"] = () => {};
        const ended = new Promise<PressEnd>((resolve) => {
          settle = resolve;
        });
        sentRequests.set(event.id, {
          drawn: false,
          ended,
          settle,
          pressesThen: pressesAtHold ?? pressesSoFar(),
          together: gathering !== null,
        });
        const one = { event, at: Date.now() };
        if (gathering) gathering.push(one);
        else draw([one]);
        return;
      }
      const sent = sentRequests.get(event.id);
      if (!sent) return;
      sent.outcome = event.outcome;
      const press = get().presses.find(({ id }) => id === event.id);
      if (!press) {
        sentRequests.delete(event.id);
        return;
      }
      advance({ kind: "settled", id: event.id, outcome: event.outcome, readings });
      // A reading asked for from here on also tells an earlier lost line from this one's.
      if (get().presses.some((other) => other.state === "lost" && sharePlace(press, other)))
        get().confirmLost();
    },
    applyCards: (cards, reading) => {
      const { out } = stepWait(
        get().waitingPress,
        { kind: "cards", cards: cards.map(waitCardOf) },
        performance.now(),
      );
      const [dropped] = out;
      const hold = held;
      if (dropped?.do !== "drop" || !hold) {
        advance({ kind: "heard", reading }, { cards });
        return;
      }
      // One move: the list that ends the wait also draws its card again.
      held = null;
      set({ waitingPress: null });
      armWait();
      advance(
        { kind: "heard", reading },
        { cards },
        { released: { kind: "released", id: hold.id, end: "dropped" } },
      );
      endDropped(hold, dropped.why);
    },
    applyThread: (cardId, messages, reading) =>
      advance({ kind: "heard", reading }, { thread: { cardId, messages } }),
    applyTurn: (
      turn,
      { began, reading, answered }: { began?: true; reading?: Reading; answered?: true } = {},
    ) => {
      if (answered) turnTold();
      if (reading) turnReadAt = reading.asked;
      advance({ kind: "heard", reading }, { turn: { turn } }, { began: began === true });
    },
    applyRunning: (turn, reading) => advance({ kind: "heard", reading }, { running: { turn } }),
    heardPage: (pages) => {
      if (drawnTries(get()).length > 0) advance({ kind: "heard" }, { pages });
    },
    heardTasks: () => {
      if (get().presses.some(({ intent }) => isTaskIntent(intent) || isSteer(intent)))
        advance({ kind: "heard" });
    },
    noteReading: (reading, heard) => {
      const { turn } = homeTurnOf(get());
      let marked = turn;
      // No push tells of a take back or a Try again, so the reading's word is the only one that marks it.
      for (const { intent } of heard.turn ? get().presses : []) {
        if (intent.kind !== "takeBack" && intent.kind !== "tryAgain") continue;
        if (turnEvidence(intent, heard.turn?.turn ?? null) !== "holds") continue;
        marked =
          intent.kind === "takeBack"
            ? markedTakenBack(marked, intent.ask)
            : markedTriedAgain(marked, intent.ask);
      }
      if (marked !== turn) get().applyTurn(marked);
      advance({ kind: "heard", reading, overtaken: homeOf(get(), heard) });
    },
    confirmLost: () => {
      const lost = get().presses.filter((press) => press.state === "lost");
      if (lost.length === 0) return;
      if (confirming) {
        lostMeanwhile = true;
        return;
      }
      confirming = true;
      clearTimeout(confirmAgain);
      const reads = [...new Set(replyCards(lost))].map((cardId) =>
        askThread(get, cardId, () => window.infinitary.cards.thread(cardId)),
      );
      if (cardPressIds(lost) !== "") reads.push(readCardsAgain(get));
      if (lost.some(({ intent }) => isTurnIntent(intent)))
        reads.push(get().loadLastTurn().then(readTries));
      if (lost.some(({ intent }) => isInterrupt(intent))) reads.push(get().loadFirstmateBusy());
      for (const id of new Set(taskIds(lost))) {
        const reading = askingFor({ task: id });
        reads.push(
          window.infinitary.tasks.detail(id).then((task) => get().noteReading(reading, { task })),
        );
      }
      for (const id of new Set(crewIds(lost))) {
        const reading = askingFor({ crew: id });
        reads.push(
          window.infinitary.plugins.read("tasks.crewmate", { id }, {}).then((crew) => {
            get().noteReading(reading, { crew: crew as CrewTranscript });
          }),
        );
      }
      void Promise.allSettled(reads).then(() => {
        confirming = false;
        if (lostMeanwhile) {
          lostMeanwhile = false;
          get().confirmLost();
          return;
        }
        // Still out of reach, or behind an earlier press on the same card: asked again, so none waits for good.
        if (get().presses.some((press) => press.state === "lost"))
          confirmAgain = setTimeout(() => get().confirmLost(), PRESS_WAIT_MS);
      });
    },
    forgetCards: () => {
      void stepHeld({ kind: "forget" });
      for (const sent of sentRequests.values()) {
        clearTimeout(sent.timer);
        sent.settle("unconfirmed");
      }
      sentRequests.clear();
      const { homeRunning } = get();
      set({
        ...(homeRunning ? { firstmateTurn: homeRunning.turn, homeRunning: null } : {}),
        presses: [],
        homeCards: null,
        homeThreads: {},
        homeTurn: null,
        countedAsk: null,
        returnedCardIds: [],
        pressNotice: null,
        cards: [],
        threads: {},
        threadsLoaded: {},
        menuReads: {},
      });
    },
  };
}

/** Draws every press `send` makes in one move. */
export function pressTogether(send: () => void): void {
  if (gathering) {
    send();
    return;
  }
  const gathered: { event: SentEvent; at: number }[] = [];
  gathering = gathered;
  try {
    send();
  } finally {
    gathering = null;
    drawGathered(gathered);
  }
}
