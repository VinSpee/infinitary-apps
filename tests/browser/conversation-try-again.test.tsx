import type { LastTurn } from "@shared/lastTurn";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

const find = (selector: string) => document.querySelector<HTMLElement>(selector);

/**
 * Intent: Try again stands beside Interrupted in the conversation too
 * (docs/composer.md, "Interrupting your first mate"), and a home whose page
 * names no message offers it on the last turn's alone. Failure: a press that
 * names the round's place in the record, which the first mate's computer
 * answers "gone", or a button no press of which can be made.
 * Shared resources: none beyond the page this file draws its one window in.
 */
test("Try again in the open conversation names the message, and stands only where one is named", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  const reply = { text: "Interrupted", interrupted: true as const };
  const sentAt = Date.now() - 200_000;
  const round = (row: number, you: string, at: number, askId?: string) => ({
    kind: "message" as const,
    id: `a:${String(row).padStart(19, "0")}`,
    at,
    you,
    reply,
    ...(askId ? { askId } : {}),
  });
  bridge.answer("inf:conversation:thread", () => ({
    rounds: [
      round(43, "Check the release branch", sentAt),
      round(42, "Check the migration", sentAt - 60_000),
      round(41, "Check the docs", sentAt - 120_000, "ask-docs"),
    ],
    more: false,
  }));
  bridge.answer("inf:call:shown", { shown: true });
  bridge.answer("inf:conversation:last-turn", {
    askId: "ask-release",
    sentAt,
    you: "Check the release branch",
    reply,
    previous: null,
  } satisfies LastTurn);
  bridge.answer("inf:conversation:state", { busy: false, turn: null });
  bridge.answer("inf:firstmate:try-again", { outcome: "trying" });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => find('[data-last-turn-bubble="you"]')).not.toBeNull();
  await userEvent.click(find('[data-last-turn-bubble="you"]') as HTMLElement);
  const offered = () =>
    [...document.querySelectorAll("[data-conversation] [data-try-again]")].map((button) =>
      button.getAttribute("data-try-again"),
    );
  await expect.poll(offered).toEqual(["ask-docs", "ask-release"]);
  await userEvent.click(find('[data-conversation] [data-try-again="ask-docs"]') as HTMLElement);
  await expect
    .poll(() => bridge.requests("inf:firstmate:try-again"))
    .toEqual([[{ askId: "ask-docs" }]]);
});
