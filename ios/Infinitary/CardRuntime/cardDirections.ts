import { FACT_GAP } from "../../../src/shared/factGap";
import type { KnowledgeDirectionRef, KnowledgeRefs } from "../../../src/shared/knowledge";
import { directionAsksIn, directionRefKey } from "../../../src/shared/knowledgeReadArgs";
import type { FrameEntryRef, FrameMessage } from "../../../src/shared/plugins/bridge";
import { directionEntry, directionFacts } from "../../../src/renderer/src/cards/directionRefs";
import type { ReadExecutor } from "../../../src/renderer/src/plugins/reads/executor";

type EntryPress = Extract<FrameMessage, { type: "entry" }>;
/** What native code draws beside the link, in the phone's language. */
export type DirectionShown = { direction: { id: string; facts: string; text: string }; box: NonNullable<EntryPress["box"]> };

/**
 * The standing directions the open card's body names (docs/knowledge.md, "Directions a card names"), which this page
 * reads itself: the frame hears only which ids to link, and the words go to native code on the captain's own press.
 */
export class CardDirections {
  private refs: readonly KnowledgeDirectionRef[] = [];
  private stop: (() => void) | undefined;

  constructor(private readonly executor: Pick<ReadExecutor, "subscribe">, private readonly changed: () => void) {}

  follow(body: string): void {
    this.drop();
    const directions = directionAsksIn(body);
    if (directions.length === 0) return;
    this.stop = this.executor.subscribe("knowledge.refs", { ids: [], directions }, {
      onValue: (value) => {
        const answer = value as KnowledgeRefs;
        this.refs = (answer.state === "ready" && answer.directions) || [];
        this.changed();
      },
      // A computer from before directions were answered refuses the read, so its ids stay text. One out of reach leaves
      // the words it answered before, as the phone keeps the rest of a card it holds.
      onError: () => {},
    });
  }

  drop(): void {
    this.stop?.();
    this.stop = undefined;
    this.refs = [];
  }

  get entries(): FrameEntryRef[] {
    return this.refs.map(directionEntry);
  }

  /** What a press on a link shows; nothing for a gesture that is no press, or for an id the computer did not answer. */
  shown(message: EntryPress, pressed: boolean, view: { width: number; height: number }): DirectionShown | undefined {
    if (!pressed || !message.box || (message.gesture ?? "open") !== "open") return undefined;
    const key = directionRefKey(message.id, message.revision);
    const ref = this.refs.find(({ asked }) => directionRefKey(asked.id, asked.revision) === key);
    // The body's own script can post any place, and Compose stops the app on a size it cannot hold.
    const across = (x: number) => Math.min(Math.max(x, 0), view.width);
    const down = (y: number) => Math.min(Math.max(y, 0), view.height);
    const { top, right, bottom, left } = message.box;
    return ref && {
      direction: { id: `d:${ref.id}`, facts: directionFacts(ref).join(FACT_GAP), text: ref.text },
      box: { top: down(top), right: across(right), bottom: down(bottom), left: across(left) },
    };
  }
}
