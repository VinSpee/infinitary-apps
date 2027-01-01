/**
 * The rule a declared repair keeps (the bug: one that took over five minutes
 * was stopped with nothing recorded, or refused with nobody told): in any
 * order of asks, steps, waits and ends, the work behind a request is stopped
 * by nothing but its own hour, is never started again while it runs, and its
 * end is heard exactly once: by every request still waiting for it, or as one
 * late end when the home had already answered them all. A bounded check run on
 * the real `RequestLimit` and `RequestsToTheirEnd`.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type LateEnd,
  noteStep,
  RequestLimit,
  RequestsToTheirEnd,
  requestAbort,
} from "./requestLimit";

const MINUTE = 60_000;
/** What docs/helper.md, "The home's limit on a request", and docs/helper/repair-ends-late.md promise. */
const QUIET = 5 * MINUTE;
const HOUR = 60 * MINUTE;

const EVENTS = ["ask", "step", "wait", "long wait", "value", "error"] as const;
type Event = (typeof EVENTS)[number];
/** Never a multiple that puts two limits at one instant, whose order the rule leaves open. */
const WAITS: Partial<Record<Event, number>> = { wait: 3 * MINUTE, "long wait": 61 * MINUTE };
const AFTER_THE_FIRST_ASK = 5;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => void vi.useRealTimers());

type Work = { step: () => void; end: (how: LateEnd<string>) => void; signal?: AbortSignal };

/** The rule's own account of who hears what, apart from the code under test. */
class Rule {
  now = 0;
  started = 0;
  readonly heard: string[] = [];
  readonly late: string[] = [];
  private work: number | undefined;
  private waiting: { request: number; touched: number }[] = [];

  ask() {
    if (this.work === undefined) {
      this.work = this.now;
      this.started++;
    }
    this.waiting.push({ request: this.heard.push("nothing") - 1, touched: this.now });
  }
  step() {
    if (this.work !== undefined) for (const one of this.waiting) one.touched = this.now;
  }
  end(how: string) {
    if (this.work === undefined) return;
    this.work = undefined;
    if (this.waiting.length === 0) this.late.push(how);
    for (const { request } of this.waiting) this.heard[request] = how;
    this.waiting = [];
  }
  wait(ms: number) {
    for (const until = this.now + ms; this.now < until; this.now += MINUTE) {
      const at = this.now + MINUTE;
      if (this.work !== undefined && at - this.work === HOUR) this.end("stopped");
      for (const one of this.waiting)
        if (at - one.touched === QUIET) this.heard[one.request] = "limit";
      this.waiting = this.waiting.filter((one) => at - one.touched < QUIET);
    }
  }
}

async function broken(events: readonly Event[]): Promise<string | undefined> {
  const rule = new Rule();
  const requests = new RequestLimit({ now: () => Date.now(), onLimit: () => {} });
  const toTheirEnd = new RequestsToTheirEnd<string>();
  const works: Work[] = [];
  const heard: string[] = [];
  const late: string[] = [];
  const saidOf = (caught: unknown) => {
    const text = caught instanceof Error ? caught.message : String(caught);
    return text.includes("had no progress for 5 minutes")
      ? "limit"
      : text.includes("had not ended after 60 minutes")
        ? "stopped"
        : text;
  };
  const work = () =>
    new Promise<string>((resolve, reject) => {
      // Bound to this work's own request, as the code inside it reads it.
      const { signal } = requestAbort();
      const inside = new Promise<void>((next) => {
        works.push({
          step: next,
          end: (how) => ("value" in how ? resolve(how.value) : reject(how.error)),
          ...(signal ? { signal } : {}),
        });
      });
      const steps = async () => {
        await inside;
        noteStep("reading the commits");
        const work = works.find((one) => one.signal === signal);
        for (;;)
          await new Promise<void>((next) => {
            if (work) work.step = next;
          }).then(() => noteStep("reading the commits"));
      };
      void steps();
    });
  for (const event of events) {
    const running = works.at(-1);
    if (event === "ask") {
      const at = heard.push("nothing") - 1;
      rule.ask();
      requests
        .run("t", "check_change", "inf:work:check-change", () =>
          toTheirEnd.run("the same repair", work, (end) =>
            late.push("value" in end ? end.value : saidOf(end.error)),
          ),
        )
        .then(
          (value) => {
            heard[at] = value;
          },
          (caught: unknown) => {
            heard[at] = saidOf(caught);
          },
        );
    } else if (event === "step") {
      rule.step();
      running?.step();
    } else if (event === "value" || event === "error") {
      rule.end(event);
      running?.end(event === "value" ? { value: "value" } : { error: new Error("error") });
    }
    const wait = WAITS[event] ?? 0;
    const stopped = running?.signal?.aborted;
    rule.wait(wait);
    await vi.advanceTimersByTimeAsync(wait);
    if (works.length !== rule.started) return `${works.length} works for ${rule.started}`;
    if (heard.join() !== rule.heard.join()) return `heard ${heard}, not ${rule.heard}`;
    if (late.join() !== rule.late.join()) return `told late ${late}, not ${rule.late}`;
    if (!stopped && running?.signal?.aborted && rule.late.at(-1) !== "stopped")
      return "stopped before its hour";
  }
  return undefined;
}

it("hears every end once, however asks, steps, waits and ends fall", async () => {
  const wrong: string[] = [];
  let orders = 0;
  const all = async (events: Event[]) => {
    if (events.length === 1 + AFTER_THE_FIRST_ASK) {
      orders++;
      const why = await broken(events);
      if (why) wrong.push(`${events.join(", ")}: ${why}`);
      return;
    }
    for (const event of EVENTS) await all([...events, event]);
  };
  await all(["ask"]);
  expect(orders).toBe(6 ** AFTER_THE_FIRST_ASK);
  expect(wrong.slice(0, 5)).toEqual([]);
}, 60_000);
