import { rowReading } from "@core/browser/clickable";
import { type PageSnapshot, SNAPSHOT_STYLES } from "@core/browser/reading";
import type { HostBrowserBox, HostBrowserPoint, HostBrowserViewport } from "@core/host";
import type { ElementPlace, PageFrames, SessionSend } from "./taskBrowserFrames";

/**
 * Where an element is on a task's page, and where a click on it lands
 * (docs/task-browser.md, "Input actions"), over the protocol every engine
 * speaks.
 */
export type PageElements = {
  /** The part of an element's box the window shows; null when it shows none. */
  boxOf: (target: number, scroll?: boolean) => Promise<HostBrowserBox | null>;
  /**
   * A point where a click reaches an element and nothing inside or over it,
   * with the pointer already there: `covered` when it has none.
   */
  clearPoint: (target: number, scroll?: boolean) => Promise<HostBrowserPoint | "covered" | null>;
};

/** Pieces of a row's own words tried before the rest of it. */
const WORDS_TRIED = 6;

/** Where else in a row to try, as shares of its width and height: its middle first, then outward. */
const ACROSS = [0.5, 0.25, 0.75, 0.08, 0.92];
const DOWN = [0.5, 0.2, 0.8];

/** How far inside a row's own edge its corners are tried, for a row its parts almost fill, in pixels. */
const EDGE = 2;

/** Places tried in turn, since a page may show a control only once the pointer is over its row. */
const HOVERS = 4;

/** The page as the core reads its drawn elements from (`reading.ts`, `clickable.ts`). */
export function snapshotOf(
  sendTo: SessionSend,
  sessionId: string | undefined,
): Promise<PageSnapshot> {
  return sendTo<PageSnapshot>(
    "DOMSnapshot.captureSnapshot",
    { computedStyles: [...SNAPSHOT_STYLES], includeDOMRects: false },
    sessionId,
  );
}

export function pageElements(
  sendTo: SessionSend,
  state: { size: HostBrowserViewport; frames: PageFrames },
): PageElements {
  const { frames } = state;

  const boxOf: PageElements["boxOf"] = async (target, scroll = true) => {
    try {
      const at = frames.placeOf(target);
      if (!at) return null;
      // A frame from another site measures in its own viewport: moved by
      // where it sits on the page, and cut to the part of it the page shows.
      const frame = at.chain.length > 0 ? await frames.offset(at.chain, scroll) : undefined;
      if (frame === null) return null;
      if (scroll) {
        await sendTo("DOM.scrollIntoViewIfNeeded", { backendNodeId: at.node }, at.sessionId);
      } else {
        await frames.layOut(at.node, at.sessionId);
      }
      const { quads } = await sendTo<{ quads?: number[][] }>(
        "DOM.getContentQuads",
        { backendNodeId: at.node },
        at.sessionId,
      );
      const quad = quads?.[0];
      if (!quad || quad.length < 8) return null;
      const dx = frame?.x ?? 0;
      const dy = frame?.y ?? 0;
      const xs = [quad[0], quad[2], quad[4], quad[6]].map((x) => (x ?? 0) + dx);
      const ys = [quad[1], quad[3], quad[5], quad[7]].map((y) => (y ?? 0) + dy);
      const { size } = state;
      const clip = frame?.clip ?? { x: 0, y: 0, width: size.width, height: size.height };
      // The part of it the window shows: a click lands there, never off the page.
      const left = Math.max(0, clip.x, Math.min(...xs));
      const top = Math.max(0, clip.y, Math.min(...ys));
      const right = Math.min(size.width, clip.x + clip.width, Math.max(...xs));
      const bottom = Math.min(size.height, clip.y + clip.height, Math.max(...ys));
      if (right - left < 1 || bottom - top < 1) return null;
      return { x: left, y: top, width: right - left, height: bottom - top };
    } catch {
      return null;
    }
  };

  /** Every point to try in a row: the middle of each of its own words' first lines, then the row over. */
  async function* pointsOf(
    text: readonly number[],
    at: ElementPlace,
    box: HostBrowserBox,
  ): AsyncIterable<HostBrowserPoint> {
    for (const node of text.slice(0, WORDS_TRIED)) {
      const words = await boxOf(frames.targetOf(node, at.sessionId), false);
      if (words) yield { x: words.x + words.width / 2, y: words.y + words.height / 2 };
    }
    for (const down of DOWN)
      for (const across of ACROSS)
        yield { x: box.x + box.width * across, y: box.y + box.height * down };
    const [left, right] = [box.x + EDGE, box.x + box.width - EDGE];
    const [top, bottom] = [box.y + EDGE, box.y + box.height - EDGE];
    for (const y of [top, bottom]) for (const x of [left, right]) yield { x, y };
  }

  const clearPoint: PageElements["clearPoint"] = async (target, scroll = true) => {
    const at = frames.placeOf(target);
    if (!at) return null;
    for (let turn = 0; turn < HOVERS; turn += 1) {
      const box = await boxOf(target, scroll && turn === 0);
      if (!box) return null;
      const row = rowReading(await snapshotOf(sendTo, at.sessionId), state.size, at.node);
      if (!row) return null;
      const lands = async (point: HostBrowserPoint, reading = row): Promise<boolean> => {
        const hit = await frames.elementAt(point, at.sessionId);
        return hit !== undefined && reading.lands(hit);
      };
      let found: HostBrowserPoint | undefined;
      for await (const point of pointsOf(row.text, at, box)) {
        if (!(await lands(point))) continue;
        found = point;
        break;
      }
      if (!found) return "covered";
      await sendTo("Input.dispatchMouseEvent", { type: "mouseMoved", ...found }, undefined);
      const hovered = rowReading(await snapshotOf(sendTo, at.sessionId), state.size, at.node);
      if (hovered && (await lands(found, hovered))) return found;
    }
    return "covered";
  };

  return { boxOf, clearPoint };
}
