import type { FoundHook, HooksView } from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { intersects, type Rect, within } from "./layout";
import { APP_WINDOW, openWindow } from "./window";

/**
 * Issue #2451: a hook whose matcher or settings path has no place to wrap
 * widened every hook card past the settings column. Each card stays inside
 * its row, and its words inside the card, at the app's default window and
 * the smallest.
 */

const MATCHER =
  "Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__tracker__.*|mcp__calendar__.*|mcp__notes__(create_note|update_note|delete_note|send_message|record_reading|file_request)";
const FOLDERS = "/Users/sam/Projects/clients/northwind/warehouse/services/inventory/reporting";

const hook = (id: string, matcher: string, origin: string): FoundHook => ({
  id,
  source: "user",
  origin,
  event: "PreToolUse",
  matcher,
  type: "command",
  command: 'python3 "$HOME"/.claude/hooks/guard.py',
  timeout: 60,
  files: [
    { path: "/Users/sam/.claude/hooks/guard.py", sha256: "3c".repeat(32), size: 1200, exec: true },
  ],
  parts: [],
  fingerprint: id,
});

const HOOKS: HooksView = {
  enabled: true,
  rows: [
    { hook: hook("short-matcher", "Bash", "/Users/sam/.claude/settings.json"), state: "off" },
    { hook: hook("long-matcher", MATCHER, "/Users/sam/.claude/settings.json"), state: "off" },
    {
      hook: hook("long-path", "Bash", `${FOLDERS}${FOLDERS}/.claude/settings.json`),
      state: "off",
    },
  ],
  written: [],
  organization: [
    {
      id: "organization",
      event: "PreToolUse",
      matcher: MATCHER,
      type: "command",
      command: "/usr/local/bin/guard",
      timeout: 60,
      sources: [{ kind: "file", location: "/Library/Application Support/Infinitary/policy.json" }],
    },
  ],
};

/** The box around an element's words as drawn, which can pass the element's own box. */
function words(element: Element): Rect {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect();
}

function drawn(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return (
    rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden"
  );
}

test("a hook with a long matcher or settings path stays inside its settings row", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:hooks:get", () => HOOKS);
  await page.viewport(APP_WINDOW.width, APP_WINDOW.height);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await expect
    .poll(() => document.querySelectorAll("[data-hook], [data-organization-hook]").length)
    .toBe(4);
  const row = document.querySelector('[data-setting="hooks"]');
  if (!row) throw new Error("Settings drew no Hooks row");

  for (const size of [APP_WINDOW, SMALLEST_WINDOW]) {
    await page.viewport(size.width, size.height);
    const rowBox = row.getBoundingClientRect();
    const list = row.querySelector("[data-hooks-list]");
    if (!list) throw new Error(`Settings drew no Hooks list at ${size.width}px`);
    expect
      .soft(within(list.getBoundingClientRect(), rowBox), `list at ${size.width}px`)
      .toEqual([]);
    for (const child of list.children) {
      expect
        .soft(within(child.getBoundingClientRect(), rowBox), `list child at ${size.width}px`)
        .toEqual([]);
    }
    for (const card of row.querySelectorAll("[data-hook], [data-organization-hook]")) {
      const name = `${card.getAttribute("data-hook") ?? "organization"} at ${size.width}px`;
      const box = card.getBoundingClientRect();
      expect.soft(within(box, rowBox), `${name}: card in its row`).toEqual([]);
      expect.soft(within(words(card), box), `${name}: words in the card`).toEqual([]);
    }
    const shortCard = row.querySelector('[data-hook="short-matcher"]');
    if (!shortCard) throw new Error(`The short matcher card is missing at ${size.width}px`);
    const shortBox = shortCard.getBoundingClientRect();
    for (const button of shortCard.querySelectorAll("button")) {
      expect
        .soft(
          within(button.getBoundingClientRect(), shortBox),
          `short matcher button at ${size.width}px`,
        )
        .toEqual([]);
    }
    const title = shortCard.firstElementChild?.firstElementChild?.firstElementChild;
    if (!title) throw new Error(`The short matcher title is missing at ${size.width}px`);
    const badge = Array.from(shortCard.querySelectorAll("span")).find(
      (each) => each.textContent === m.settingsHooksStateOff(),
    );
    const turnOn = Array.from(shortCard.querySelectorAll("button")).find(
      (each) => each.textContent === m.settingsHooksTurnOn(),
    );
    if (!badge || !turnOn) {
      throw new Error(`The short matcher's badge or Turn on button is missing at ${size.width}px`);
    }
    const badgeBox = badge.getBoundingClientRect();
    const turnOnBox = turnOn.getBoundingClientRect();
    expect.soft(drawn(badge), `short matcher badge is drawn at ${size.width}px`).toBe(true);
    expect.soft(drawn(turnOn), `short matcher Turn on is drawn at ${size.width}px`).toBe(true);
    expect
      .soft(within(badgeBox, shortBox), `short matcher badge in its card at ${size.width}px`)
      .toEqual([]);
    expect
      .soft(within(turnOnBox, shortBox), `short matcher Turn on in its card at ${size.width}px`)
      .toEqual([]);
    expect
      .soft(
        intersects(badgeBox, turnOnBox),
        `short matcher badge clear of Turn on at ${size.width}px`,
      )
      .toBe(false);
    const titleWords = words(title);
    expect
      .soft(within(titleWords, shortBox), `short matcher words in their card at ${size.width}px`)
      .toEqual([]);
    expect
      .soft(
        intersects(badgeBox, titleWords),
        `short matcher badge clear of the matcher at ${size.width}px`,
      )
      .toBe(false);
    expect
      .soft(
        intersects(turnOnBox, titleWords),
        `short matcher Turn on clear of the matcher at ${size.width}px`,
      )
      .toBe(false);
  }
});
