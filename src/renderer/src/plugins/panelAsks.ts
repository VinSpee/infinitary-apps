import { create } from "zustand";
import { sendForAnswer } from "../app/predictedCards";
import { controllerOf } from "./frames/frameFocus";

/**
 * The asks a person's press inside a panel has out (primitives/predicted-changes.md,
 * "Classing a change"): only the panel's own work can say what comes of one, so the
 * app marks the panel as still working from the press until the answer. A panel that
 * asks on a timer of its own is not marked, or its header would blink at every tick.
 */
const usePanelAsks = create<{ out: Readonly<Record<string, number>> }>(() => ({ out: {} }));

/** Where a panel's asks show: its own header, or the row of one of its cards. */
export const panelAskPlace = (panel: string, card?: string) =>
  card === undefined ? panel : `${panel}\n${card}`;

export const usePanelAsksOut = (place: string): boolean =>
  usePanelAsks((s) => (s.out[place] ?? 0) > 0);

const count = (place: string, by: number) =>
  usePanelAsks.setState(({ out }) => ({ out: { ...out, [place]: (out[place] ?? 0) + by } }));

/** The presses each frame had begun as it last asked for something. */
const answeredPresses = new WeakMap<HTMLIFrameElement, number>();

/** Whether the person pressed inside `frame` since it last asked for anything. */
function followsPress(frame: HTMLIFrameElement | null): boolean {
  const begun = (frame && controllerOf(frame)?.pressesBegun()) ?? 0;
  if (!frame || begun <= (answeredPresses.get(frame) ?? 0)) return false;
  answeredPresses.set(frame, begun);
  return true;
}

/**
 * Sends what a page of a panel asks. One that follows a press is marked at
 * `place` until it is answered, and out of the home's reach is refused at once,
 * in words; any other goes as it is.
 */
export async function sendPanelAsk<T>(
  frame: HTMLIFrameElement | null,
  place: string,
  send: () => Promise<T>,
): Promise<T> {
  if (!followsPress(frame)) return send();
  count(place, 1);
  try {
    return await sendForAnswer(send);
  } finally {
    count(place, -1);
  }
}
