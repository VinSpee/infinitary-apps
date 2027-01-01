import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, showCard, shownEntry } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * INF-25134: a step's command starts once, on a Return pressed for it, and
 * while it runs in the card no button there starts it a second time
 * (docs/terminals.md, "A step in its card").
 */

const TITLE = "Rebuild this Mac's system";

const pane = () => document.querySelector("[data-step-terminal]");
const button = (name: RegExp) => {
  const found = [...(shownEntry()?.querySelectorAll("button") ?? [])].find((each) =>
    name.test(each.textContent ?? ""),
  );
  if (!found) throw new Error(`The card drew no button ${name}`);
  return found;
};
const off = (name: RegExp) =>
  button(name).disabled || button(name).getAttribute("aria-disabled") === "true";

test("one Return starts the step's command, and while it runs no button starts it again", async () => {
  const home = subscribed(await seededHome({ title: TITLE }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:terminal:start-step", { started: true, run: "run-1" });
  bridge.answer("inf:terminal:resize", { ok: true });
  // The command writes nothing yet, so each read waits.
  bridge.answer("inf:terminal:read", () => new Promise<never>(() => {}));
  await openSize();
  await openWindow(bridge);
  await showCard(TITLE);

  expect([off(/^Run here/), off(/^Run in Terminal/)]).toEqual([false, false]);
  await userEvent.click(button(/^Run here/));
  await expect.poll(() => pane()?.getAttribute("data-step-terminal-state")).toBe("ready");
  await expect.poll(() => pane()?.contains(document.activeElement)).toBe(true);

  // A Return still held from the press before it is no press of its own.
  const held = { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true };
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { ...held, repeat: true }));
  expect(bridge.requests("inf:terminal:start-step")).toEqual([]);

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => pane()?.getAttribute("data-step-terminal-state")).toBe("open");
  expect(bridge.requests("inf:terminal:start-step")).toHaveLength(1);

  await expect.poll(() => [off(/^Run here/), off(/^Run in Terminal/)]).toEqual([true, true]);
  await expect
    .element(page.elementLocator(button(/^Run here/)))
    .toHaveAccessibleDescription(/already/i);
  await userEvent.click(button(/^Run in Terminal/), { force: true });
  await userEvent.click(button(/^Run here/), { force: true });
  expect(bridge.requests("inf:terminal:start-step")).toHaveLength(1);
  expect(bridge.requests("inf:cards:act")).toEqual([]);
});
