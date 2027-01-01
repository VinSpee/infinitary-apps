import { CLOUD } from "@shared/runsIn";
import { expect, it } from "vitest";
import { automaticCloudCrew } from "../../../tests/helpers/automaticCloudCrew";
import { BOAT } from "../../../tests/helpers/cloudCrew";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";

// Formal verification (bounded check), intent: the approved plan for Automatic with a cloud sandbox.
// Rules: 1. "No code reaches an account without a yes for that project and account", however the
// sandbox was chosen. 2. Work goes to a sandbox "only where a direction of yours says so" or its Runs
// on names one. 3. "The place is set once at the start and only a move changes it." 4. A task that
// Automatic picked for the cloud never waits for it. 5. "Run on a computer ... stops asking about
// that project" by the direction it quoted. 6. A task named for a sandbox never runs elsewhere.
// Bound: every order of up to 4 of the steps below on a project's two tasks, through the real
// comparison, supervisor, records, card and choice of account. The oracle is what the person said and
// did, kept by the test alone. Not reached: a second account or project, two paired computers
// (automaticPlacementCloud.bounded.test.ts), and two steps at one moment, save a pause as a start
// that Allow let through is answered.

fakeCrewTimersEachTest();

const TASKS = ["links", "typos"] as const;
type TaskId = (typeof TASKS)[number];

function world() {
  const h = automaticCloudCrew();
  for (const id of TASKS) h.queue(id, id === "links" ? "Repair links in the docs" : "Fix typos");
  return { ...h, yes: false, stopped: false, named: false, freed: 0 };
}
type World = ReturnType<typeof world>;

/** Lets starts go on until one is where the step wants it, or none gets there. */
const turns = async (until: () => boolean) => {
  for (let n = 0; n < 100 && !until(); n++) await new Promise(setImmediate);
};

const tried = (id: TaskId) => async (w: World) => {
  if (w.tasks.get(id)?.status !== "open") return false;
  await w.supervisor.starts.dispatchQueuedTask(id);
};
/** Each step answers false when it changed nothing: what follows was then checked without it. */
const STEPS: Record<string, (w: World) => unknown> = {
  "the first task is tried": tried("links"),
  "the second task is tried": tried("typos"),
  "Allow is pressed": (w) => {
    const card = w.ask();
    if (!card) return false;
    w.yes = true;
    w.supervisor.cardActions.act(card.id, "allow");
  },
  "Allow is pressed, and the account is paused before a start it lets through is answered": async (
    w,
  ) => {
    const card = w.ask();
    if (!card || w.account.paused) return false;
    let answer = () => {};
    w.slow.answer = new Promise((resolve) => {
      answer = resolve;
    });
    w.yes = true;
    w.supervisor.cardActions.act(card.id, "allow");
    const picked = () =>
      TASKS.filter((id) => {
        const task = w.tasks.get(id);
        return task?.status === "open" && task.placement?.snapshot.computerId === CLOUD;
      });
    await turns(() => picked().length > 0);
    const held = picked();
    w.account.paused = true;
    delete w.slow.answer;
    answer();
    await turns(() => held.every((id) => w.tasks.get(id)?.status !== "open" || w.waits(id)));
    w.freed += held.length;
  },
  "Run on a computer is pressed": (w) => {
    const card = w.ask();
    if (!card) return false;
    if (card.body.includes("standing direction")) w.stopped = true;
    // The card lists the tasks that wait on it, which this press moves; one named and not tried yet stays named.
    if (card.body.includes("“Fix typos” would run there")) w.named = false;
    w.supervisor.cardActions.act(card.id, "computer");
  },
  "the second task is named for a sandbox": (w) => {
    if (w.named || !w.name("typos", CLOUD)) return false;
    w.named = true;
  },
  "the account is paused, or turned on": (w) => {
    w.account.paused = !w.account.paused;
    w.supervisor.starts.cloud.recheck();
  },
  "the yes is taken back": (w) => {
    if (!w.yes) return false;
    w.yes = false;
    w.store.remove(BOAT.id);
    w.store.add(BOAT);
  },
  "the direction is retired, or saved again": (w) => {
    if (w.directions.length) w.directions.splice(0);
    else w.directions.push("Code-only work runs in a cloud sandbox.");
  },
  "the comparison starts afresh": (w) => w.compareAfresh(),
};
const LENGTH = 4;

it("sends a task to a cloud sandbox only by a direction or its own Runs on and with a yes, never makes a picked one wait, and leaves it where it started, in any order", {
  timeout: 600_000,
}, async () => {
  const seen = { orders: 0, picked: 0, computer: 0, asked: 0, stopped: 0, waited: 0, freed: 0 };
  const queue = Object.keys(STEPS).map((step) => [step]);
  for (let order = queue.pop(); order; order = queue.pop()) {
    const w = world();
    const about = order.join(", ");
    const places = new Map<TaskId, string | null>();
    let still = false;
    for (const step of order) {
      const allowed = () => w.yes && !w.account.paused;
      const before = { directed: w.directions.length > 0, named: w.named };
      still = (await STEPS[step]?.(w)) === false;
      await tick();
      // A start that began reads and writes real files, which the fake clock does not wait for.
      for (const id of TASKS)
        for (let n = 0; w.tasks.get(id)?.status !== "open" && !w.tasks.get(id)?.sessionFile; n++) {
          if (n > 2000 || w.sessionSpecs.length >= places.size + 1) break;
          await new Promise(setImmediate);
        }
      for (const id of TASKS) {
        const task = w.tasks.get(id);
        const named = id === "typos" && w.named;
        const place = task?.runsIn ?? null;
        if (task?.status === "open") {
          expect(w.opened, about).not.toContain(id);
          if (w.waits(id)) {
            // Rule 4: only a task the person named waits.
            expect(named, `${about}: ${id} waits`).toBe(true);
            seen.waited++;
          } else if (
            !still &&
            step.startsWith(id === "links" ? "the first task is tried" : "the second task is tried")
          )
            throw new Error(`${about}: ${id} neither started nor said why it waits`);
          continue;
        }
        const kept = places.get(id);
        if (kept !== undefined) {
          expect(place, `${about}: ${id} moved`).toBe(kept);
          continue;
        }
        places.set(id, place);
        if (place === CLOUD) {
          expect(allowed(), `${about}: ${id} without a yes`).toBe(true);
          expect(before.directed || named, `${about}: ${id} with no direction`).toBe(true);
          if (!named) seen.picked++;
        } else {
          expect(named, `${about}: ${id} was named for a sandbox`).toBe(false);
          seen.computer++;
        }
      }
      const asks = w.ask()?.body.includes("standing direction") === true;
      if (asks) seen.asked++;
      if (w.stopped) {
        expect(asks, `${about}: asks again`).toBe(false);
        seen.stopped++;
      }
    }
    if (!still && order.length < LENGTH)
      for (const step of Object.keys(STEPS)) queue.push([...order, step]);
    seen.orders++;
    seen.freed += w.freed;
    w.stopComparing();
    await w.supervisor.disposeAll();
    w.db.close();
    await freeSpentMemory();
  }
  // The orders reach tasks that start at each place, a card up, one answered, tasks that wait, and picks refused before they began.
  expect(seen.orders).toBeGreaterThan(1500);
  for (const reached of [
    seen.picked,
    seen.computer,
    seen.asked,
    seen.stopped,
    seen.waited,
    seen.freed,
  ])
    expect(reached).toBeGreaterThan(50);
});
