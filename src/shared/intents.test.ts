import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { type Card, onStage } from "./cards";
import type { ConversationRound } from "./conversation";
import type { CrewTranscript } from "./crewTranscript";
import type { FirstmateTurnView } from "./firstmateTurn";
import { type CardIntent, cardEvidence, foldCards, type IntentEvidence } from "./intents";
import type { LastTurn } from "./lastTurn";
import { nowGroupOf } from "./nowPanel";
import { recordAttentionOf } from "./recordAttention";
import {
  foldTask,
  foldTranscript,
  SENDING_PREFIX,
  type ShownTask,
  type SteerIntent,
  steerEvidence,
  type TaskIntent,
  taskEvidence,
} from "./taskIntents";
import {
  foldPage,
  foldRunning,
  foldTurn,
  type InterruptIntent,
  interruptEvidence,
  type ShownRound,
  type TurnIntent,
  turnEvidence,
} from "./turnIntents";

/**
 * INF-2553 (the captain's direction B, "it is the only one with a single place
 * to reason about rollback, conflicts and reconnects"): the shared intent
 * table replays the same fixture as the phone's fold, so every view that takes
 * the table predicts and settles a tap the way the phone does.
 */
type Snapshot = { of: string; with?: Record<string, unknown> }[];
const fixture = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneIntents.json",
    ),
    "utf8",
  ),
) as {
  home: Card[];
  folds: {
    name: string;
    intents: CardIntent[];
    stage: string[];
    aside: string[];
    seen?: string[];
  }[];
  evidence: { name: string; intent: CardIntent; snapshot: Snapshot; says: IntentEvidence }[];
  turns: {
    home: LastTurn;
    folds: {
      name: string;
      with?: Partial<LastTurn>;
      intents: TurnIntent[];
      shows: [string, string][];
    }[];
    evidence: {
      name: string;
      intent: TurnIntent;
      turn: LastTurn;
      pages?: ConversationRound[];
      says: IntentEvidence;
    }[];
  };
  running: {
    cases: {
      name: string;
      intent: InterruptIntent;
      running: FirstmateTurnView | null;
      shows: FirstmateTurnView | null;
      says: IntentEvidence;
    }[];
  };
  tasks: {
    at: number;
    home: ShownTask[];
    folds: {
      name: string;
      intents: TaskIntent[];
      task: string;
      shows: Record<string, unknown>;
    }[];
    evidence: {
      name: string;
      intent: TaskIntent;
      with: Partial<ShownTask>;
      says: IntentEvidence;
    }[];
  };
  crew: {
    at: number;
    home: CrewTranscript;
    folds: { name: string; intents: SteerIntent[]; shows: [string, boolean][] }[];
    evidence: {
      name: string;
      intent: SteerIntent;
      lines: CrewTranscript["lines"];
      says: IntentEvidence;
    }[];
  };
};

function snapshot(entries: Snapshot): Card[] {
  return entries.map(({ of, with: fields }) => {
    const card = fixture.home.find((entry) => entry.id === of);
    if (!card) throw new Error(`The fixture's home holds no card ${of}`);
    return { ...card, ...fields } as Card;
  });
}

describe("the intent table's fold", () => {
  for (const fold of fixture.folds)
    it(fold.name, () => {
      const shown = foldCards(fixture.home, fold.intents);
      expect(
        shown.filter((card) => onStage(card) && !card.minimized).map((card) => card.id),
      ).toEqual(fold.stage);
      expect(shown.filter((card) => card.minimized).map((card) => card.id)).toEqual(fold.aside);
      if (fold.seen)
        expect(
          shown.filter((card) => card.currentUpdateSeen === true).map((card) => card.id),
        ).toEqual(fold.seen);
    });

  it("never edits the snapshot it folds over", () => {
    const before = structuredClone(fixture.home);
    for (const fold of fixture.folds) foldCards(fixture.home, fold.intents);
    expect(fixture.home).toEqual(before);
  });
});

describe("the intent table's evidence", () => {
  for (const entry of fixture.evidence)
    it(entry.name, () => {
      expect(cardEvidence(entry.intent, snapshot(entry.snapshot))).toBe(entry.says);
    });
});

describe("the messages' half", () => {
  const { home, folds, evidence } = fixture.turns;
  const state = (round: ShownRound) =>
    round.sending ? "sending" : round.takenBack ? "reverted" : "said";
  for (const fold of folds)
    it(fold.name, () => {
      const shown = foldTurn({ ...home, ...fold.with }, fold.intents);
      const rounds = shown ? [shown, ...(shown.previous ? [shown.previous] : [])] : [];
      expect(rounds.map((round) => [round.you, state(round)])).toEqual(fold.shows);
    });
  for (const entry of evidence)
    it(entry.name, () => {
      expect(turnEvidence(entry.intent, entry.turn, entry.pages)).toBe(entry.says);
    });
  // docs/composer.md, "Interrupting your first mate": Try again stands in the conversation too.
  it("a Try again puts the message on its way in the conversation's own page, and only that one", () => {
    const aside = (askId: string, row: number): ConversationRound => ({
      kind: "message",
      id: `a:${String(row).padStart(19, "0")}`,
      askId,
      at: 1_791_200_000_000,
      you: "Trim the lamps",
      reply: { text: "Interrupted", interrupted: true },
    });
    const page = [aside("ask-lamps", 42), aside("ask-rope", 41)];
    expect(foldPage(page, ["ask-lamps"])).toEqual([
      { ...page[0], reply: null, sending: true },
      page[1],
    ]);
    expect(foldPage(page, [])).toBe(page);
  });
});

describe("the first mate's turn", () => {
  for (const { name, intent, running, shows, says } of fixture.running.cases)
    it(name, () => {
      expect(foldRunning(running, [intent])).toEqual(shows);
      expect(interruptEvidence(intent, running)).toBe(says);
    });
});

describe("the tasks' half", () => {
  const { at, home, folds, evidence } = fixture.tasks;
  const homeTask = (id: string) => {
    const task = home.find((each) => each.id === id);
    if (!task) throw new Error(`The fixture's home holds no task ${id}`);
    return task;
  };
  for (const fold of folds)
    it(fold.name, () => {
      const task = homeTask(fold.task);
      const before = structuredClone(task);
      const shown = foldTask(
        task,
        fold.intents.map((intent) => ({ intent, at })),
      ) as unknown as Record<string, unknown>;
      for (const [field, value] of Object.entries(fold.shows))
        expect(shown[field] ?? null, field).toEqual(value);
      expect(task).toEqual(before);
    });
  // docs/task-board.md: a done task lists under Done, never still under Waiting on you.
  it("Done on an answer that closes its task moves its row out of Waiting on you", () => {
    const task = { ...homeTask("t-lamps"), kind: "work" } as ShownTask;
    expect(nowGroupOf(task)).toBe("waiting");
    const intent = { task: task.id, kind: "finish", ending: "answer-done" } as const;
    expect(nowGroupOf(foldTask(task, [{ intent, at }]))).toBe("landed");
  });
  // Its box stands in place of the line saying how the task closed (docs/task-record.md).
  for (const id of ["t-chart", "t-horn"])
    it(`a drop leaves no box over how ${id} closed`, () => {
      const reading = homeTask(id) as ShownTask & Parameters<typeof recordAttentionOf>[0];
      const dropped = foldTask(reading, [{ intent: { task: id, kind: "drop" }, at }]);
      expect(recordAttentionOf(dropped, at)).toBeNull();
    });
  for (const entry of evidence)
    it(entry.name, () => {
      expect(taskEvidence(entry.intent, { ...homeTask(entry.intent.task), ...entry.with })).toBe(
        entry.says,
      );
    });
});

describe("the crewmates' half", () => {
  const { at, home, folds, evidence } = fixture.crew;
  for (const fold of folds)
    it(fold.name, () => {
      const shown = foldTranscript(
        home,
        fold.intents.map((intent, n) => ({ id: n + 1, intent, at })),
      );
      expect(
        shown.lines.map((line) => [
          line.kind === "sent" ? line.text : line.kind,
          line.id.startsWith(SENDING_PREFIX),
        ]),
      ).toEqual(fold.shows);
    });
  for (const entry of evidence)
    it(entry.name, () => {
      expect(steerEvidence(entry.intent, { taskId: home.taskId, lines: entry.lines })).toBe(
        entry.says,
      );
    });
});
