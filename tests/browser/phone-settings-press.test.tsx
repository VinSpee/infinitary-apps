import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE, PLATFORM_ATTRIBUTE } from "@shared/platform";
import type { RunbookView } from "@shared/runbooks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openWindow } from "./window";

/**
 * From "client-side prediction robustly across the whole app": Settings in a
 * phone's browser draws a switch at the press, as the window's own Settings
 * does, and puts it back with the reason when the first mate's computer
 * refuses (primitives/predicted-changes.md).
 */

const PAIRED: ThisMac = {
  role: "view",
  name: "Studio Mac",
  address: "localhost:47624",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1,
  caughtUp: 0,
};
const BOOK: RunbookView = {
  id: "tide-tables",
  name: "Tide tables",
  description: "How to read the harbour's tide tables.",
  enabled: false,
  source: "personal",
};

test("a runbook's switch in a phone's Settings stands at its new value at the press, and goes back when refused", async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "darwin");
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:devices:this-mac", PAIRED);
  let kept = BOOK;
  bridge.answer("inf:settings:runbooks:get", () => [kept]);
  const made = deferred<RunbookView[]>();
  bridge.answer("inf:settings:runbooks:set", () => made.promise);
  await page.viewport(393, 852);
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: m.phoneCommonSettings() }));
  const runbooks = () => document.querySelector<HTMLElement>("[data-phone-open=runbooks]");
  await expect.poll(runbooks).not.toBeNull();
  runbooks()?.focus();
  await userEvent.keyboard("{Enter}");
  const onOff = page.getByRole("switch", { name: BOOK.name });
  await expect.element(onOff).not.toBeChecked();

  await userEvent.click(onOff);
  await expect.element(onOff).toBeChecked();
  expect(bridge.requests("inf:settings:runbooks:set")).toEqual([[BOOK.id, true]]);
  kept = { ...BOOK, enabled: true };
  made.resolve([kept]);
  await expect.element(onOff).toBeChecked();

  bridge.answer("inf:settings:runbooks:set", () => {
    throw new Error("The tide tables are locked.");
  });
  (onOff.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(page.getByText("The tide tables are locked.")).toBeVisible();
  await expect.element(onOff).toBeChecked();
});
