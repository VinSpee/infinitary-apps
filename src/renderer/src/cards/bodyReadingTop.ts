import { coveredEdges } from "../design/cards/phoneCard";
import { readingScrollTop } from "./cardKeys";

/** Where a reading key takes a card's body from where it stands, or null for any other key. */
export function bodyReadingTop(body: HTMLElement, key: string, shift: boolean): number | null {
  const { above, below } = coveredEdges(body);
  return readingScrollTop(key, shift, {
    top: body.scrollTop,
    height: body.clientHeight,
    covered: above + below,
    scrollHeight: body.scrollHeight,
  });
}
