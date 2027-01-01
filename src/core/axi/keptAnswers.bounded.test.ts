/**
 * The rule a slow command's kept answer keeps (the bug: a command that waited behind it ended
 * first, and its answer was read back to nobody): in any order of asks, work that ends, waits,
 * answers that print and shells that go, each kept answer is printed by exactly one command;
 * while one is kept, no command of its tool starts work of its own, nor does one that is gone;
 * and a waiting command is answered before its own minute ends, told that the earlier one still
 * runs only then.
 * A bounded check run on the real `KeptAnswers`.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandEnd, KeptAnswers } from "./keptAnswers";

const MINUTE = 60_000;
/** What docs/axi-commands/kept-until-printed.md promises a waiting command. */
const ANSWERED_BY = MINUTE - 750;

const EVENTS = [
  "ask",
  "work ends",
  "prints",
  "first goes",
  "last goes",
  "wait",
  "long wait",
] as const;
type Event = (typeof EVENTS)[number];
const WAITS: Partial<Record<Event, number>> = { wait: 25_000, "long wait": 61_000 };
const AFTER_THE_FIRST_ASK = 5;
const WORKS = ["first", "second"];
/** Two kept works can end in the order they began, or in the other. */
const ENDS = ["in order", "in the other order"] as const;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => void vi.useRealTimers());

type Command = { end: CommandEnd; asked: number; has?: string };

/** Why the rule does not hold after `events`, or "nothing" when the last of them had nothing to act on. */
async function broken(
  ends: (typeof ENDS)[number],
  events: readonly Event[],
): Promise<string | undefined> {
  const kept = new KeptAnswers<string>();
  const running: (() => void)[] = [];
  const keep = (tool: string, name: string, place: number) =>
    kept.keep({
      tool,
      command: name,
      op: "files.copy",
      place,
      work: new Promise((done) => void running.push(() => done(name))),
    });
  WORKS.forEach((name, place) => {
    keep("this tool", name, place);
  });
  keep("another tool", "not yours", WORKS.length);
  running.pop()?.();

  const commands: Command[] = [];
  const printed: string[] = [];
  const wrong: string[] = [];
  const live = () => commands.filter((one) => !one.end.over);
  const print = (one: Command) => {
    one.end.end(true);
    printed.push(one.has as string);
  };
  const ask = () => {
    const one: Command = { end: new CommandEnd(), asked: Date.now() };
    commands.push(one);
    // As the channel runs a command: its process is stopped at its minute.
    const minute = setTimeout(() => {
      if (one.has === undefined) wrong.push("a command had no answer in its minute");
      one.end.end(false);
    }, MINUTE);
    void one.end.printed.then(() => clearTimeout(minute));
    void kept.readBack("this tool", one.end, one.asked + ANSWERED_BY).then((earlier) => {
      if (one.end.over) {
        if (!earlier) wrong.push("a command that was gone began work");
        return;
      }
      if (earlier?.answer !== undefined) {
        one.has = earlier.answer;
        return;
      }
      if (!earlier && printed.length < WORKS.length) wrong.push("work began beside a kept answer");
      if (earlier && Date.now() < one.asked + ANSWERED_BY)
        wrong.push("told too early to ask again");
      one.end.end(true);
    });
    return one;
  };

  for (const [at, event] of events.entries()) {
    const holding = live().find((one) => one.has !== undefined);
    const nothing =
      (event === "work ends" && running.length === 0) ||
      (event === "prints" && !holding) ||
      (event === "first goes" && live().length === 0) ||
      (event === "last goes" && live().length < 2);
    if (nothing && at === events.length - 1) return "nothing";
    if (event === "ask") ask();
    else if (event === "work ends") (ends === "in order" ? running.shift() : running.pop())?.();
    else if (event === "prints" && holding) print(holding);
    else if (event === "first goes") live()[0]?.end.end(false);
    else if (event === "last goes") live().at(-1)?.end.end(false);
    await vi.advanceTimersByTimeAsync(WAITS[event] ?? 0);
  }

  // Whatever came before, commands that only ask and print read all that is left.
  for (const end of running.splice(0)) end();
  for (const one of live()) one.end.end(false);
  for (let left = WORKS.length - printed.length; left > 0; left--) {
    const one = ask();
    await vi.advanceTimersByTimeAsync(0);
    if (one.has === undefined) return `no command could read what was left after ${printed}`;
    print(one);
  }
  ask();
  await vi.advanceTimersByTimeAsync(0);
  if (live().length > 0) wrong.push("a command waited with nothing kept for it");
  if ([...printed].sort().join() !== WORKS.join()) wrong.push(`printed ${printed}`);
  return wrong[0];
}

it("prints every kept answer once, however asks, ends, waits and lost shells fall", async () => {
  const wrong: string[] = [];
  let orders = 0;
  const all = async (ends: (typeof ENDS)[number], events: Event[]) => {
    const why = await broken(ends, events);
    if (why === "nothing") return;
    orders++;
    if (why) wrong.push(`${events.join(", ")}, ending ${ends}: ${why}`);
    if (events.length <= AFTER_THE_FIRST_ASK)
      for (const event of EVENTS) await all(ends, [...events, event]);
  };
  for (const ends of ENDS) await all(ends, ["ask"]);
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(orders).toBe(6705);
}, 60_000);
