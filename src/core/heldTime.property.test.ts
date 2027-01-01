import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heldThread, seeded, unevenTurn } from "../../tests/helpers/heldThread";
import { LONGEST_HOLD_MS, limitOnFreeTime } from "./heldTime";

// Outside issue #2707: on a home whose main thread is held most of the time, a limit on a read
// ran out while its answer waited to be delivered. The rule: a limit counts only the time the
// thread was free, so it never ends work the thread had no time to finish, and still ends work
// that never answers once the thread was free for as long as the limit.

const SEED = 0x2707;
const CASES = 400;
const LIMIT = 5_000;
/** What a hold may cost: the beat under way when it began, a timer's rounding and the re-armed limit's. */
const PER_HOLD_MS = 9;

let thread: ReturnType<typeof heldThread>;
beforeEach(() => {
  thread = heldThread();
});
afterEach(() => thread.restore());

describe("a limit on the thread's free time", () => {
  it("ends after its length of free time, however unevenly the thread is held", () => {
    for (let each = 0; each < CASES; each++) {
      const next = seeded(SEED + each);
      const turns = Math.floor(next() * 40);
      let endedAt: number | undefined;
      const began = thread.now();
      let held = 0;
      let holds = 0;
      limitOnFreeTime(LIMIT, () => {
        endedAt = thread.now();
      });
      for (let turn = 0; turn < turns && endedAt === undefined; turn++) {
        const { hold, free } = unevenTurn(next);
        thread.free(free + next() * 200);
        if (endedAt !== undefined) break;
        thread.hold(hold);
        held += hold;
        holds += 1;
      }
      thread.free(LIMIT * 2);
      const free = (endedAt ?? Number.POSITIVE_INFINITY) - began - held;
      const said = `case ${each}: ${holds} holds, ${held} ms held, ended after ${free} ms free`;
      expect(free, said).toBeGreaterThanOrEqual(LIMIT - PER_HOLD_MS * (holds + 1));
      expect(free, said).toBeLessThanOrEqual(LIMIT + 1);
    }
  });

  it("does not run on for a computer that slept: a gap no hold is that long ends it", () => {
    let ended = false;
    limitOnFreeTime(LIMIT, () => {
      ended = true;
    });
    thread.free(1_000);
    thread.hold(LONGEST_HOLD_MS * 3);
    thread.free(1);
    expect(ended).toBe(true);
  });

  it("never ends work that answered first", () => {
    let ended = false;
    const lift = limitOnFreeTime(LIMIT, () => {
      ended = true;
    });
    thread.free(1_000);
    thread.hold(9_000);
    lift();
    thread.free(LIMIT * 3);
    expect(ended).toBe(false);
  });
});
