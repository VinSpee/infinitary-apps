import type { FrameLocator, Locator } from "@playwright/test";

/** What a card's page lit since `keepHighlights` began, kept after the app puts it out. */
interface KeptHighlights {
  /** Every element lit at the moment of the newest highlight. */
  place: Locator;
  /** The words of the newest highlight a note's link put on words alone; none until one does. */
  words: () => Promise<string[]>;
}

/**
 * Keeps every highlight a card's page shows from here on. The page takes each
 * one away after a second of its own clock, and a busy computer can leave
 * longer than that between two looks from outside, so a journey starts this
 * before the press that lights something and then reads what was kept.
 *
 * It starts in an animation frame of its own: a highlight an earlier step
 * asked for has been drawn by then, so it is never kept as the next step's.
 */
export async function keepHighlights(frame: FrameLocator): Promise<KeptHighlights> {
  const body = frame.locator("body");
  await body.evaluate(async () => {
    await new Promise((drawn) => requestAnimationFrame(drawn));
    new MutationObserver(() => {
      const lit = document.querySelectorAll("[data-inf-revision-highlight]");
      if (lit.length === 0) return;
      for (const old of document.querySelectorAll("[data-kept-highlight]"))
        old.removeAttribute("data-kept-highlight");
      for (const element of lit) element.setAttribute("data-kept-highlight", "");
    }).observe(document.documentElement, {
      subtree: true,
      attributeFilter: ["data-inf-revision-highlight"],
    });
    const registry = CSS.highlights;
    const set = registry.set.bind(registry);
    registry.set = (name: string, highlight: Highlight) => {
      if (name === "inf-point-reveal")
        Object.assign(window, { keptWords: Array.from(highlight, (range) => range.toString()) });
      return set(name, highlight);
    };
  });
  return {
    place: frame.locator("[data-kept-highlight]"),
    words: () => body.evaluate(() => (window as { keptWords?: string[] }).keptWords ?? []),
  };
}
