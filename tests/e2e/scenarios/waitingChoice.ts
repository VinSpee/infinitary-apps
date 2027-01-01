import type { Scenario } from "../mockProvider";
import { answering } from "../providerRequest";

/**
 * A first mate that changes a card it put up while a choice pressed on it
 * still waits for Undo (outside issue #2904, "take back a press made by
 * mistake on a card"). Each message names its card by subject, and the
 * stand-in revises or withdraws exactly that card through the real tool, once
 * the spec lets its answer go (`releaseThreadAnswer`): the pointer is on Undo
 * by then, so the wait cannot end first.
 */
export const REVISE_PROMPT = "change the card about the";
export const WITHDRAW_PROMPT = "take down the card about the";

export type WaitingCard = { id: string; subject: string; title: string };
export const HARBOUR: WaitingCard = {
  id: "card-fm-harbour",
  subject: "harbour",
  title: "Choose the harbour for Friday",
};
export const CREW: WaitingCard = {
  id: "card-fm-crew",
  subject: "crew",
  title: "Choose the crew for Friday",
};
export const REVISED_BODY = "The east harbour is full now.";

export const waitingChoice: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    for (const card of [HARBOUR, CREW]) {
      if (latestUserTail.includes(`${REVISE_PROMPT} ${card.subject}`))
        return {
          threadHeld: [
            {
              name: "emit_card",
              args: {
                id: card.id,
                ...answering(latestUserTail),
                title: card.title,
                body: `<p>${REVISED_BODY}</p>`,
                actions: [
                  { id: "west", label: "Take the west harbour", default: true },
                  { id: "wait", label: "Wait a week" },
                ],
              },
            },
          ],
        };
      if (latestUserTail.includes(`${WITHDRAW_PROMPT} ${card.subject}`))
        return {
          threadHeld: [
            {
              name: "close_card",
              args: { card_id: card.id, reason: "The harbour office moved the survey" },
            },
          ],
        };
    }
    return undefined;
  };
