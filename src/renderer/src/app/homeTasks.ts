import type { Card } from "@shared/cards";
import type { TaskPress } from "@shared/changePresses";
import type { CrewTranscript } from "@shared/crewTranscript";
import type { SwitchOptions } from "@shared/modelSwitch";
import type { ReadName } from "@shared/reads";
import type { TaskTagView } from "@shared/tags";
import type { TaskIntent } from "@shared/taskIntents";
import type { ProjectView, TaskBoard, TaskDetail, TaskView } from "@shared/tasks";

/**
 * What the home last said of its tasks, as this window's running reads hold
 * it (../plugins/reads/appExecutor.ts): each board, record and transcript
 * stands here untouched while something reads it, for the press ledger to
 * judge a press by, with no read of its own (primitives/predicted-changes.md).
 */

/** One running read, whose value goes with it. */
type Reader = object;

const boards = new Map<Reader, TaskBoard>();
const records = new Map<Reader, TaskDetail>();
const transcripts = new Map<Reader, CrewTranscript>();
const projectLists = new Map<Reader, readonly ProjectView[]>();
/** What the model menu last listed for each task it was opened on: a pick's request names a model by its key alone. */
const switchLists = new Map<string, SwitchOptions>();

const heldBy: Partial<Record<ReadName, Map<Reader, unknown>>> = {
  "tasks.board": boards,
  "tasks.detail": records,
  "tasks.crewmate": transcripts,
  "projects.list": projectLists,
};

/** Keeps the value a read delivered, true for one not kept yet; a repaint hands over the same one again. */
export function holdReading(reader: Reader, name: ReadName, value: unknown): boolean {
  const held = heldBy[name];
  if (!held || held.get(reader) === value) return false;
  held.set(reader, value);
  return true;
}

/** The read ended, so what it held is no longer kept current. */
export function releaseReading(reader: Reader): void {
  for (const held of [boards, records, transcripts, projectLists]) held.delete(reader);
}

export function noteSwitchOptions(taskId: string, options: SwitchOptions): void {
  switchLists.set(taskId, options);
}

/** Every held reading of each task named: its row on a board, and its open record. */
export function heldTasks(ids: Iterable<string>): Record<string, readonly TaskView[]> {
  return Object.fromEntries(
    [...new Set(ids)].map((id) => [
      id,
      [
        ...[...boards.values()].flatMap(
          (board) => board.tasks.find((task) => task.id === id) ?? [],
        ),
        ...[...records.values()].filter((record) => record.id === id),
      ],
    ]),
  );
}

/** The held transcript of each crewmate named. */
export function heldCrew(ids: Iterable<string>): Record<string, CrewTranscript> {
  const held = [...transcripts.values()];
  return Object.fromEntries(
    [...new Set(ids)].flatMap((id) => {
      const transcript = held.findLast((each) => each.taskId === id);
      return transcript ? [[id, transcript]] : [];
    }),
  );
}

function namedTags(ids: readonly string[], task: TaskView): TaskTagView[] {
  const projects = [
    ...boards.values(),
    ...[...projectLists.values()].map((list) => ({ projects: list })),
  ]
    .flatMap((each) => each.projects)
    .filter((project) => project.id === task.projectId);
  return ids
    .flatMap((id): TaskTagView[] => {
      const carried = task.tags?.find((tag) => tag.id === id);
      const known = projects.flatMap((project) => project.tags ?? []).find((tag) => tag.id === id);
      if (carried) return [carried];
      return known ? [{ id, name: known.name, by: "captain" }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function namedModel(press: Extract<TaskPress, { kind: "model" }>, task: TaskView): TaskIntent {
  const { model, level } = press.to;
  const listed = switchLists.get(press.task);
  const options = listed?.ok ? listed : undefined;
  const levels = options?.levels ?? [];
  const pick =
    model === undefined
      ? levels.find((each) => each.level === level)?.auto
      : levels.flatMap((each) => each.models).find((each) => each.key === model);
  const running = levels
    .flatMap((each) => each.models)
    .find((each) => each.key === options?.running);
  return {
    ...press,
    to: {
      ...press.to,
      ...(pick ? { model: pick.key, name: pick.name } : {}),
    },
    running: task.modelSwitch?.running ?? running?.name ?? task.model ?? "",
  };
}

/** A task press with what its request leaves out, as this window last read it. */
export function namedTaskPress(
  press: TaskPress,
  task: TaskView,
  cards: readonly Card[],
): TaskIntent {
  if (press.kind === "finish" && press.ending === "answer-done") {
    const note = task.answerNoteId;
    // The home alone knows whether another card holds the task open, and says so on the note's own button.
    const closes = cards.find((card) => card.id === note)?.noteDone?.closesTask === true;
    return closes || note === undefined ? press : { ...press, note };
  }
  if (press.kind === "tags") return { ...press, tags: namedTags(press.ids, task) };
  return press.kind === "model" ? namedModel(press, task) : press;
}
