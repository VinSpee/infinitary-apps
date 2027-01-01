import { setImmediate } from "node:timers";
import { expect, it } from "vitest";
import { asAsked } from "../workspace/gitAnswers";
import { LineReadings } from "./lineReadings";

/**
 * Formal verification, bounded check (INF-25658: reading many cards' lines
 * asks git the same question once, while what a card shows stays the same):
 * once a task's lines are asked for, and unless they are being read right
 * then, a reading follows whose every answer git was asked for after that.
 *
 * Every order of `LENGTH` of the steps below runs on a set of readings of its
 * own. Each reading asks the same two questions of one repository, whose
 * answers say how many times it had moved when git was asked.
 */
const LENGTH = 6;
const STEPS = {
  "the repository moves": "moves",
  "a turn passes": "passes",
  "a pass has asked for all": "gathered",
  "a counted change is asked for": "counted",
  "a second counted change is asked for": "second",
  "a change with no count is asked for": "first",
} as const;
type Step = (typeof STEPS)[keyof typeof STEPS];

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function orders(length: number): Step[][] {
  let all: Step[][] = [[]];
  for (let place = 0; place < length; place++)
    all = all.flatMap((order) => Object.values(STEPS).map((step) => [...order, step]));
  return all;
}

/** Runs one order of steps and says what broke the rule, if anything did. */
async function broken(order: readonly Step[]): Promise<string | undefined> {
  let moved = 0;
  let running = 0;
  /** How often the repository had moved when a task was last asked for, until a reading answers it. */
  const owed = new Map<string, number>();
  const now = new Set<string>();
  const wrong: string[] = [];
  let gathered: (() => void) | undefined;
  const git = (question: string) =>
    asAsked("repo", ["rev-parse", question], {}, async () => {
      const answer = String(moved);
      await turn();
      return answer;
    });
  const readings = new LineReadings(
    async (task, sharing) => {
      now.add(task);
      running += 1;
      const owes = owed.get(task) ?? 0;
      owed.delete(task);
      const answers = await sharing(async () => [await git("main"), await git("the line")]);
      if (answers.some((answer) => Number(answer) < owes)) wrong.push(`${task} was read too early`);
      running -= 1;
      now.delete(task);
      return undefined;
    },
    (run) => {
      gathered = run;
    },
  );
  const ask = (task: string, first: boolean) => {
    if (!now.has(task)) owed.set(task, moved);
    readings.ask(task, { computer: "", first });
  };
  const pass = () => {
    const run = gathered;
    gathered = undefined;
    run?.();
  };
  for (const step of order) {
    if (step === "moves") moved += 1;
    else if (step === "passes") await turn();
    else if (step === "gathered") pass();
    else ask(step, step === "first");
  }
  for (let left = 40; left && (owed.size || running); left--) {
    pass();
    await turn();
  }
  if (owed.size) wrong.push(`${[...owed.keys()].join()} was never read`);
  return wrong.length ? `${order.join(", ")}: ${wrong.join("; ")}` : undefined;
}

it(`reads each task's lines after it was asked to, in every order of ${LENGTH} steps`, async () => {
  const all = orders(LENGTH);
  expect(all).toHaveLength(46_656);
  const found: string[] = [];
  for (let from = 0; from < all.length; from += 2_000)
    for (const each of await Promise.all(all.slice(from, from + 2_000).map(broken)))
      if (each) found.push(each);
  expect(found).toEqual([]);
});

it("runs no more than its few readings at once on each computer, and a first count ahead of the rest", async () => {
  const started: string[] = [];
  const ends: (() => void)[] = [];
  let gathered: (() => void) | undefined;
  const readings = new LineReadings(
    async (task) => {
      started.push(task);
      await new Promise<void>((resolve) => ends.push(resolve));
      return undefined;
    },
    (run) => {
      gathered = run;
    },
  );
  const turns = async () => {
    for (let left = 10; left; left--) await turn();
  };
  for (const task of ["one", "two", "three", "four", "five"])
    readings.ask(task, { computer: "", first: false });
  readings.ask("there", { computer: "studio", first: false });
  gathered?.();
  await turns();
  expect(started).toEqual(["one", "two", "three", "there"]);
  readings.ask("new", { computer: "", first: true });
  await turns();
  expect(started).toHaveLength(4);
  ends.shift()?.();
  await turns();
  expect(started.slice(4)).toEqual(["new"]);
  for (let end = ends.shift(); end; end = ends.shift()) {
    end();
    await turns();
  }
  expect(started.slice(5)).toEqual(["four", "five"]);
});
