import type { Card } from "@shared/cards";
import type { InvokeResponse } from "@shared/ipc";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { UNDO_MS } from "../../src/renderer/src/app/pressWait";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { answerStack, stageAtRest } from "./stack";
import { APP_WINDOW, openSize, openWindow } from "./window";

/**
 * The approved plan's rule for Undo: "The time stops while the pointer or the
 * keyboard focus is on it" (issue #2904). A card that arrives moves Undo to
 * another place in the page, with the pointer and the keyboard left as they were.
 */

const TITLES = ["Merge the login fix", "Turn on nightly backups", "Rename the release branch"];
const PHONE = { width: 393, height: 852 };

const undo = () => page.getByRole("button", { name: "Undo Approve", exact: true });

test("a choice held back on Undo is not sent when a card arrives beside one card, or after the last", async () => {
  const home = await seededHome({ titles: TITLES });
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  const [answered, beside, arrives] = home["inf:cards:list"] as [Card, Card, Card];
  const thread = home["inf:cards:thread"] as (id: string) => InvokeResponse<"inf:cards:thread">;
  bridge.answer("inf:cards:thread", () => thread(answered.id));
  let open: Card[] = [];
  let sent: string[] = [];
  const show = (cards: Card[]) => {
    open = cards;
    bridge.answer("inf:cards:list", open);
    bridge.push("inf:cards", open);
  };
  bridge.answer("inf:cards:act", (id) => {
    sent.push(id as string);
    const left = open.filter((card) => card.id !== id);
    setTimeout(() => show(left));
    return {};
  });
  bridge.answer("inf:cards:list", []);
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  await openSize();
  await openWindow(bridge);

  const tried: string[] = [];
  const kept: string[] = [];
  for (const { at, size, left, hold } of [
    { at: "one card left", size: APP_WINDOW, left: [beside], hold: "pointer" },
    { at: "one card left", size: APP_WINDOW, left: [beside], hold: "keyboard" },
    { at: "none left", size: APP_WINDOW, left: [], hold: "pointer" },
    { at: "none left", size: APP_WINDOW, left: [], hold: "keyboard" },
    { at: "one card left on a phone's screen", size: PHONE, left: [beside], hold: "keyboard" },
  ] as const) {
    const told = `${at}, held by the ${hold}`;
    tried.push(told);
    sent = [];
    // The window never shows a card again once it was answered, so each case has cards of its own.
    const own = (card: Card) => ({ ...card, id: `${card.id}-${tried.length}` });
    const pressed = own(answered);
    const cards = [pressed, ...left.map(own)];
    show([]);
    await expect
      .poll(() => document.querySelector("[data-card-layer] [data-stage-entry]"))
      .toBeNull();
    await page.viewport(size.width, size.height);
    await userEvent.unhover(document.body);
    show(cards);
    await expect
      .element(page.getByRole("region", { name: answered.title, exact: true }))
      .toBeVisible();
    await stageAtRest();
    await userEvent.click(page.getByRole("button", { name: "Approve", exact: true }));
    await expect.element(undo()).toBeVisible();
    await stageAtRest();
    if (hold === "pointer") await userEvent.hover(undo());
    else (undo().element() as HTMLElement).focus();

    show([...cards, own(arrives)]);
    await expect
      .poll(() => document.querySelector("[data-card-layer] [data-stage-entry]"))
      .not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, UNDO_MS + 500));
    const button = undo().query() as HTMLElement | null;
    const held = hold === "pointer" || document.activeElement === button;
    if (button && held && sent.length === 0) kept.push(told);

    button?.blur();
    await userEvent.unhover(document.body);
    await expect.poll(() => sent, { message: told, timeout: 10_000 }).toEqual([pressed.id]);
    await expect.element(undo()).not.toBeInTheDocument();
  }
  expect(kept).toEqual(tried);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
}, 90_000);
