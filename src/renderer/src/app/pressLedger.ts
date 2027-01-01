import type { Card, CardMessage } from "@shared/cards";
import type { ChangePress, ReplyLine, ReplyPress, TaskPress } from "@shared/changePresses";
import type { ConversationRound } from "@shared/conversation";
import type { CrewTranscript } from "@shared/crewTranscript";
import type { FirstmateTurnView } from "@shared/firstmateTurn";
import { type CardIntent, cardEvidence, foldCards, type IntentEvidence } from "@shared/intents";
import type { LastTurn } from "@shared/lastTurn";
import {
  type SteerIntent,
  steerEvidence,
  steersIn,
  type TaskIntent,
  taskEvidence,
  taskFacet,
} from "@shared/taskIntents";
import type { TaskDetail, TaskView } from "@shared/tasks";
import {
  foldRunning,
  foldTurn,
  type InterruptIntent,
  interruptEvidence,
  type ShownTurn,
  type TurnIntent,
  turnAfter,
  turnEvidence,
  turnHolds,
  turnMark,
} from "@shared/turnIntents";
import { type HeldPress, type PressEnd, type StepEvent, stepPresses } from "./pressSteps";

/**
 * The window's press ledger (primitives/predicted-changes.md): each press the
 * home has not yet shown, in the order sent. Pure: it holds no list of its own
 * and sends nothing. The home's last lists stay as they came, and what the
 * window draws is those lists with these presses folded over them, so taking a
 * press back is dropping it.
 */

/** How long an accepted press waits for a list that shows it, as the phone's serve watchdog does. */
export const PRESS_WAIT_MS = 15_000;

/** A reply, held once its thread has more of the captain's messages than `before`. */
export type ReplyIntent = ReplyPress & { before: number };

export type Press = HeldPress & {
  /** The change request's own number, unique in this window. */
  id: number;
  intent: CardIntent | ReplyIntent | TurnIntent | InterruptIntent | TaskIntent | SteerIntent;
  /** When it was pressed, which a reply's line carries. */
  at: number;
};

/** One reading of a task; its record's carries what happened to it as well. */
type HeldTask = TaskView & Partial<Pick<TaskDetail, "events">>;

/** What the home last said, untouched. */
export type HomeLists = {
  cards: readonly Card[];
  /** Only threads this window has read. */
  threads: Readonly<Record<string, readonly CardMessage[]>>;
  /** The last turn above the message box. */
  turn: LastTurn | null;
  /** Rounds of the conversation just read, which may hold a message older than the last turn's. */
  pages?: readonly ConversationRound[] | undefined;
  /** The first mate's turn, which an interrupt would end; undefined until told of. */
  running?: FirstmateTurnView | null | undefined;
  /** Each pressed task as every read of it still open holds it: its row on a board, its record. */
  tasks: Readonly<Record<string, readonly HeldTask[]>>;
  /** The transcript of each pressed crewmate that is open. */
  crew: Readonly<Record<string, CrewTranscript>>;
};

/**
 * A list this window asked for, by its place in the window's count of
 * readings: one asked for after an answer was lost says whether that change was
 * made. A push says nothing of the kind, since the home may have sent it before.
 */
export type Reading = {
  of:
    | "cards"
    | "turn"
    | "pages"
    | "running"
    | { thread: string }
    | { task: string }
    | { crew: string };
  asked: number;
};

export type PressEvent =
  | Exclude<StepEvent<Press>, { kind: "heard" }>
  /** `overtaken` is what a reading said when a push took its place, so the home's lists are not it. */
  | { kind: "heard"; reading?: Reading | undefined; overtaken?: HomeLists };

export type EndedPress = { press: Press; end: PressEnd };

type Intent = Press["intent"];

const isReply = (intent: Intent): intent is ReplyIntent => intent.kind === "reply";
export const isTurnIntent = (intent: Intent): intent is TurnIntent =>
  intent.kind === "send" || intent.kind === "takeBack" || intent.kind === "tryAgain";
export const isInterrupt = (intent: Intent): intent is InterruptIntent =>
  intent.kind === "interruptTurn";
export const isSteer = (intent: Intent): intent is SteerIntent => intent.kind === "steer";
export const isTaskIntent = (intent: Intent): intent is TaskIntent =>
  "task" in intent && intent.kind !== "steer";
export const isCardIntent = (intent: Intent): intent is CardIntent =>
  "card" in intent && intent.kind !== "reply";

/** Presses on one target settle in the order made; the parts of one card, or of one task, are apart. */
function targetOf({ intent }: Press): string {
  if (isReply(intent)) return `thread:${intent.card}`;
  if (isSteer(intent)) return `steer:${intent.task}`;
  if (isTaskIntent(intent)) return `${taskFacet(intent.kind)}:${intent.task}`;
  if (isTurnIntent(intent)) return intent.kind === "send" ? "send" : `${intent.kind}:${intent.ask}`;
  if (isInterrupt(intent)) return `running:${intent.turn}`;
  return `${intent.kind === "seen" ? "seen" : "place"}:${intent.card}`;
}

/** Whether two presses settle in the order made. */
export const sharePlace = (one: Press, other: Press): boolean => targetOf(one) === targetOf(other);

/** What a reading that settles a lost press is a reading of. */
function readingOf(intent: Intent): Reading["of"] {
  if (isReply(intent)) return { thread: intent.card };
  if (isSteer(intent)) return { crew: intent.task };
  if (isTaskIntent(intent)) return { task: intent.task };
  if (isInterrupt(intent)) return "running";
  return isTurnIntent(intent) ? "turn" : "cards";
}

/** A line joins a list whose lines are only counted, so one more of them may be a later press's. */
const isLine = (intent: Intent): boolean =>
  isReply(intent) || isSteer(intent) || intent.kind === "send";

const placeOf = (of: Reading["of"]): string =>
  typeof of === "string" ? of : Object.entries(of).flat().join(":");

const captainWords = (messages: readonly CardMessage[]): number =>
  messages.filter((message) => message.who === "captain").length;

/** The cards a press under way takes off the stage. */
export const pressedAway = (presses: readonly Press[]): string[] => [
  ...new Set(
    presses.flatMap(({ intent }) =>
      intent.kind === "close" || intent.kind === "choose" || intent.kind === "putAside"
        ? [intent.card]
        : [],
    ),
  ),
];

/**
 * Whether a press may still bring back the card it took off the stage, or, with that card gone
 * from the home's list, give back what the press carried (`CardSlice.awaitedPresses`).
 */
export const pressUnderWay = (s: {
  presses: readonly Press[];
  awaitedPresses: readonly unknown[];
}): boolean => pressedAway(s.presses).length > 0 || s.awaitedPresses.length > 0;

/** Where the captain's message that answered a held reply stands among the thread's. */
export function answeredBy(
  press: Press,
  messages: readonly CardMessage[],
): CardMessage | undefined {
  if (!isReply(press.intent)) return undefined;
  return messages.filter((message) => message.who === "captain")[press.intent.before];
}

/** Whether any open read holds what the press changes, so its evidence can come by itself. */
function isHeld(intent: Intent, home: HomeLists): boolean {
  if (isTaskIntent(intent)) return (home.tasks[intent.task] ?? []).length > 0;
  return !isSteer(intent) || home.crew[intent.task] !== undefined;
}

/**
 * A task shows in several places, each read on its own: a press stays drawn
 * until none of them lacks it, so no place shows the old state again.
 */
function taskEvidenceAcross(intent: TaskIntent, readings: readonly TaskView[]): IntentEvidence {
  const said = readings.map((task) => taskEvidence(intent, task));
  if (said.length === 0 || said.includes("lacks")) return "lacks";
  return said.includes("holds") ? "holds" : "void";
}

function evidenceOf({ intent }: Press, home: HomeLists): IntentEvidence {
  if (isTaskIntent(intent)) return taskEvidenceAcross(intent, home.tasks[intent.task] ?? []);
  if (isTurnIntent(intent)) return turnEvidence(intent, home.turn, home.pages);
  if (isInterrupt(intent)) return interruptEvidence(intent, home.running);
  if (isSteer(intent)) {
    const transcript = home.crew[intent.task];
    return transcript ? steerEvidence(intent, transcript) : "lacks";
  }
  if (!isReply(intent)) return cardEvidence(intent, home.cards);
  const thread = home.threads[intent.card];
  if (thread && captainWords(thread) > intent.before) return "holds";
  return home.cards.some((card) => card.id === intent.card) ? "lacks" : "void";
}

function readSince(press: Press, reading: Reading | undefined): boolean {
  if (!reading || press.answeredAt === undefined || reading.asked <= press.answeredAt) return false;
  if (reading.of === "pages") return press.intent.kind === "tryAgain";
  return placeOf(reading.of) === placeOf(readingOf(press.intent));
}

/** Whether what was read holds the message a Try again is about: one older than the last turn's two is only on a page. */
const speaksOf = (intent: Intent, read: HomeLists): boolean =>
  intent.kind !== "tryAgain" || read.pages !== undefined || turnHolds(read.turn, intent.ask);

/** Whether the one more line a reading shows is this lost press's own, or a later one's; nothing while neither is told. */
function lineOf(
  press: Press,
  presses: readonly Press[],
  reading: Reading | undefined,
  read: HomeLists,
): "held" | "unconfirmed" | undefined {
  if (press.state !== "lost" || !readSince(press, reading)) return undefined;
  const later = presses
    .slice(presses.indexOf(press) + 1)
    .filter((other) => !other.counted && sharePlace(press, other));
  if (later.every((other) => evidenceOf(other, read) === "holds")) return "held";
  // One made before the reading and missing from it is the line the reading counts, so this one is not there.
  if (later.some((other) => other.state === "accepted" && readSince(other, reading)))
    return "unconfirmed";
  return later.every((other) => other.state === "lost" && readSince(other, reading))
    ? "held"
    : undefined;
}

/** What `reading` says came of a lost press, over what it `read`: the home's lists, or what a push took the place of. */
function sinceLost(
  press: Press,
  presses: readonly Press[],
  home: HomeLists,
  reading: Reading | undefined,
  read: HomeLists,
): PressEnd | { shownBy: number } | undefined {
  if (!reading || !readSince(press, reading) || !speaksOf(press.intent, read)) return undefined;
  const seen = evidenceOf(press, read);
  if (seen === "lacks") {
    // The place stands as a later press there asked, so what came of this one is past telling and past asking.
    const passed = presses
      .slice(presses.indexOf(press) + 1)
      .some((later) => sharePlace(press, later) && evidenceOf(later, read) === "holds");
    return passed ? "void" : "unconfirmed";
  }
  const line = isLine(press.intent) ? lineOf(press, presses, reading, read) : "held";
  if (line !== "held") return line;
  // The push may be the older of the two: a press the reading shows is made, and its list is on the way.
  if (isHeld(press.intent, home)) return { shownBy: reading.asked };
  return seen === "holds" ? "held" : "void";
}

/** Where a later message, reply or line on the same target now stands, one ahead of it having gone. */
function movedUp(later: Intent, gone: Intent, end: PressEnd, home: HomeLists): Intent {
  if (isReply(gone))
    return end !== "held" && isReply(later) && later.card === gone.card
      ? { ...later, before: later.before - 1 }
      : later;
  if (isSteer(gone))
    return end !== "held" && isSteer(later) && later.task === gone.task
      ? { ...later, before: later.before - 1 }
      : later;
  if (gone.kind !== "send" || later.kind !== "send") return later;
  // The next message follows the one that arrived, or what the gone one would have followed.
  const arrived = end === "held" ? turnAfter(gone.before, home.turn) : undefined;
  return { ...later, before: arrived ?? gone.before };
}

/** `presses` without `gone`, whose place on its target the later ones there take. */
function without(presses: readonly Press[], gone: Press, end: PressEnd, home: HomeLists): Press[] {
  const at = presses.indexOf(gone);
  return presses.flatMap((press, index) => {
    if (press === gone) return [];
    const intent = index > at ? movedUp(press.intent, gone.intent, end, home) : press.intent;
    return [intent === press.intent ? press : { ...press, intent }];
  });
}

/** One thing that happened, and the presses it ended, over the home's lists as they now stand. */
export function stepLedger(
  before: readonly Press[],
  event: PressEvent,
  home: HomeLists,
): { presses: readonly Press[]; ended: EndedPress[] } {
  const heard = event.kind === "heard" ? event : undefined;
  const reading = heard?.reading;
  const read = heard?.overtaken ?? home;
  return stepPresses<Press>(before, event, {
    targetOf,
    evidenceOf: (press) => evidenceOf(press, home),
    sinceLost: (press, presses) => sinceLost(press, presses, home, reading, read),
    // A sighting is the window's own report: one the home may not have goes again by itself.
    letsGo: (press) => press.intent.kind === "seen",
    without: (presses, gone, end) => without(presses, gone, end, home),
    lines: {
      isLine: ({ intent }) => isLine(intent),
      ownLine: (press, presses) => lineOf(press, presses, reading, read),
    },
  });
}

/** The newest time the home has put on a task, on its own clock, in any reading of it held. */
function newestStamp(readings: readonly HeldTask[]): number {
  return Math.max(
    ...readings.flatMap(({ updatedAt, events }) => [
      updatedAt,
      ...(events ?? []).map(({ at }) => at),
    ]),
  );
}

/**
 * The press as the window draws it: named by the card it stood on, or nothing
 * where the home alone can say what comes of it. A request's open-browser
 * choice keeps its card up beside the page (docs/task-browser.md, "The request
 * beside the page"), and a reply, a line to a crewmate or a change to a task
 * is drawn only over what this window has read. `named` adds what a task
 * press's request leaves out.
 */
export function drawnPress(
  change: ChangePress,
  id: number,
  at: number,
  home: HomeLists,
  pending: readonly Press[],
  named: (press: TaskPress, task: TaskView, cards: readonly Card[]) => TaskIntent,
): Press | undefined {
  const drawn = (intent: Intent): Press => ({ id, at, state: "sent", intent });
  const ahead = (of: (intent: Intent) => boolean) =>
    pending.filter(({ intent, counted }) => !counted && of(intent)).length;
  if (change.kind === "send") return drawn({ ...change, before: turnMark(home.turn) });
  if (change.kind === "takeBack" || change.kind === "tryAgain" || change.kind === "interruptTurn")
    return drawn(change);
  if (change.kind === "steer") {
    const transcript = home.crew[change.task];
    if (transcript) {
      const waiting = ahead((intent) => isSteer(intent) && intent.task === change.task);
      return drawn({ ...change, before: steersIn(transcript) + waiting });
    }
    // With no lines to count yet, it stands behind the last one sent, or behind all the home had stamped.
    const last = pending
      .flatMap(({ intent }) => (isSteer(intent) && intent.task === change.task ? [intent] : []))
      .at(-1);
    if (last) return drawn({ ...change, before: last.before + 1, since: last.since });
    const readings = home.tasks[change.task];
    return readings?.length
      ? drawn({ ...change, before: 0, since: newestStamp(readings) })
      : undefined;
  }
  if ("task" in change) {
    const task = home.tasks[change.task]?.[0];
    return task && drawn(named(change, task, home.cards));
  }
  const card = home.cards.find((entry) => entry.id === change.card);
  if (!card) return undefined;
  if (change.kind === "reply") {
    const thread = home.threads[change.card];
    if (!thread) return undefined;
    const waiting = ahead((intent) => isReply(intent) && intent.card === change.card);
    return drawn({ ...change, before: captainWords(thread) + waiting });
  }
  const { action, corner, ...intent } = change;
  if (intent.kind === "seen" || intent.kind === "bringBack") return drawn(intent);
  const effect = card.actions.find((entry) => entry.id === action)?.effect;
  if (effect?.kind === "open" && effect.target === "browser" && !effect.savedSignIn)
    return undefined;
  return drawn({
    // The minus sends a close, which the home answers by putting the card aside (`Card.corner`).
    kind: corner && card.corner?.operation === "aside" ? "putAside" : intent.kind,
    card: card.id,
    lifecycle: card.lifecycleId,
    offer: card.offerId,
  });
}

/** The presses drawn over the cards, in the order sent. */
export function cardIntents(presses: readonly Press[]): CardIntent[] {
  return presses.flatMap(({ intent }) => (isCardIntent(intent) ? [intent] : []));
}

/** The cards the window draws; the home's own list, itself, while no press is drawn over it. */
export function drawnCards(cards: Card[], presses: readonly Press[]): Card[] {
  const intents = cardIntents(presses);
  return intents.length > 0 ? foldCards(cards, intents) : cards;
}

/** A thread's line: one of the home's messages, or a reply on its way there. */
export type ThreadLine = CardMessage & Pick<ReplyLine, "pictures"> & { sending?: true };

/** The thread the window draws; the home's own, itself, while no reply waits under it. */
export function drawnThread(
  cardId: string,
  messages: ThreadLine[],
  presses: readonly Press[],
): ThreadLine[] {
  const waiting = presses.flatMap(({ id, at, intent, counted }): ThreadLine[] =>
    !counted && isReply(intent) && intent.card === cardId
      ? // The home numbers its messages from one, so no line of its own has this id.
        [{ ...intent.line, id: -id, cardId, who: "captain", at, sending: true }]
      : [],
  );
  return waiting.length > 0 ? [...messages, ...waiting] : messages;
}

/** The last turn the window draws; the home's own, itself, while no message or take back is drawn over it. */
export function drawnTurn(turn: LastTurn | null, presses: readonly Press[]): ShownTurn | null {
  return foldTurn(
    turn,
    presses.flatMap(({ intent, counted }) => (!counted && isTurnIntent(intent) ? [intent] : [])),
  );
}

/** The first mate's turn as the window draws it; the home's own, itself, while no interrupt is drawn over it. */
export const drawnRunning = (
  running: FirstmateTurnView | null | undefined,
  presses: readonly Press[],
): FirstmateTurnView | null | undefined =>
  foldRunning(
    running,
    presses.flatMap(({ intent }) => (isInterrupt(intent) ? [intent] : [])),
  );

/** How many messages wait above the home's newest. */
export const sendsIn = (presses: readonly Press[]): number =>
  presses.filter(({ intent, counted }) => !counted && intent.kind === "send").length;
