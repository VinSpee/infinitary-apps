import type { SharingView } from "@shared/sharing";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { intersects } from "./layout";
import { APP_WINDOW, openSize, openWindow } from "./window";

const box = (selector: string) =>
  (document.querySelector(selector) as HTMLElement).getBoundingClientRect();

/** Every row of the greeting shows in its band, clear of the message box and its notices. */
async function showsWhole() {
  const greeting = document.querySelector("[data-stage-greeting]") as HTMLElement;
  await expect.poll(() => greeting.scrollHeight - greeting.clientHeight).toBeLessThanOrEqual(1);
  const band = greeting.getBoundingClientRect();
  for (const row of [
    "[data-stage-greeting-title]",
    "[data-stage-greeting-starters]",
    "[data-stage-greeting-firstmate]",
  ]) {
    const rect = box(row);
    expect(rect.top, row).toBeGreaterThanOrEqual(band.top - 1);
    expect(rect.bottom, row).toBeLessThanOrEqual(band.bottom + 1);
  }
  expect(intersects(band, box("[data-prompt-dock]"))).toBe(false);
  expect(intersects(band, box("[data-diagnostics-notice]"))).toBe(false);
  // The first mate rises with the greeting and stays above it, inside the window.
  const mate = box("[data-character-frame]");
  expect(mate.top + mate.height / 2).toBeLessThan(box("[data-stage-greeting-title]").top);
  expect(mate.top + mate.height / 2).toBeGreaterThan(0);
  return mate.top + mate.height / 2;
}

/**
 * The stage greeting on a released build's first launch (docs/first-launch.md,
 * "The stage greeting"): the Diagnostics notice under the message box raises
 * the input's foot until it is answered, and the first mate and the greeting
 * lift together so every row shows at the opening and the smallest window,
 * then come back down once the notice is answered.
 */
test("stage greeting shows every row above the Diagnostics notice, and settles once it is answered", async () => {
  const home = subscribed(await freshHome());
  home["inf:app:first-run"] = {
    welcomedAt: 1000,
    firstTurnAt: null,
    welcomeState: "consumed",
    greetingState: "stage",
    gateOpen: false,
  };
  const fresh = home["inf:settings:sharing:get"] as SharingView;
  let sharing: SharingView = {
    ...fresh,
    diagnosticsDestination: "https://diagnostics.invalid/events",
    diagnostics: { ...fresh.diagnostics, enabled: true, viewedAt: null },
  };
  const bridge = fakeBridge({
    ...home,
    "inf:settings:sharing:get": () => sharing,
    "inf:settings:sharing:viewed": () => {
      sharing = { ...sharing, diagnostics: { ...sharing.diagnostics, viewedAt: 2000 } };
      return sharing;
    },
  });

  await openSize();
  await openWindow(bridge);
  await expect.poll(() => document.querySelector("[data-stage-greeting]")).not.toBeNull();
  await expect.poll(() => document.querySelector("[data-diagnostics-notice]")).not.toBeNull();

  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await showsWhole();
  await page.viewport(APP_WINDOW.width, APP_WINDOW.height);
  const lifted = await showsWhole();

  await userEvent.click(page.getByRole("button", { name: "OK", exact: true }));
  await expect.poll(() => document.querySelector("[data-diagnostics-notice]")).toBeNull();
  const greeting = document.querySelector("[data-stage-greeting]") as HTMLElement;
  await expect.poll(() => greeting.scrollHeight - greeting.clientHeight).toBeLessThanOrEqual(1);
  await expect
    .poll(() => {
      const mate = box("[data-character-frame]");
      return mate.top + mate.height / 2;
    })
    .toBeGreaterThan(lifted);
});
