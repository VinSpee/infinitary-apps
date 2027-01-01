import * as m from "@shared/i18n/messages.generated";
import type { PersonalExtensionView } from "@shared/personal/manifest";
import type { ThisMac } from "@shared/thisMac";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on a slow network, almost every action i
 * take has a delay", and its approved plan: a press that was not made shows its reason, and one out of reach is
 * refused at the press, in words (docs/personal-panels.md, "The status mark").
 */

const STOPPED: PersonalExtensionView = {
  id: "growth",
  source: "yours",
  by: null,
  title: "Growth",
  placement: { x: "left", y: "top" },
  order: 0,
  size: "content",
  present: true,
  ownPresence: false,
  moves: false,
  running: false,
  reads: [],
  sql: [],
  panel: null,
  frame: { version: "0123456789abcdef" },
  server: null,
  cardViews: [],
  cards: {},
  header: [],
  commands: [],
  error: null,
  stopped: { reason: "unresponsive", at: "2026-11-24T10:00:00.000Z", version: "s1" },
};
const REFUSED = "Growth is being built. Try again once it is ready.";

const controlling = (contact: "in-reach" | "lost"): ThisMac => ({
  role: "view",
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact,
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 1,
});

const details = () => document.querySelector<HTMLElement>('[data-panel-status-details="growth"]');
const said = () => details()?.querySelector('[role="alert"]')?.textContent ?? null;

test("a button in a panel's status mark says why its press was not made, refused or out of reach", async () => {
  const bridge = fakeBridge({
    ...subscribed(freshHome()),
    "inf:devices:this-mac": controlling("in-reach"),
    "inf:plugins:personal:list": { extensions: [STOPPED] },
  });
  let answer = deferred<boolean>();
  bridge.answer("inf:plugins:retry", () => answer.promise);
  await openSize();
  await openWindow(bridge);
  const mark = page.getByRole("button", { name: m.panelMarkStopped(), exact: true });
  await expect.element(mark).toBeVisible();
  await userEvent.click(mark);
  const again = page.getByRole("button", { name: m.panelRetry(), exact: true });

  // The first mate's computer refuses it.
  await userEvent.click(again);
  await expect.poll(() => details()?.textContent).toContain(m.uiButtonPending());
  answer.reject(new Error(REFUSED));
  await expect.poll(said).toBe(REFUSED);
  await expect.element(again).toBeVisible();

  // Pressed again, the old words go while it works.
  answer = deferred();
  await userEvent.click(again);
  await expect.poll(said).toBeNull();
  answer.reject(new Error(REFUSED));
  await expect.poll(said).toBe(REFUSED);

  // Out of reach, nothing is sent.
  bridge.push("inf:devices:this-mac", controlling("lost"));
  await userEvent.click(again);
  await expect.poll(said).toBe(m.shellCardSearchWaitForComputer({ mac: "Mac mini" }));
  expect(bridge.requests("inf:plugins:retry")).toHaveLength(2);
});
