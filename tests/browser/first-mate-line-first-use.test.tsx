import type { FirstMatesView } from "@shared/firstMates";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The approved plan's top line: "the computer's name opens the menu" in
 * every window, and a brand-new first mate's, which a join would replace,
 * shows none until its first use (docs/view.md, "The switcher").
 */
test("a brand-new first mate's window names it at the top once its person signs in", async () => {
  const fresh = freshHome();
  const own: FirstMatesView = {
    shown: "own",
    rows: [
      {
        id: "own",
        name: "Mac mini",
        own: true,
        reach: "shown",
        runsWork: false,
        listedAsWork: false,
      },
    ],
    joinsByAddress: true,
    keeps: false,
  };
  const firstRun = fresh["inf:app:first-run"];
  expect(firstRun).toMatchObject({ gateOpen: true, untouched: true });
  const bridge = fakeBridge(fresh);
  bridge.answer("inf:devices:first-mates", own);
  await openSize();
  await openWindow(bridge);
  await expect
    .poll(() => document.querySelector('[data-first-run-gate="open"]'), { timeout: 10_000 })
    .not.toBeNull();
  const line = () => document.querySelector("[data-first-mate-switcher]");
  expect(line()).toBeNull();

  // The first sign-in: the core reads the gate closed, and a join would now keep this first mate.
  const used = subscribed(fresh)["inf:app:first-run"];
  if (!used || typeof used === "function") throw new Error("The home answers no first run");
  const { untouched: _untouched, ...signedIn } = used;
  bridge.answer("inf:app:first-run", signedIn);
  bridge.answer("inf:devices:first-mates", { ...own, keeps: true });
  bridge.push("inf:models:changed", { ok: true });
  await expect
    .poll(() => line()?.getAttribute("aria-label"))
    .toBe(m.devicesFirstMatesMenuNamed({ name: "Mac mini" }));
});
