import { readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { BrowserViewer } from "../browser/browserViews";
import { SomeoneHere } from "../someoneHere";
import { DownloadPresence, nobodyHere } from "./downloadPresence";

// A download runs at full speed only when nobody is known to be there (docs/paced-downloads.md):
// a computer that cannot tell counts as in use, and on the first mate's computer so does anyone at
// a connected window or phone. Fixture: the real `SomeoneHere` with windows and phones that say
// each thing they can, and real files read as the relay reads them.
// Failure: full speed while someone is, or may be, there; or a word that outlives its app.

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function viewer(): BrowserViewer & { leave: () => void } {
  const gone: (() => void)[] = [];
  return {
    onGone: (listener: () => void) => gone.push(listener),
    leave: () => {
      for (const listener of gone) listener();
    },
  } as unknown as BrowserViewer & { leave: () => void };
}

it("says away only when this computer is known unused and nobody is at any window or phone", () => {
  const using = [undefined, true, false];
  const own = [undefined, true, false];
  const window = ["none", "front", "behind", "here", "not here", "here, then not", "gone"] as const;
  const phone = ["none", "connected", "gone"] as const;
  let tried = 0;
  for (const u of using)
    for (const o of own)
      for (const w of window)
        for (const p of phone) {
          const someone = new SomeoneHere();
          if (o !== undefined) someone.own(o);
          const at = viewer();
          if (w === "front" || w === "behind") someone.front(at, w === "front");
          else if (w !== "none") someone.here(at, w !== "not here");
          if (w === "here, then not") someone.here(at, false);
          if (w === "gone") at.leave();
          const held = viewer();
          if (p !== "none") {
            // Every ask it makes says so again.
            someone.phone(held);
            someone.phone(held);
          }
          if (p === "gone") held.leave();
          const there = o === true || w === "front" || w === "here" || p === "connected";
          expect([u, o, w, p, nobodyHere(u, someone.anywhere())]).toEqual([
            u,
            o,
            w,
            p,
            u === false && !there,
          ]);
          // A phone in hand never holds back the notifications meant for it.
          expect(someone.any()).toBe(o === true || w === "front" || w === "here");
          tried++;
        }
  expect(tried).toBe(189);
  // A work computer has only its own word.
  expect(using.map((u) => nobodyHere(u))).toEqual([false, false, true]);
});

it("keeps saying while a relay asks, follows a change, takes a running download up again and stops with it", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  stops.push(() => vi.useRealTimers());
  const folder = join(scratchDir("download-presence-"), "downloads");
  let now = 1_800_000_000_000;
  let away = false;
  const opened: DownloadPresence[] = [];
  const open = () => {
    const presence = new DownloadPresence({
      folder,
      relay: () => "/relay",
      away: () => away,
      now: () => now,
    });
    stops.push(() => presence.dispose());
    opened.push(presence);
    return presence;
  };
  const said = () => readFileSync(join(folder, "presence"), "utf8");
  const pass = async (ms: number, asks: boolean) => {
    for (let gone = 0; gone < ms; gone += 2_000) {
      now += 2_000;
      if (asks) utimesSync(join(folder, "asking"), now / 1_000, now / 1_000);
      vi.advanceTimersByTime(2_000);
      // The pass the timer began, its file writes included.
      for (const presence of opened) await presence["saying"];
    }
  };
  const first = open();
  expect(await first.forRun()).toEqual({ relay: "/relay", folder });
  expect(said()).toBe(`in-use ${now}\n`);
  away = true;
  await pass(2_000, true);
  expect(said()).toBe(`away ${now}\n`);
  first.dispose();
  const last = said();
  await pass(4_000, true);
  expect(said()).toBe(last);
  // The app is back while the download still asks.
  const presence = open();
  await vi.waitFor(() => expect(said()).toBe(`away ${now}\n`));
  await pass(14_000, false);
  expect(said).toThrow();
  // The next one starts the telling again, whatever the passes before it found.
  expect(await presence.forRun()).toEqual({ relay: "/relay", folder });
  await pass(2_000, true);
  expect(said()).toBe(`away ${now}\n`);
  // The computer sleeps, or its clock is set, and the app's passes run before the relay asks.
  for (const jump of [3_600_000, -7_200_000]) {
    now += jump;
    await pass(6_000, false);
    await pass(2_000, true);
    expect(said()).toBe(`away ${now}\n`);
  }
});

it("offers no relay where the app ships none", async () => {
  const folder = join(scratchDir("download-presence-"), "downloads");
  const presence = new DownloadPresence({ folder, relay: () => null, away: () => true });
  stops.push(() => presence.dispose());
  expect(await presence.forRun()).toEqual({ folder });
});
