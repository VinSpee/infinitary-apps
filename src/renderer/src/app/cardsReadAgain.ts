import { ReadRound } from "../plugins/reads/oneTime";
import { firstReads } from "./firstReads";
import { askingFor, homeCardsOf } from "./predictedCards";
import type { ShellGet } from "./store";

/**
 * Reads the cards again and applies them, unless a push replaced the stack
 * while the read was out: that push is newer. `settled` runs in the same
 * callback, so what it sets lands in the same render as the cards. The
 * answer waits where a saved project focus still needs the board to say
 * which of the cards it holds back (`FirstReads.cardsTurn`).
 */
export function readCardsAgain(
  get: ShellGet,
  settled?: () => void,
  round = new ReadRound(),
): Promise<void> {
  const stackAtRead = homeCardsOf(get());
  const reading = askingFor("cards");
  return round
    .ask("inf:cards:list", [], async () => {
      const cards = await window.infinitary.cards.list();
      await firstReads.cardsTurn();
      return cards;
    })
    .then((cards) => {
      if (homeCardsOf(get()) === stackAtRead) get().applyCards(cards, reading);
      else get().noteReading(reading, { cards });
      settled?.();
    });
}
