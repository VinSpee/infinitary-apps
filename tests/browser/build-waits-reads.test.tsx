import { type BuildWaits, buildsElsewhereWords } from "@shared/buildWaits";

import * as m from "@shared/i18n/messages.generated";
import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useBuildWaits } from "../../src/renderer/src/cards/useBuildWaits";
import { fakeBridge } from "./bridge";
import { slowReads } from "./slowReads";

/**
 * When a shown plan card reads the waits where its builds may run, and what
 * the line above its buttons says meanwhile, drawn alone: the whole window's
 * own test is `build-waits.test.tsx`.
 */

const waitsOf = (home: number, builds: string[], mini?: number): BuildWaits => ({
  ok: true,
  computers: [
    { id: "this-mac", name: "Kestrel", waiting: home },
    { id: "dev-mini", name: "Harbor mini", ...(mini === undefined ? {} : { waiting: mini }) },
  ],
  plan: "dev-mini",
  builds,
});
const runs = (count: number) => m.buildMenuHeavyRunsWaiting({ count });
const unknownInLine = m.buildMenuWaitUnknownInLine();
/** The line where the builds run on Kestrel and the plan ran on Harbor mini. */
const onKestrel = (buildsWait: string, planWait: string) =>
  m.buildMenuBuildsElsewhere({ builds: "Kestrel", buildsWait, plan: "Harbor mini", planWait });

let menuOpened = () => {};
function Line() {
  const read = useBuildWaits("card-plan", "approve");
  menuOpened = read.menuOpened;
  return <p data-line>{buildsElsewhereWords(read.waits, undefined).join(" ")}</p>;
}
const elsewhere = () => document.querySelector("[data-line]")?.textContent;

let close = () => {};
/** The line on the page, its reads held until the test answers them. */
function lineShown() {
  const bridge = fakeBridge({});
  const waits = slowReads(bridge, "inf:cards:build-waits");
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<Line />));
  close = () => {
    root.unmount();
    host.remove();
  };
  return waits;
}

/** The window goes out of sight and comes back, as from another Space. */
function seenAgain() {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
}
afterEach(() => {
  close();
  vi.restoreAllMocks();
});

// The review of the line above the buttons: a lost count leaves it standing and says the wait is unknown.
test("the line above the buttons stays with its waits unknown when a read fails or the window was long out of sight", {
  timeout: 60_000,
}, async () => {
  const waits = lineShown();
  const known = onKestrel(runs(67), runs(3));
  const lost = onKestrel(unknownInLine, unknownInLine);
  waits.answer(waitsOf(67, ["this-mac"], 3));
  await expect.poll(elsewhere).toBe(known);

  // Section: a failed read, after which an unknown wait is read once more soon, not at the next round.
  const asked = waits.count();
  await expect.poll(() => waits.count(), { timeout: 10_000 }).toBeGreaterThan(asked);
  waits.fail("The connection went.");
  await expect.poll(elsewhere).toBe(lost);
  const failed = waits.count();
  await expect.poll(() => waits.count(), { timeout: 10_000 }).toBeGreaterThan(failed);
  const answered = waits.count();
  waits.answer(waitsOf(67, ["this-mac"]));
  await expect.poll(elsewhere).toBe(onKestrel(runs(67), unknownInLine));
  await expect.poll(() => waits.count(), { timeout: 2_500 }).toBeGreaterThan(answered);
  waits.answer(waitsOf(67, ["this-mac"], 3));
  await expect.poll(elsewhere).toBe(known);

  // Section: back after longer than a count holds, the line stands before any answer.
  const clock = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => clock() + RESOURCE_MAX_AGE_MS + 1);
  seenAgain();
  await expect.poll(elsewhere).toBe(lost);
});

test("the sandbox is named in this window's words, whatever the home called it", async () => {
  const waits = lineShown();
  waits.answer({
    ok: true,
    computers: [
      { id: "this-mac", name: "Kestrel", waiting: 2 },
      { id: "cloud", name: "Cloud-Sandbox", waiting: 0 },
    ],
    plan: "this-mac",
    builds: ["cloud"],
  });
  await expect.poll(elsewhere).toBe(
    m.buildMenuBuildsElsewhere({
      builds: "Cloud sandbox",
      buildsWait: runs(0),
      plan: "Kestrel",
      planWait: runs(2),
    }),
  );
});

// The captain's words: "make sure it's performant". A read whose answer can show nothing is not repeated.
const PAST_A_ROUND_MS = 4_500;
const pastARound = () => new Promise((resolve) => setTimeout(resolve, PAST_A_ROUND_MS));
test.each<[string, BuildWaits]>([
  [
    "one computer",
    {
      ok: true,
      computers: [{ id: "this-mac", name: "Kestrel", waiting: 5 }],
      builds: ["this-mac"],
    },
  ],
  ["no menu", { ok: false, reason: "no-menu" }],
])(
  "with %s the card asks once, and again only when the window is seen again or the menu opens",
  async (_name, said) => {
    const waits = lineShown();
    const asked = waits.count();
    waits.answer(said);
    await pastARound();
    expect(waits.count()).toBe(asked);
    seenAgain();
    expect(waits.count()).toBe(asked + 1);
    waits.answer(said);
    await pastARound();
    expect(waits.count()).toBe(asked + 1);

    // Section: a computer that joined since has its wait read as the menu opens, and the reading goes on.
    menuOpened();
    expect(waits.count()).toBe(asked + 2);
    waits.answer(waitsOf(67, ["this-mac"], 3));
    await expect.poll(elsewhere).toBe(onKestrel(runs(67), runs(3)));
    menuOpened();
    expect(waits.count()).toBe(asked + 2);
    await expect.poll(() => waits.count(), { timeout: 10_000 }).toBe(asked + 3);
  },
  30_000,
);
