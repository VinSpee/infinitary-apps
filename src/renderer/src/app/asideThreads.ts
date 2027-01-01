import { cardTakesReplies } from "@shared/cards";
import { isView } from "../devices/viewWords";
import { askThread } from "./askThread";
import type { ShellGet, ShellState } from "./store";

/**
 * Reads the thread of each card put aside before it is brought back, in a
 * window that controls another computer. A card's thread decides the width
 * its body is born at, so one not read yet holds the card off the stage for
 * a round trip after the press (docs/renderer.md, "Replacement
 * presentation"). A read the link lost claims nothing, so it is made again
 * once that computer is back in reach.
 */
export function readAsideThreads(
  get: ShellGet,
  subscribe: (listener: (state: ShellState, previous: ShellState) => void) => () => void,
): () => void {
  const asked = new Set<string>();
  const read = (state: ShellState) => {
    if (!isView(state.thisMac) || state.thisMac.contact !== "in-reach") return;
    for (const card of state.cards) {
      if (!card.minimized || !cardTakesReplies(card)) continue;
      if (state.threadsLoaded[card.id] || asked.has(card.id)) continue;
      asked.add(card.id);
      void askThread(get, card.id, () => window.infinitary.cards.thread(card.id))
        .catch(() => {})
        .finally(() => asked.delete(card.id));
    }
  };
  read(get());
  return subscribe((state, previous) => {
    if (state.cards !== previous.cards || state.thisMac !== previous.thisMac) read(state);
  });
}
