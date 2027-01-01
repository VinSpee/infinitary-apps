import { type RefObject, useLayoutEffect, useRef } from "react";
import { focusWithRing } from "../../design/focus";
import { takeFocusFromFrame } from "../../plugins/frames/frameFocus";
import { oncePressesHeard, pressesSoFar } from "../presses";
import { useShellStore } from "../store";

/**
 * The card pointed at takes focus once it appears (`focusCard`), unless the
 * captain began a press since pointing, which decides where focus goes
 * (app/presses.ts): heard once every frame the pointing came from has
 * answered, while the card stays the one shown for that request, and again
 * from the frame the card takes focus from (`takeFocusFromFrame`). A request
 * for a card that is no longer the one coming forward is let go, so it never
 * fires on a later visit.
 */
export function useCardFocusRequest(
  cardId: string | undefined,
  revealed: boolean,
  phone: boolean,
  shell: RefObject<HTMLElement | null>,
): void {
  const cardFocusTarget = useShellStore((s) => s.cardFocusTarget);
  const cardFocusRequest = useShellStore((s) => s.cardFocusRequest);
  const focusedVisit = useRef(0);
  useLayoutEffect(() => {
    if (cardFocusTarget === null) return;
    if (cardFocusTarget !== cardId) {
      useShellStore.setState({ cardFocusTarget: null });
      return;
    }
    if (!cardFocusRequest || focusedVisit.current === cardFocusRequest || !revealed) return;
    const entry = shell.current?.querySelector<HTMLElement>('[data-stage-entry="shown"]');
    if (!entry || entry.inert) return;
    focusedVisit.current = cardFocusRequest;
    const { cardFocusPresses: since, cardFocusField } = useShellStore.getState();
    // On a phone's screen the field would bring its keyboard up over the card.
    const field = cardFocusField && !phone;
    oncePressesHeard(() => {
      if (useShellStore.getState().cardFocusRequest !== cardFocusRequest) return;
      if (!entry.isConnected || entry.inert || entry.dataset.stageEntry !== "shown") return;
      if (pressesSoFar() !== since) return;
      takeFocusFromFrame(entry, (card) => {
        // The field was only hidden, so its caret is where the captain left it.
        const own = field && card.querySelector<HTMLElement>("[data-card-reply] textarea");
        if (own) own.focus({ preventScroll: true });
        else focusWithRing(card, { preventScroll: true });
      });
    });
    useShellStore.setState({ cardFocusTarget: null });
  }, [cardFocusTarget, cardFocusRequest, revealed, cardId, phone, shell]);
}
