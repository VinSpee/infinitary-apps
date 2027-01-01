import type { CardAction, CardActionSource } from "@shared/cards";
import {
  FSEVENTSD_AUTO_OFF_OP,
  FSEVENTSD_AUTO_RESTART_OP,
  FSEVENTSD_RESTART_OP,
} from "@shared/hostOps";
import { asksSecondRead } from "@shared/reviewAdvice";
import { TERMINAL_STEP_OP } from "@shared/terminalStep";

/**
 * The wait before a press that closes a card is sent
 * (primitives/predicted-changes.md, "The wait before a send"). Pure: it says
 * what to do and does nothing itself; ./predictedCards.ts draws the press and
 * sends it. Its cases, and which choices wait, are the shared fixture
 * PressWait.json, which every app with an Undo replays.
 */

/** How long Undo stands. */
export const UNDO_MS = 4_000;

/** The version of a card a press was made on. */
export type WaitCard = {
  id: string;
  lifecycle?: string | undefined;
  offer?: string | undefined;
  ended?: true | undefined;
};

export type WaitingPress = {
  press: string;
  card: WaitCard;
  /** Milliseconds left when the time last started or stopped. */
  left: number;
  /** When the time last started, or null while it stands still. */
  since: number | null;
};

export type WaitEvent =
  /** A press on a card; one that does not wait is sent right after what it lets go. */
  | { kind: "press"; press: string; card: WaitCard; waits: boolean }
  | { kind: "undo" }
  /** The pointer or the keyboard came to Undo, or left it. */
  | { kind: "rest"; on: boolean }
  /** A timer rang: it sends only what is due. */
  | { kind: "time" }
  /** The home's own open cards. */
  | { kind: "cards"; cards: readonly WaitCard[] }
  | { kind: "unreachable" }
  /** The window is closing, or has nowhere left to show Undo. */
  | { kind: "leave" }
  /** The window shows nothing of the first mate any more. */
  | { kind: "forget" };

export type DropReason = "changed" | "closed" | "unreachable" | "forgotten";

export type WaitOutput =
  | { do: "send"; press: string }
  | { do: "back"; press: string }
  | { do: "drop"; press: string; why: DropReason };

export type WaitStep = { waiting: WaitingPress | null; out: WaitOutput[] };

/** The milliseconds left before the press is sent. */
export function waitLeft({ left, since }: Pick<WaitingPress, "left" | "since">, now: number) {
  return since === null ? left : Math.max(0, left - (now - since));
}

/** Why a press made on `card` can no longer be sent, by the home's own open cards. */
function goneFrom(card: WaitCard, cards: readonly WaitCard[]): DropReason | undefined {
  const now = cards.find((entry) => entry.id === card.id);
  if (!now || (card.lifecycle !== undefined && now.lifecycle !== card.lifecycle)) return "closed";
  if (now.ended && !card.ended) return "closed";
  return card.offer !== undefined && now.offer !== card.offer ? "changed" : undefined;
}

export function stepWait(waiting: WaitingPress | null, event: WaitEvent, now: number): WaitStep {
  if (event.kind === "press") {
    // Its card is off the stage until it is sent or comes back, so a second press on it is a late echo.
    if (waiting?.card.id === event.card.id) return { waiting, out: [] };
    const out: WaitOutput[] = waiting ? [{ do: "send", press: waiting.press }] : [];
    if (!event.waits) return { waiting: null, out: [...out, { do: "send", press: event.press }] };
    return {
      waiting: { press: event.press, card: event.card, left: UNDO_MS, since: now },
      out,
    };
  }
  if (!waiting) return { waiting, out: [] };
  const { press } = waiting;
  const drop = (why: DropReason): WaitStep => ({
    waiting: null,
    out: [{ do: "drop", press, why }],
  });
  switch (event.kind) {
    case "undo":
      return { waiting: null, out: [{ do: "back", press }] };
    case "leave":
      return { waiting: null, out: [{ do: "send", press }] };
    case "time":
      return waiting.since !== null && waitLeft(waiting, now) === 0
        ? { waiting: null, out: [{ do: "send", press }] }
        : { waiting, out: [] };
    case "rest": {
      if (event.on === (waiting.since === null)) return { waiting, out: [] };
      const left = waitLeft(waiting, now);
      return { waiting: { ...waiting, left, since: event.on ? null : now }, out: [] };
    }
    case "cards": {
      const why = goneFrom(waiting.card, event.cards);
      return why ? drop(why) : { waiting, out: [] };
    }
    case "unreachable":
      return drop("unreachable");
    case "forget":
      return drop("forgotten");
  }
}

/** Host operations whose press opens something on the person's screen, as an `open` effect does. */
const OPENS: ReadonlySet<string> = new Set([
  "restore-account",
  TERMINAL_STEP_OP,
  // These raise the Mac's own password prompt.
  FSEVENTSD_RESTART_OP,
  FSEVENTSD_AUTO_RESTART_OP,
  FSEVENTSD_AUTO_OFF_OP,
]);

const isSecrets = ({ effect }: CardAction): boolean =>
  effect?.kind === "host" && effect.op.startsWith("secrets-");

/**
 * Whether a choice waits for Undo: every press that closes its card does,
 * except one that opens something, one that asked first, any on a Secrets
 * card, a request for a second read and a press the card's own body made.
 */
export function choiceWaits(
  card: { actions: readonly CardAction[]; theirs?: { careful?: boolean | undefined } | undefined },
  action: CardAction | undefined,
  source: CardActionSource,
): boolean {
  if (!action || source !== "chrome" || action.keepsOpen || asksSecondRead(action)) return false;
  // Both ask in the footer before they are sent.
  if (action.confirmDiscard || action.effect?.kind === "settle") return false;
  if (action.care === "reviewed" && card.theirs?.careful === true) return false;
  if (card.actions.some(isSecrets)) return false;
  const effect = action.effect;
  return !(effect?.kind === "open" || (effect?.kind === "host" && OPENS.has(effect.op)));
}
