import type { WorkInvokeChannel } from "@shared/ipc";
import { workRequests } from "@shared/work";
import { PlacedTasks } from "../../src/core/helper/placedTasks";
import { type TaskAsks, toolCallbacks } from "../../src/core/helper/toolCallbacks";
import {
  answerCall,
  type CallbackReach,
  type CallingTask,
} from "../../src/core/placed/placedCallbacks";
import type { CrewmateToolDelegate } from "../../src/core/session/tools";
import { scratchDir } from "./scratchDirs";

export const CROSSING_TASK = "task-crossing";
export const EVERY_CHANGE = [
  "followup-build-rows",
  "report-waits-on",
  "tasks-tag",
  "tasks-side-effect",
  "tasks-batches",
  "task-markers",
  "check-list-card",
  "read-many-runs",
  "review-window-reads",
  "read-tasks",
];

/**
 * A computer that runs work, asking a home over the wire: each request is
 * parsed by its declared schema as the connection parses it, then answered
 * by the home's own `answerCall` with the home's callbacks.
 */
export function crossing(
  home: Partial<CrewmateToolDelegate>,
  homeChanges: readonly string[],
  // A stand-in home that takes each proof piece, for a report that sends proof before it.
  takesMedia = false,
) {
  const asked: WorkInvokeChannel[] = [];
  /** What the home answered, as it crossed. */
  const answered: unknown[] = [];
  const placed = {
    task: CROSSING_TASK,
    deviceId: "work-computer",
    ledger: { begin: () => {} },
    live: async () => ({ callbacks: home }),
  } as unknown as CallingTask;
  const asks: TaskAsks = {
    task: CROSSING_TASK,
    call: async (channel, fields) => {
      asked.push(channel);
      if (takesMedia && channel === "inf:work:media") return undefined as never;
      const [request] = workRequests[channel as keyof typeof workRequests].request.parse([
        { task: CROSSING_TASK, ...fields },
      ]);
      const home = {
        host: () => undefined,
        asksRunWatch: () => true,
      } as unknown as CallbackReach;
      const answer = await answerCall(home, placed, channel, request as Record<string, unknown>);
      answered.push(answer);
      return answer as never;
    },
    withDeadline: (_channel, run, toolSignal) => run(toolSignal ?? new AbortController().signal),
    log: () => {},
  };
  const tasks = new PlacedTasks(scratchDir("infinitary-tool-crossing-"));
  return {
    asked,
    answered,
    tasks,
    computer: toolCallbacks(asks, tasks.ensure(CROSSING_TASK), {
      tasks,
      homeChanges: () => homeChanges,
    }),
  };
}
