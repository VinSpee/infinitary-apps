import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { envelope, open, share } from "./helpers";

/**
 * INF-25382: on an iPhone a two-heading tradeoff chart's rows ran past the screen with one option in each, and its
 * options' words broke in two. WebKit keeps a grid's rows at the height they had while the page was narrower when its
 * cells set a min-height, and the As built tag left the option's first word no place to wrap.
 */
const PLANE = "[data-inf-tradeoff-plane]";

async function widen(page: Page, frame: FrameLocator, width: number): Promise<void> {
  const body = frame.locator("body");
  await page.setViewportSize({ width, height: 844 });
  await expect
    .poll(async () => {
      const outer = await page.locator(".card-body iframe").evaluate((e) => e.clientWidth);
      return (await body.evaluate(() => innerWidth)) === outer;
    })
    .toBe(true);
  await body.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

test("a tradeoff chart's rows fit their options once a narrow card widens", async ({ page }) => {
  await page.setViewportSize({ width: 160, height: 844 });
  const frame = await open(page, (await share(envelope(3))).url);
  const plane = frame.locator(PLANE);
  await expect(plane).toBeVisible();
  await widen(page, frame, 402);
  const spare = await plane.evaluate((e) =>
    [...e.querySelectorAll("[data-inf-tradeoff-pick]")].map((mark) => {
      const cell = mark.parentElement as HTMLElement;
      return Math.round(cell.getBoundingClientRect().height - mark.getBoundingClientRect().height);
    }),
  );
  // Only the cell's own two 4 px paddings and 1 px rule.
  expect(spare).toEqual([9, 9, 9]);
});

test("a tradeoff chart breaks no word of a long option name at a phone's width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 430, height: 844 });
  const frame = await open(page, (await share(envelope(3))).url);
  const plane = frame.locator(PLANE);
  await expect(plane).toBeVisible();
  // At 360 a cell holds as many letters as on a 402-point iPhone, whose cards draw larger text.
  for (const width of [430, 402, 375, 360]) {
    await widen(page, frame, width);
    const broken = await plane.evaluate((e) => {
      const found: string[] = [];
      const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode as Text;
        for (const word of text.data.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const tops = [...range.getClientRects()]
            .filter((r) => r.width > 0)
            .map((r) => Math.round(r.top));
          if (new Set(tops).size > 1) found.push(word[0]);
        }
      }
      return found;
    });
    expect(broken, `at ${width}`).toEqual([]);
  }
});
