import type { HomeMoveProgress } from "@shared/homeMove";
import { expect, it, vi } from "vitest";
import { destination, finished, move, oldHome } from "../../../tests/helpers/homeMoveHarness";
import type { LocalTask } from "./outgoing";
import { HOME_MOVE_WORDS } from "./words";

// The move waits between its looks; here each wait is one turn of the event loop.
vi.mock("node:timers/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...real,
    setTimeout: (_ms: number, value: unknown, options?: { signal?: AbortSignal }) =>
      real.setTimeout(0, value, options),
  };
});

/**
 * INF-24173, from outside issue 2774's first part: a destination that gives no
 * answer about the started tasks "is told as no answer in both passes and
 * asked again before the move gives up" (docs/devices.md, "What crosses").
 */

const handle = 'INF-1 "Fix the footer"';
/** What the destination answers one question about the one started task. */
type Answer = "yes" | "silent" | "refuses";
const ANSWERS: readonly Answer[] = ["yes", "silent", "refuses"];
/** The moment a move that goes past its tasks is stopped here, so no record crosses. */
const PAST_THE_TASKS = "the tasks have moved";
/** How many silences the move takes, with no look at the tasks answered whole between them, before it gives up. */
const SILENCES = 6;

const sequences = (length: number): Answer[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((each) => ANSWERS.map((answer) => [...each, answer]));

type Script = { answers: Answer[]; then: "yes" | "silent" };

async function run({ answers, then }: Script, old: ReturnType<typeof oldHome>) {
  const script = [...answers];
  let silences = 0;
  let asked = false;
  let looks = 0;
  /** The silences the move heard since a look was last answered whole; the click's own look is not the move's. */
  let unheard = 0;
  const heard: Answer[] = [];
  const next = (): Answer => {
    const answer = script.shift() ?? then;
    heard.push(answer);
    if (answer === "silent") {
      silences++;
      if (heard.length > 1) unheard++;
    }
    return answer;
  };
  const task = (more: Partial<LocalTask>): LocalTask => ({
    id: "task-1",
    handle,
    movable: false,
    ...more,
  });
  const { outgoing, progress } = move(old, destination(), {
    projects: () => [],
    now: () => silences * 1_000,
    tasksSilence: { againMs: 0, limitMs: (SILENCES - 1) * 1_000 },
    localTasks: async () => {
      const answer = next();
      if (!asked)
        return [
          answer === "yes"
            ? task({ movable: true })
            : answer === "silent"
              ? task({ refusal: "no answer", unanswered: true })
              : task({ refusal: "refused to be read" }),
        ];
      // Asked, its own move goes on for one look, then the task is there.
      if (answer === "yes") {
        unheard = 0;
        return ++looks > 1 ? [] : [task({ moving: { to: "mini" } })];
      }
      return [
        task({
          moving:
            answer === "silent"
              ? { to: "mini", problem: "no answer", unanswered: true }
              : { to: "mini", problem: "refused on its way" },
        }),
      ];
    },
    moveTask: async () => {
      const answer = next();
      if (answer === "silent") return { ok: false, text: "no answer", unanswered: true };
      if (answer === "refuses") return { ok: false, text: "refused to move" };
      asked = true;
      unheard = 0;
      return { ok: true, text: "" };
    },
    quiesce: async () => {
      throw new Error(PAST_THE_TASKS);
    },
  });
  const answer = await outgoing.start("mini");
  if (!answer.ok) return { heard, unheard, ended: answer.text, progress };
  const ended = (await finished(progress)).text ?? "";
  return { heard, unheard, ended, progress };
}

const askedAgain = (progress: HomeMoveProgress[]) =>
  progress.some((step) => step.text === HOME_MOVE_WORDS.askingAgain("Mac mini"));

it("never tells a silence as a refusal, asks again after each, and gives up only on a refusal or a silence that lasts, for every run of up to four answers", async () => {
  const old = oldHome();
  let tried = 0;
  for (const length of [0, 1, 2, 3, 4])
    for (const answers of sequences(length))
      for (const then of ["yes", "silent"] as const) {
        const { heard, unheard, ended, progress } = await run({ answers, then }, old);
        const label = `${answers.join(", ") || "nothing"}, then ${then}: heard ${heard.join(", ")}, ended "${ended}"`;
        const last = heard.at(-1);
        if (last === "refuses") expect(ended, label).toMatch(/refused/);
        else if (last === "silent") {
          expect(ended, label).toContain(HOME_MOVE_WORDS.stoppedAnswering("Mac mini"));
          expect(unheard, label).toBe(SILENCES);
        } else expect(ended, label).toContain(PAST_THE_TASKS);
        // Whatever ended it is the first refusal: no refusal is asked again.
        expect(heard.slice(0, -1), label).not.toContain("refuses");
        // The first look is the click's own, which the move's first look asks again at once.
        expect(askedAgain(progress), label).toBe(heard.slice(1).includes("silent"));
        tried++;
      }
  expect(tried).toBe(242);
}, 60_000);
