import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-24173, from outside issue 2774: after a first mate moved off this
 * computer, "the person is told" which file keeps its old record in place,
 * in a window that has an input and in one whose first mate's computer
 * refuses it control, which has none.
 */

const PATH = "C:\\Users\\sam\\AppData\\Roaming\\Infinitary\\firstmate.db";

const notice = () => document.querySelector<HTMLElement>("[data-record-left-notice]");
const draws = () =>
  notice()?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ?? false;

test("a window says which file a moved first mate left in place until Try again sets it aside, with an input and with none", async () => {
  const inControl = {
    role: "view" as const,
    name: "MacBook Pro",
    address: "192.168.1.20",
    joinedAt: 1,
    contact: "in-reach" as const,
    readOnly: null,
    heardAt: 1,
    caughtUp: 0,
    runsWork: true,
  };
  const refused = { ...inControl, contact: "lost" as const, controlOff: true as const };
  const bridge = fakeBridge(subscribed(freshHome()));
  let now: typeof inControl | typeof refused = inControl;
  let tried = 0;
  bridge.answer("inf:devices:set-record-aside", () => {
    tried++;
    bridge.push("inf:devices:this-mac", now);
    return { ok: true };
  });
  bridge.answer("inf:devices:this-mac", { ...inControl, recordLeft: { path: PATH } });
  await openSize();
  await openWindow(bridge);
  for (const mac of [inControl, refused]) {
    now = mac;
    bridge.push("inf:devices:this-mac", { ...mac, recordLeft: { path: PATH } });
    await expect.poll(draws).toBe(true);
    expect(notice()?.textContent).toContain(PATH);
    notice()?.querySelector<HTMLElement>("button")?.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(notice).toBeNull();
  }
  expect(tried).toBe(2);
});
