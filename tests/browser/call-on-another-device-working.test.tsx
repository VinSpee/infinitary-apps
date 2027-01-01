import * as m from "@shared/i18n/messages.generated";
import type { CallNow } from "@shared/liveVoice";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { find, openFollowing } from "./callTurnLine";

const STUDIO: CallNow = { call: { callId: "call-studio", device: "Studio" } };
const words = m.uiCallOtherDevice({ device: "Studio" });
const row = () => find('[data-other-call="row"]');
const refused = () => row()?.querySelector('[role="alert"]');
const end = () => row()?.querySelector<HTMLElement>("[data-call-end]") as HTMLElement;

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay": End reads as
 * working from the press while the first mate's computer has not answered
 * (primitives/predicted-changes.md), and a refused one says why.
 */
test("End on another device's call reads as working until it is answered, and says why it was not made", async () => {
  const answer = deferred<{ ok: true }>();
  const bridge = await openFollowing((bridge) =>
    bridge.answer("inf:call:end", () => answer.promise),
  );
  bridge.push("inf:call:now", STUDIO);
  await expect.poll(() => row()?.textContent).toBe(words);

  await userEvent.click(end());
  await expect.poll(() => row()?.textContent).toBe(m.uiButtonPending());
  expect(end().getAttribute("aria-busy")).toBe("true");
  // A second press while the first is out asks for nothing more.
  end().click();
  expect(bridge.requests("inf:call:end")).toEqual([["call-studio"]]);

  answer.reject(new Error("Studio's call could not be ended."));
  await expect.poll(() => refused()?.textContent).toBe("Studio's call could not be ended.");
  expect(end().getAttribute("aria-busy")).not.toBe("true");

  // Settings covers the message box, so the top bar says it, as an alert too.
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings() }));
  await expect
    .poll(() => find('[data-other-call="chip"] [role="alert"]')?.textContent)
    .toBe("Studio's call could not be ended.");
});
