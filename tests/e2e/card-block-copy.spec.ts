import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { keepNames } from "../helpers/keptNames";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { settled, within } from "./layout";
import { mainProcessSettled } from "./mainProcess";
import { promptInput } from "./prompt";
import {
  BLOCK_COPY_COMMAND,
  BLOCK_COPY_EMAIL,
  BLOCK_COPY_PROMPT,
  BLOCK_COPY_TITLE,
  blockCopy,
} from "./scenarios/blockCopy";
import { shownCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";
import {
  clipboardWords,
  DISPOSABLE_DESKTOP,
  holdOnClipboard,
  watchWindowMenus,
} from "./windowMenu";

/**
 * Intent: outside request #501 and INF-11793's approved plan, part block-copy. A card held a
 * ready-to-send email, and its author expected one click to copy the exact block: each block a
 * card marks `data-inf-copy` shows Copy in its top-right corner, and a press puts the block's
 * shown text on the clipboard as plain text, every line, blank line and indent, then reads Copied
 * and Copy again. A block not marked shows no Copy. Each Copy is a Tab stop from Go to the card's
 * body, and Enter or Space on it copies (docs/keyboard.md, "A new feature").
 * Portable: the frame's copy writes the system clipboard, so the presses run only on the
 * disposable Linux CI desktop (`DISPOSABLE_DESKTOP`); elsewhere the journey reads the drawing alone.
 */
test("a card's block of text to take out copies whole with one press on its Copy", async () => {
  const a = await launchApp({ withMockProvider: true, scenarios: [blockCopy()] });
  try {
    const prompt = promptInput(a.page);
    await prompt.fill(BLOCK_COPY_PROMPT);
    await pressKey(prompt, "Enter");
    await expect(shownCard(a.page, BLOCK_COPY_TITLE)).toBeVisible();
    const body = cardBody(a.page, BLOCK_COPY_TITLE);
    const email = body.locator("#email > [data-inf-copy-button]");
    const command = body.locator("#command > [data-inf-copy-button]");

    // One Copy per marked block, named in the window's language, in the block's top-right corner.
    await expect(body.locator("[data-inf-copy-button]")).toHaveCount(2);
    await expect(email).toHaveAccessibleName(m.cardNoteCopy());
    for (const [block, button] of [
      [body.locator("#email"), email],
      [body.locator("#command"), command],
    ] as const) {
      // The card is still rising as its body shows, so boxes read one after the other can disagree.
      const [outer, corner] = await settled(a.page, () =>
        Promise.all([block.boundingBox(), button.boundingBox()]),
      );
      if (!outer || !corner) throw new Error("a marked block or its Copy is not drawn");
      expect(within(corner, outer)).toEqual([]);
      // The top-right quarter of the block: Copy floats at its end, ahead of the block's first line.
      expect(corner.x).toBeGreaterThan(outer.x + outer.width / 2);
      expect(corner.y + corner.height).toBeLessThan(outer.y + outer.height / 2);
    }
    await expect(body.locator("#explained [data-inf-copy-button]")).toHaveCount(0);

    // By keys: Go to the card's body, then Tab reaches each Copy in turn.
    const focusedCopy = () =>
      body
        .locator("body")
        .evaluate(() => document.activeElement?.closest("[data-inf-copy]")?.id ?? null)
        .catch(() => null);
    await runFromSearch(a.app, a.page, "focus.card-body");
    await expect(shownEntry(a.page).locator("[data-card-body]")).toBeFocused();
    await a.page.keyboard.press("Tab");
    await expect.poll(focusedCopy).toBe("email");
    if (DISPOSABLE_DESKTOP) {
      await mainProcessSettled(a.app);
      await watchWindowMenus(a.app);
      await holdOnClipboard(a.app, "words copied before the journey");
      await a.page.keyboard.press("Enter");
      await expect.poll(() => clipboardWords(a.app)).toBe(BLOCK_COPY_EMAIL);
    }
    await a.page.keyboard.press("Tab");
    await expect.poll(focusedCopy).toBe("command");
    if (DISPOSABLE_DESKTOP) {
      await a.page.keyboard.press(" ");
      await expect.poll(() => clipboardWords(a.app)).toBe(BLOCK_COPY_COMMAND);
    }

    if (!DISPOSABLE_DESKTOP) return;
    const names = await keepNames(email);
    // e2e-frame-actions: native -- Copy copies only on a person's trusted press, which an in-frame event is not.
    await email.click();
    await expect.poll(() => clipboardWords(a.app)).toBe(BLOCK_COPY_EMAIL);
    await expect.poll(names).toContain(m.cardNoteCopied());
    await expect(email).toHaveAccessibleName(m.cardNoteCopy(), { timeout: 5000 });
    // e2e-frame-actions: native -- Copy copies only on a person's trusted press, which an in-frame event is not.
    await command.click();
    await expect.poll(() => clipboardWords(a.app)).toBe(BLOCK_COPY_COMMAND);
  } finally {
    await a.close();
  }
});
