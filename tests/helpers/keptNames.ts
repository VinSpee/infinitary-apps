import type { Locator } from "@playwright/test";

/**
 * Keeps every name a button turns to from here on, in order, each only if the
 * button was visible with it. Copy reads Copied for a second and a half of the
 * page's own clock, and a busy computer can leave longer than that between two
 * looks from outside, so a test starts this before the press and then reads
 * what was kept. The name the button already has is not kept.
 */
export async function keepNames(button: Locator): Promise<() => Promise<string[]>> {
  const kept = await button.evaluateHandle((element) => {
    const names: string[] = [];
    new MutationObserver(() => {
      const box = element.getBoundingClientRect();
      const visible =
        box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true });
      if (!visible) return;
      const drawn = element.cloneNode(true) as Element;
      for (const hidden of drawn.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
      const name = element.getAttribute("aria-label") ?? drawn.textContent?.trim() ?? "";
      if (name !== names.at(-1)) names.push(name);
    }).observe(element, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["aria-label"],
    });
    return names;
  });
  return () => kept.jsonValue();
}
