import type { ConversationRound } from "./conversation";
import type { FirstmateTurnView } from "./firstmateTurn";
import type { IntentEvidence } from "./intents";
import type { LastRound, LastTurn } from "./lastTurn";

/**
 * The messages' half of the intent table (./intents.ts): the last turn above
 * the message box with a sent message or a take back drawn over it, as the
 * phone draws them (`ios/.../PhoneIntents.swift`), and a Try again; and the turn
 * the first mate runs with an interrupt drawn over it. The phones send those two
 * without drawing them at the press (`tryAgain`, `interruptFirstmate`). The
 * fixture is `PhoneIntents.json`, its `turns` and `running`.
 */

/** A round of the last turn as a window draws it: one of the home's, or a message on its way there. */
export type ShownRound = LastRound & { sending?: true };
export type ShownTurn = ShownRound & { previous?: ShownRound | null | undefined };

/** The words and files of a message as its round shows them. */
export type SentWords = Pick<LastRound, "you" | "files" | "words">;

/**
 * The last turn a message was sent after, which the home's next turn follows.
 * An older home names no message, so its words and the ones before them stand in.
 */
export type TurnMark = { you: string; ask?: string; previous?: string } | null;

export type TurnIntent =
  | { kind: "send"; round: SentWords; before: TurnMark; replaces?: string }
  | { kind: "takeBack"; ask: string }
  /** Puts a message an interrupt set aside back to the first mate. */
  | { kind: "tryAgain"; ask: string };

/** Ends the first mate's turn `turn`, by the id its computer gave it. */
export type InterruptIntent = { kind: "interruptTurn"; turn: string };

export function turnMark(turn: LastTurn | null): TurnMark {
  if (!turn) return null;
  return {
    you: turn.you,
    ...(turn.askId ? { ask: turn.askId } : {}),
    ...(turn.previous ? { previous: turn.previous.you } : {}),
  };
}

/** The message that followed `before`, as its own mark, or nothing while none has. */
export function turnAfter(before: TurnMark, turn: LastTurn | null): TurnMark | undefined {
  if (!turn) return undefined;
  const now = turnMark(turn) as NonNullable<TurnMark>;
  const older = turn.previous;
  if (now.ask && (before === null || before.ask)) {
    if (before?.ask === now.ask) return undefined;
    // Two or more messages later, the older of the two drawn is the first known to follow it.
    if (older?.askId && older.askId !== before?.ask)
      return { you: older.you, ask: older.askId, ...(before ? { previous: before.you } : {}) };
    return now;
  }
  const moved = now.you !== before?.you || now.previous !== before?.previous;
  return moved && older?.you === before?.you ? now : undefined;
}

const roundsOf = (turn: LastTurn): LastRound[] => [turn, ...(turn.previous ? [turn.previous] : [])];

/** Whether the last turn's two rounds hold the message `ask`, and so can say what became of it. */
export const turnHolds = (turn: LastTurn | null, ask: string): boolean =>
  turn !== null && roundsOf(turn).some((round) => round.askId === ask);

/** Whether a round of the conversation is the message `ask`; a round's own id is its place in the record. */
export const roundHolds = (round: ConversationRound, ask: string): boolean =>
  "askId" in round && round.askId === ask;

/**
 * `pages` are rounds of the conversation just read: a message that waits for Try
 * again may be older than the last turn's two, and only a page then says it went.
 */
export function turnEvidence(
  intent: TurnIntent,
  turn: LastTurn | null,
  pages: readonly ConversationRound[] = [],
): IntentEvidence {
  if (intent.kind === "tryAgain") {
    const round =
      (turn && roundsOf(turn).find((each) => each.askId === intent.ask)) ??
      pages.find((each) => roundHolds(each, intent.ask));
    if (!round) return "lacks";
    if ("takenBack" in round && round.takenBack) return "void";
    return "reply" in round && waitsAgain(round) ? "lacks" : "holds";
  }
  if (!turn) return "lacks";
  if (intent.kind === "send") return turnAfter(intent.before, turn) ? "holds" : "lacks";
  const round = roundsOf(turn).find((each) => each.askId === intent.ask);
  if (!round) return "void";
  return round.takenBack ? "holds" : "lacks";
}

/** The turn with the message `ask` marked taken back, wherever it stands. */
export function markedTakenBack<T extends LastTurn>(turn: T | null, ask: string): T | null {
  if (turn?.askId === ask) return { ...turn, takenBack: true };
  if (turn?.previous?.askId === ask)
    return { ...turn, previous: { ...turn.previous, takenBack: true } };
  return turn;
}

/** Whether an interrupt set the message aside, for its Try again. */
export const waitsAgain = (round: { reply?: LastRound["reply"] | undefined }): boolean =>
  round.reply?.interrupted === true;

/** The turn with the message `ask`, once set aside, back with the first mate; `sending` while it is on its way. */
export function markedTriedAgain(
  turn: ShownTurn | null,
  ask: string,
  sending?: true,
): ShownTurn | null {
  const tried = { reply: null, ...(sending ? { sending } : {}) };
  if (turn?.askId === ask) return waitsAgain(turn) ? { ...turn, ...tried } : turn;
  const older = turn?.previous;
  return turn && older?.askId === ask && waitsAgain(older)
    ? { ...turn, previous: { ...older, ...tried } }
    : turn;
}

/** A read page of the conversation with the messages of `tries` drawn on their way; itself with none there. */
export function foldPage<T extends ConversationRound>(
  rounds: readonly T[],
  tries: readonly string[],
): readonly (T & { sending?: true })[] {
  const tried = (round: T) =>
    "reply" in round && waitsAgain(round) && tries.some((ask) => roundHolds(round, ask));
  if (!rounds.some(tried)) return rounds;
  return rounds.map((round) =>
    tried(round) ? { ...round, reply: null, sending: true as const } : round,
  );
}

/** What the first mate's computer says of an interrupt; `undefined` is a turn it has not told of. */
export function interruptEvidence(
  intent: InterruptIntent,
  running: FirstmateTurnView | null | undefined,
): IntentEvidence {
  if (running === undefined) return "lacks";
  if (running?.id !== intent.turn) return "void";
  return running.stopping ? "holds" : "lacks";
}

/** The turn a window shows running: the home's own, itself, unless a press ends it. */
export function foldRunning(
  running: FirstmateTurnView | null | undefined,
  intents: readonly InterruptIntent[],
): FirstmateTurnView | null | undefined {
  if (!running || running.stopping || !intents.some(({ turn }) => turn === running.id))
    return running;
  return { id: running.id, offered: true, stopping: true };
}

/** The last turn a window shows: the home's own, itself, while nothing is drawn over it. */
export function foldTurn(turn: LastTurn | null, intents: readonly TurnIntent[]): ShownTurn | null {
  let shown: ShownTurn | null = turn;
  for (const intent of intents) {
    if (intent.kind === "takeBack") {
      shown = markedTakenBack(shown, intent.ask);
      continue;
    }
    if (intent.kind === "tryAgain") {
      shown = markedTriedAgain(shown, intent.ask, true);
      continue;
    }
    const before = intent.replaces ? markedTakenBack(shown, intent.replaces) : shown;
    const { previous: _older, ...round } = before ?? {};
    shown = {
      ...intent.round,
      reply: null,
      sending: true,
      previous: before ? (round as ShownRound) : null,
    };
  }
  return shown;
}
