import type { AccountView } from "@shared/accounts";
import type { Card } from "@shared/cards";
import { CLAUDE_ACCESS_ALLOWANCE_TEXT } from "@shared/claudeAccess";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { QuotaSnapshotView } from "@shared/quota";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-8894's approved plan, part 3 (docs/quota.md, "Offering a reader"): a
 * crewmate that wrote an account's allowance reader shows it on a card whose
 * button opens that account's reader sheet filled in, and only the person's
 * Run it and save, after the whole command is shown, sets it.
 *
 * The rule "a filled-in sheet saves nothing until Run it and save" is checked
 * across every sequence of up to three of the sheet's other presses - Check
 * now, Save, Back, Cancel, Escape and an edit of the command - each started
 * from the card's button again, before the one press that sets it.
 */

const ACCESS: AccountView = {
  id: "acct_claude_hub",
  providerId: CLAUDE_PROVIDER_ID,
  kind: "api_key",
  label: "Claude Code access",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: Date.now() - 86_400_000,
  access: "claude-settings",
};

const NOT_MEASURED: QuotaSnapshotView = {
  generatedAt: new Date().toISOString(),
  fetchedAt: Date.now(),
  providers: [
    {
      provider: "claude",
      label: "Claude",
      accountId: ACCESS.id,
      accountLabel: ACCESS.label,
      status: "not_measured",
      stale: false,
      windows: [],
      reason: "claude_access",
      detail: CLAUDE_ACCESS_ALLOWANCE_TEXT["claude-settings"],
    },
  ],
};

/** A reader a crewmate kept in its kept folder, as its card names it. */
const COMMAND = '/bin/sh "$HOME/Library/Application Support/infinitary/kept/hub-reader.sh"';

const CARD: Card = {
  id: "card-hub-reader",
  status: "ready",
  author: "crewmate",
  priority: 10,
  title: "Your hub reports 62% of its weekly allowance left", // i18n-exempt: test data
  meta: "crewmate",
  body: "<p>The reader read one weekly window, 62% left.</p>", // i18n-exempt: test data
  actions: [
    {
      id: "review",
      label: "Review the reader", // i18n-exempt: test data
      default: true,
      effect: { kind: "open", target: "subscriptions" },
    },
  ],
  createdAt: 0,
};

const field = () =>
  document.querySelector<HTMLInputElement>(`[data-reader-command="${ACCESS.id}"]`);
const sheet = () => document.querySelector<HTMLElement>(`[data-reader-sheet="${ACCESS.id}"]`);
const button = (action: string) =>
  sheet()?.querySelector<HTMLButtonElement>(`[data-reader-action="${action}"]`) ?? null;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The sheet's presses other than Run it and save; one the sheet does not show now does nothing. */
const PRESSES = {
  check: () => button("check")?.click(),
  save: () => button("save")?.click(),
  back: () => button("back")?.click(),
  cancel: () => button("cancel")?.click(),
  escape: () =>
    sheet()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  edit: () => {
    const input = field();
    if (!input) return;
    // React reads the value through the element's own setter, as typing sets it.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      `${input.value} --team platform`,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  },
} as const;
type Press = keyof typeof PRESSES;

function sequences(length: number): Press[][] {
  if (length === 0) return [[]];
  const names = Object.keys(PRESSES) as Press[];
  return sequences(length - 1).flatMap((rest) => names.map((name) => [...rest, name]));
}

test("a crewmate's card opens the account's reader sheet filled in, and only Run it and save sets it", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:accounts:list", [ACCESS]);
  bridge.answer("inf:quota:snapshot", NOT_MEASURED);
  bridge.answer("inf:quota:opened", null);
  bridge.answer("inf:cards:act", {
    effect: {
      kind: "open",
      target: "subscriptions",
      item: `reader:${ACCESS.id}`,
      readerCommand: COMMAND,
    },
  });
  bridge.answer("inf:accounts:allowance-reader-check", {
    ok: true,
    windows: [{ id: "seven_day", label: "weekly", percentRemaining: 62 }],
  });
  bridge.answer("inf:accounts:allowance-reader", { ok: true });
  await openSize();
  await openWindow(bridge);

  const pressCard = async () => {
    useShellStore.setState({ cards: [CARD], cardIndex: 0 });
    await useShellStore.getState().actOnCard(CARD.id, "review");
    await expect.poll(() => field()?.value).toBe(COMMAND);
  };

  // Section: the card's button opens Intelligence on that account's sheet,
  // with the crewmate's command in its field and focus on it; nothing is set.
  await pressCard();
  await expect
    .element(page.getByRole("tab", { name: "Intelligence", exact: true, selected: true }))
    .toBeVisible();
  expect(document.activeElement).toBe(field());
  expect(bridge.requests("inf:accounts:allowance-reader")).toEqual([]);

  // Section: every sequence of up to three other presses from the filled
  // sheet leaves the reader unset.
  let tried = 0;
  for (const length of [1, 2, 3])
    for (const run of sequences(length)) {
      await pressCard();
      for (const press of run) {
        PRESSES[press]();
        await settle();
      }
      tried += 1;
      expect(bridge.requests("inf:accounts:allowance-reader"), run.join(" ")).toEqual([]);
    }
  expect(tried).toBe(6 + 36 + 216);

  // Section: Save shows the whole command, and Run it and save sets exactly it.
  await pressCard();
  button("save")?.click();
  await expect
    .poll(() => sheet()?.querySelector("[data-reader-approve]")?.textContent)
    .toBe(COMMAND);
  expect(bridge.requests("inf:accounts:allowance-reader")).toEqual([]);
  button("approve")?.click();
  await expect.poll(sheet).toBeNull();
  expect(bridge.requests("inf:accounts:allowance-reader")).toEqual([[ACCESS.id, COMMAND]]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
}, 120_000);
