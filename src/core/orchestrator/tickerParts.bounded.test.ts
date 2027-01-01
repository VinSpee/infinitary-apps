/**
 * INF-24911 (freezes on alpha 0.8.24-alpha.305): the minute's idle check held
 * the main thread in one stretch, so it rests between its parts now.
 *
 * The rule (docs/architecture.md, "One clock"): a tick runs its passes in the
 * order they registered, each to its last part before the next one begins, a
 * failed one skips no other, and once a pass is unregistered or the ticker
 * stops, nothing more of it runs.
 *
 * A bounded check on the real `Ticker`: every list of three of the passes
 * below, left alone, and with a stop or each pass's unregistration at every
 * rest. The expected order is worked out from the list alone.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Parts } from "../turnParts";
import { TICK_PERIOD_MS, Ticker } from "./ticker";

/** How many parts a pass has, and which one throws; `whole` never rests. */
type Pass = { parts: number; throws?: number; whole?: true };
const PASSES: Pass[] = [
  { parts: 1, whole: true },
  { parts: 1, throws: 0, whole: true },
  { parts: 1 },
  { parts: 3 },
  { parts: 3, throws: 1 },
];
const LISTS = PASSES.flatMap((one) =>
  PASSES.flatMap((two) => PASSES.map((three) => [one, two, three])),
);
type Cut = { rest: number; ends: "all" | number };

beforeEach(() => {
  // Each reading of this clock is past the slice, so every part ends its turn.
  let at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (at += 10));
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The parts that run, one turn each with a rest before it, and the passes that fail. */
function expected(list: Pass[], cut?: Cut) {
  const ran: string[] = [];
  const failed: number[] = [];
  let rest = 0;
  const ended = (pass: number) =>
    cut !== undefined && rest >= cut.rest && (cut.ends === "all" || cut.ends === pass);
  for (const [at, pass] of list.entries()) {
    for (let part = 0; ; part += 1) {
      rest += 1;
      if (ended(at) || part === pass.parts) break;
      ran.push(`${at}.${part}`);
      if (pass.throws === part) {
        failed.push(at);
        break;
      }
      if (pass.whole) break;
    }
    if (cut?.ends === "all" && rest >= cut.rest) break;
  }
  return { ran, failed, rests: rest };
}

async function run(list: Pass[], cut?: Cut) {
  const ran: string[] = [];
  let rests = 0;
  const end: (() => void)[] = [];
  const ticker = new Ticker({
    now: () => 42,
    betweenPasses: async () => {
      rests += 1;
      if (rests !== cut?.rest) return;
      if (cut.ends === "all") ticker.stop();
      else end[cut.ends]?.();
    },
  });
  for (const [at, pass] of list.entries()) {
    const part = (now: number, index: number) => {
      expect(now).toBe(42);
      ran.push(`${at}.${index}`);
      if (pass.throws === index) throw new Error(`pass ${at}`);
    };
    function* parts(now: number): Parts<void> {
      for (let index = 0; index < pass.parts; index += 1) {
        part(now, index);
        yield;
      }
    }
    end.push(
      pass.whole
        ? ticker.register(`${at}`, TICK_PERIOD_MS, (now) => part(now, 0))
        : ticker.registerParts(`${at}`, TICK_PERIOD_MS, parts),
    );
  }
  const messages = (error: Error) =>
    (error instanceof AggregateError ? error.errors : [error]).map(({ message }) => message);
  const failed = await ticker.tickInTurns().then(() => [], messages);
  return { ran, failed, ticker, rests };
}

it("runs every pass to its last part before the next, whatever fails, stops or is unregistered", async () => {
  let cases = 0;
  for (const list of LISTS) {
    const whole = expected(list);
    const cuts: (Cut | undefined)[] = [undefined];
    for (let rest = 1; rest <= whole.rests; rest += 1)
      for (const ends of ["all", 0, 1, 2] as const) cuts.push({ rest, ends });
    for (const cut of cuts) {
      cases += 1;
      const want = expected(list, cut);
      const got = await run(list, cut);
      expect({ list, cut, ran: got.ran, failed: got.failed }).toEqual({
        list,
        cut,
        ran: want.ran,
        failed: want.failed.map((at) => `pass ${at}`),
      });
      if (cut) continue;
      // The manual tick runs the same parts in the same order, at once.
      got.ran.length = 0;
      expect(() => {
        got.ticker.tick();
        if (want.failed.length === 0) throw new Error("none failed");
      }).toThrow();
      expect(got.ran).toEqual(want.ran);
    }
  }
  expect(cases).toBeGreaterThan(LISTS.length * 13);
});
