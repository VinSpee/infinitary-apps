import { requestWriteEffectOf } from "@shared/cards";
import type { KnowledgeDirectionConfirmed, KnowledgeDirectionRow } from "@shared/knowledge";
import type { DirectionJudge } from "../knowledge/directions";
import type { AgentPastCard } from "../storage/cardStore";
import type { InboxStore } from "../storage/inboxStore";
import { UPGRADE_CARD_ID } from "./directionCardWords";
import { cardShowed } from "./directionClicks";

/** The inbox's name for the one pass, kept with no task (`ref` ""). */
export const DIRECTIONS_CONFIRMED_ONCE = "directions-confirmed-by-click";
/** The ask an earlier build made for directions saved before heard marks were kept. */
export const DIRECTIONS_TO_CONFIRM_ONCE = "directions-to-confirm";

/** The ids of a correction offer's two Keeps, each of which names its own reach, and of its no. */
const KEEPS = ["keep", "keep-other"];
const JUST_THIS_TIME = "just-this-time";

/**
 * The person's click on an earlier card, when it was a yes to a direction's
 * exact words (docs/knowledge.md, "Directions from before a click confirmed
 * them"). The kept card is read as they saw it; anything unsure is no yes,
 * so the app asks instead.
 */
function clickOn(
  past: AgentPastCard | undefined,
  row: Pick<KnowledgeDirectionRow, "id" | "text">,
  byVoice: boolean,
): number | undefined {
  if (past?.ending.how !== "chose" || past.ending.by !== "captain" || byVoice) return undefined;
  const { actionId, at } = past.ending;
  const pressed = past.actions.find((action) => action.id === actionId);
  if (!pressed) return undefined;
  const standing = requestWriteEffectOf(pressed)?.standing;
  if (standing !== undefined) return standing.trim() === row.text.trim() ? at : undefined;
  const offers =
    KEEPS.includes(pressed.id) && past.actions.some((action) => action.id === JUST_THIS_TIME);
  return cardShowed(past, pressed.id, row, offers) ? at : undefined;
}

/**
 * The one pass over the directions an earlier build kept as the person's yes
 * wherever their words were heard. Each keeps its yes only where they clicked
 * its exact words or changed it in the window; every other becomes guidance
 * and goes on one card, once, none ticked. Those saved before heard marks
 * were kept go with them unless that ask was made already. It runs before
 * anything reads a direction as a yes. Knowledge that cannot be read changes
 * nothing and records nothing, so a later start does it.
 */
export function confirmEarlierDirections(deps: {
  directions: { judgeEarlier(judge: DirectionJudge, card: string): boolean };
  inbox: Pick<InboxStore, "woken" | "recordOnce">;
  cards: {
    pastForAgent(cardId: string): AgentPastCard | undefined;
    resolvedByVoice(cardId: string): boolean | undefined;
  };
}): void {
  const { directions, inbox, cards } = deps;
  if (inbox.woken("", DIRECTIONS_CONFIRMED_ONCE)) return;
  const askedBefore = inbox.woken("", DIRECTIONS_TO_CONFIRM_ONCE);
  const judge: DirectionJudge = (row, heard) => {
    if (heard === undefined) return askedBefore ? "guidance" : "ask";
    if (heard === null) return "guidance";
    if (heard.from === "window")
      return { from: "window", at: row.updatedAt } satisfies KnowledgeDirectionConfirmed;
    if (heard.from !== "card" || !heard.card) return "ask";
    const at = clickOn(
      cards.pastForAgent(heard.card),
      row,
      cards.resolvedByVoice(heard.card) !== false,
    );
    if (at === undefined) return "ask";
    return {
      from: "card",
      card: heard.card,
      ...(heard.title ? { title: heard.title } : {}),
      at,
    };
  };
  if (directions.judgeEarlier(judge, UPGRADE_CARD_ID))
    inbox.recordOnce("", DIRECTIONS_CONFIRMED_ONCE);
}
