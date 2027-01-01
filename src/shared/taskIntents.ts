import { type CrewTranscript, emptyTranscript } from "./crewTranscript";
import type { IntentEvidence } from "./intents";
import type { Slot } from "./modelSlots";
import type { TaskTagView } from "./tags";
import { taskMovesOf } from "./taskMoves";
import type { TaskClosedReason, TaskView } from "./tasks";

/**
 * The tasks' half of the intent table (./intents.ts): a task as its row and
 * its record show it with a press drawn over it, and what one reading of the
 * task says of that press. Start, Done, Decline, Stop and a line to a
 * crewmate settle as the phone settles them (`ios/.../PhoneIntents.swift`),
 * except Done with a `note`: its task stays open for another card, so the
 * answer's leaving settles it, where the phone waits for the task to close;
 * the fixture is `PhoneIntents.json`, its `tasks` and `crew`.
 */

/** A task as a window draws it; `stopping` is this window's own, never the home's. */
export type ShownTask = TaskView & { stopping?: true | undefined };

/** A press on a task. A start's `start-anyway` is Start now on work that waits for a computer with room. */
export type TaskIntent = { task: string } & (
  | { kind: "start"; move: "start-task" | "start-anyway" | "continue-task" }
  /** `note` is the answer it reads away where the task may stay open behind it, for another card that still asks. */
  | { kind: "finish"; ending: "answer-done" | "dismiss-question"; note?: string }
  | { kind: "drop" | "closeDone" | "queue" | "unqueue" | "interrupt" }
  | { kind: "pin"; on: boolean }
  /** `tags` are the ones the window can name; the task then carries exactly `ids`. */
  | { kind: "tags"; ids: readonly string[]; tags: readonly TaskTagView[] }
  /** Another model or level for started work, as the menu it was picked from names it. */
  | { kind: "model"; to: { model?: string; name?: string; level?: Slot }; running: string }
  /** The switch or change already waiting: run now, or given up. */
  | { kind: "modelSwitch" | "effortSwitch"; now: boolean }
);

export type TaskIntentKind = TaskIntent["kind"];

/** Presses on one part of a task settle in the order made; its place in the work, its pin and its tags are apart. */
export function taskFacet(kind: TaskIntentKind): string {
  if (kind === "pin" || kind === "tags" || kind === "interrupt") return kind;
  if (kind === "model" || kind === "modelSwitch") return "model";
  return kind === "effortSwitch" ? "effort" : "place";
}

const closed = (task: TaskView) => task.status === "done" || task.status === "dropped";
const attempting = (task: TaskView) =>
  task.startAttempt?.phase === "preparing" || task.startAttempt?.phase === "checking";
const when = (holds: boolean): IntentEvidence => (holds ? "holds" : "lacks");
/** Its moves as the home sent them, or as the home works them out where a row carries none. */
const allows = (task: TaskView, move: Extract<TaskIntent, { kind: "start" }>["move"]) =>
  (task.moves ?? taskMovesOf(task))?.[move]?.ok !== false;

function closedAs(
  task: TaskView,
  status: "done" | "dropped",
  reason?: TaskClosedReason,
): IntentEvidence {
  if (!closed(task)) return "lacks";
  return task.status === status && (reason === undefined || task.closedReason === reason)
    ? "holds"
    : "void";
}

/** What one reading of the task says of one press. */
export function taskEvidence(intent: TaskIntent, task: ShownTask): IntentEvidence {
  switch (intent.kind) {
    case "finish":
      if (intent.note !== undefined && !closed(task))
        return when(task.answerNoteId !== intent.note);
      return closedAs(task, "done", "answered");
    case "closeDone":
      return closedAs(task, "done");
    case "drop":
      return closedAs(task, "dropped");
    case "pin":
      return when((task.pinnedAt !== undefined) === intent.on);
    case "tags": {
      const carried = new Set((task.tags ?? []).map((tag) => tag.id));
      return when(
        carried.size === new Set(intent.ids).size && intent.ids.every((id) => carried.has(id)),
      );
    }
  }
  if (closed(task)) return "void";
  switch (intent.kind) {
    case "start": {
      const under =
        task.status === "active" && (task.activity === "starting" || task.activity === "running");
      return when(attempting(task) || under || !allows(task, intent.move));
    }
    case "queue":
      return when(
        task.status === "active"
          ? task.backlogSince === undefined
          : attempting(task) || task.startPolicy === "when-ready",
      );
    case "unqueue":
      return when(
        task.status === "active"
          ? task.backlogSince !== undefined
          : task.startPolicy === "on-request",
      );
    case "interrupt":
      if (task.status !== "active") return "void";
      return when(task.stopping === true || task.activity !== "running");
    case "model": {
      const { model, name, level } = intent.to;
      const view = task.modelSwitch;
      if (!view) return when(model !== undefined && task.model === model);
      return when(
        (view.to === undefined || name === undefined || view.to === name) &&
          (view.level === undefined || level === undefined || view.level === level),
      );
    }
    case "modelSwitch":
    case "effortSwitch": {
      const view = intent.kind === "modelSwitch" ? task.modelSwitch : task.effortSwitch;
      if (!view) return "holds";
      if (view.state !== "switching") return "lacks";
      return intent.now ? "holds" : "void";
    }
  }
}

/**
 * A closed task waits for nothing, asks nothing and moves nowhere, as the home's own reading says: anything left here
 * would still list it under Waiting on you, draw its box over the line saying how it closed, or offer a press the home
 * refuses. A switch already running goes on through the close. src/core/tasks/pressedReading.test.ts reads a real close
 * beside this one, so a field the home starts to leave out fails there.
 */
const closing = (
  task: ShownTask,
  status: "done" | "dropped",
  closedReason: TaskClosedReason,
  at: number,
): Partial<ShownTask> => ({
  status,
  closedReason,
  closedAt: at,
  activity: null,
  flags: { blocked: false, held: false, needsYou: false, ready: false },
  startNotice: undefined,
  queueWait: undefined,
  waits: [],
  waitChain: undefined,
  blockedBy: [],
  blockedSince: undefined,
  backlogSince: undefined,
  backlogStop: undefined,
  savedPlan: undefined,
  captainWait: undefined,
  answerNoteId: undefined,
  answerSince: undefined,
  crewFiling: undefined,
  filingNew: undefined,
  modelSwitch: task.modelSwitch?.state === "switching" ? task.modelSwitch : undefined,
  modelSwitchable: undefined,
  effortSwitch: undefined,
  movable: undefined,
});

/** What unstarted work still waits on once its wait for Start or its failed start is over: other work, or a time. */
function heldStill(task: ShownTask): Partial<ShownTask> {
  const waits = task.waits?.filter((wait) => wait.kind !== "backlog");
  return {
    waits,
    startNotice: undefined,
    // A failed start leads its line, so that line goes with it whatever else holds the task.
    queueWait: waits?.length && !task.startNotice ? task.queueWait : undefined,
  };
}

function changed(intent: TaskIntent, task: ShownTask, at: number): Partial<ShownTask> {
  switch (intent.kind) {
    case "start":
      return {
        startAttempt: { phase: "preparing", since: at },
        startNotice: undefined,
        queueWait: undefined,
      };
    case "finish":
      if (intent.note !== undefined) return { answerNoteId: undefined, answerSince: undefined };
      return closing(task, "done", "answered", at);
    case "closeDone":
      return closing(task, "done", "finished", at);
    case "drop":
      return closing(task, "dropped", "cancelled", at);
    case "queue":
      return { startPolicy: "when-ready", ...heldStill(task), crewFiling: undefined };
    case "unqueue":
      return task.status === "active"
        ? { backlogSince: at }
        : { startPolicy: "on-request", ...heldStill(task) };
    case "interrupt":
      return { stopping: true };
    case "pin":
      return { pinnedAt: intent.on ? at : undefined };
    case "tags":
      return { tags: intent.tags.length > 0 ? [...intent.tags] : undefined };
    case "model": {
      const { name, level } = intent.to;
      return {
        modelSwitch: {
          ...(name === undefined ? {} : { to: name }),
          ...(level === undefined ? {} : { level }),
          running: intent.running,
          // The switch waits only for a running turn (docs/task-record.md, "Switching a started task to another model").
          state: task.activity === "running" ? "waiting" : "switching",
        },
      };
    }
    case "modelSwitch":
      return {
        modelSwitch:
          intent.now && task.modelSwitch ? { ...task.modelSwitch, state: "switching" } : undefined,
      };
    case "effortSwitch":
      return {
        effortSwitch:
          intent.now && task.effortSwitch
            ? { ...task.effortSwitch, state: "switching" }
            : undefined,
      };
  }
}

/** A task with the presses its reading does not hold yet drawn over it, in the order sent; itself with none. */
export function foldTask<T extends ShownTask>(
  task: T,
  presses: readonly { intent: TaskIntent; at: number }[],
): T {
  let shown = task;
  for (const { intent, at } of presses) {
    if (intent.task !== task.id || taskEvidence(intent, shown) !== "lacks") continue;
    const next = Object.entries({ ...shown, ...changed(intent, shown, at) });
    shown = Object.fromEntries(next.filter(([, value]) => value !== undefined)) as T;
  }
  if (shown === task || !task.moves) return shown;
  // Its moves follow from its fields, so a press opens and shuts the ones the home's own rule would.
  const { moves: _home, ...rest } = shown;
  const moves = taskMovesOf(rest);
  return (moves ? { ...rest, moves } : rest) as T;
}

/**
 * A line to a crewmate, held once its transcript has more of the person's lines than `before`.
 * `since` stands in for the lines a transcript not read yet at the press already had: the newest
 * time the home had put on the task by then, so only lines it stamped later are counted.
 */
export type SteerWords = {
  text: string;
  files?: { name: string; bytes: number; pasted?: true }[];
  words?: string;
};
export type SteerIntent = {
  kind: "steer";
  task: string;
  line: SteerWords;
  before: number;
  since?: number | undefined;
};

/** The id prefix of a line the home has not shown yet, as the phone writes it. */
export const SENDING_PREFIX = "sending-";

export function steersIn(
  transcript: Pick<CrewTranscript, "lines">,
  since = Number.NEGATIVE_INFINITY,
): number {
  return transcript.lines.filter(
    (line) => line.kind === "sent" && line.from === "captain" && line.at > since,
  ).length;
}

export function steerEvidence(
  intent: SteerIntent,
  transcript: Pick<CrewTranscript, "taskId" | "lines">,
): IntentEvidence {
  return when(
    transcript.taskId === intent.task && steersIn(transcript, intent.since) > intent.before,
  );
}

/** A crewmate's transcript with the lines on their way to it at its end; itself with none. */
export function foldTranscript(
  transcript: CrewTranscript,
  presses: readonly { id: number; intent: SteerIntent; at: number }[],
): CrewTranscript {
  const sending = presses.filter(({ intent }) => intent.task === transcript.taskId);
  if (sending.length === 0) return transcript;
  return {
    ...transcript,
    // The tab follows its end as the revision moves.
    revision: [transcript.revision, ...sending.map(({ id }) => id)].join("+"),
    lines: [
      ...transcript.lines,
      ...sending.map(({ id, intent, at }) => ({
        kind: "sent" as const,
        id: `${SENDING_PREFIX}${id}`,
        at,
        from: "captain" as const,
        queued: false,
        ...intent.line,
      })),
    ],
  };
}

/** The lines on their way to a crewmate whose transcript has not been read yet; null with none. */
export function unreadTranscript(
  taskId: string,
  presses: Parameters<typeof foldTranscript>[1],
): CrewTranscript | null {
  const unread = emptyTranscript(taskId);
  const drawn = foldTranscript(unread, presses);
  return drawn === unread ? null : drawn;
}
