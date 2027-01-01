import type { InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import { CardChoiceUnavailableError } from "../orchestrator/cardActions";

type PressChannel = "inf:cards:act" | "inf:cards:close" | "inf:cards:note-done";
type PressHandlers = {
  [C in PressChannel]: (...args: InvokeRequest<C>) => InvokeResponse<C>;
};

/**
 * The presses that take a card down. INF-2553: a captain's choice or close goes
 * out to every view before its result does, so a view settling its prediction on
 * the next snapshot never waits out the stack's coalescing window. The same for a
 * refusal: what the press carried goes back to the card only while a view's
 * newest list still shows the question it answered.
 */
export function cardPressHandlers(
  services: Pick<CoreServices, "supervisor" | "cardAdds">,
): PressHandlers {
  return {
    "inf:cards:act": (cardId, actionId, source, value, submission) => {
      try {
        const result = services.supervisor.cardActions.act(
          cardId,
          actionId,
          source,
          value,
          submission,
        );
        services.supervisor.cards.flushBroadcast();
        // The first mate's add card: the add its button opens is watched.
        services.cardAdds.chose(result);
        return result;
      } catch (error) {
        if (!(error instanceof CardChoiceUnavailableError)) throw error;
        services.supervisor.cards.flushBroadcast();
        return { refusal: error.message };
      }
    },
    "inf:cards:close": (cardId) => {
      services.supervisor.close(cardId);
      services.supervisor.cards.flushBroadcast();
      return { ok: true as const };
    },
    "inf:cards:note-done": (cardId, submission, value) => {
      try {
        services.supervisor.pressNote(cardId, submission, value);
      } finally {
        services.supervisor.cards.flushBroadcast();
      }
      return { ok: true as const };
    },
  };
}
