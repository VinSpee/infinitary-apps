import { noteDoneOf } from "@shared/cardLeave";
import type { ConversationPageRequest, ConversationRound } from "@shared/conversation";
import type { CrewTranscript } from "@shared/crewTranscript";
import type { FirstmateTurnView } from "@shared/firstmateTurn";
import * as m from "@shared/i18n/messages.generated";
import type { LastTurn } from "@shared/lastTurn";
import { recordOffersCloseDone } from "@shared/recordCloseDone";
import { foldTask, foldTranscript, type ShownTask, unreadTranscript } from "@shared/taskIntents";
import type { TaskBoard, TaskView } from "@shared/tasks";
import { foldPage } from "@shared/turnIntents";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldCrew, heldTasks, holdReading, noteSwitchOptions, releaseReading } from "./homeTasks";
import {
  drawnSteers,
  drawnTaskPresses,
  drawnTries,
  homeTurnOf,
  sendChange,
  sendPress,
} from "./predictedCards";
import { PRESS_WAIT_MS } from "./pressLedger";
import { copy, exploreOrders, REFUSAL, SlowHome, type Step, said, shell } from "./pressOrdersKit";
import { useShellStore } from "./store";
import { card, resetShell, settle, throughDoor } from "./storeTestKit";

// The rules pressLedger.bounded.test.ts holds for cards, for messages and tasks
// (primitives/predicted-changes.md, "Rules"), over every order of presses, lists and answers:
//
// 1. A press is drawn at the press, before anything is heard of it, in every place its task shows.
// 2. With none pending the window draws exactly the home's last lists: the same objects.
// 3. A refused press never stays drawn; one that was not refused stays drawn until every place
//    that shows it has heard it from the home.
// 4. A press is sent at most once.
// 5. Every press ends, and the window then draws what the home holds.
// 6. Once all has landed, a press that was not made says why, and one that was made says nothing;
//    a control of its own is told once. A lost press not made ends as if made, with no words, in
//    these cases alone: its task closed, a later press took over its place, the turn an interrupt
//    named ended, or its message was tried again elsewhere.
// 7. A lost press the home never made ends with a reading taken once the link is back, never by
//    waiting out the timer.
//
// Bounded check: every order of the steps below, on the window's real store, message box, change
// door and ledger, for every script of one or two moves on one task, one crewmate, the messages
// or the first mate's turn, with the board open, for the few that cross them, and for each task
// move alone with the task's record open beside the board; for a line to a crewmate alone, with
// another, or with a close or a change at the home beside it, also from the tab's opening on, its
// transcript still being read; for a Try again alone on a message older than the last turn, with
// the conversation open on the page that holds it; at most one drop of the link, and none from an
// interrupt with Try again after it, whose readings land in too many orders. The first mate's
// computer and the link are the stand-in in ./pressOrdersKit.ts; the link asks after a drop about
// a message and a line to a crewmate.
// Not reached: a stop or a switch beside a line whose transcript is still being read; a
// crewmate's own computer whose clock runs behind the first mate's; three presses under way, two
// drops, the real socket, and a message another window sends meanwhile, which reads as the one
// sent here arriving, as on the phones. Rule 3 is not read while two presses share a place,
// except as a count of lines and messages, or a close ends what the other pressed on, nor for an
// interrupt beside the turn's own end or a Try again beside one made elsewhere. Rule 6 is
// read for the last press alone where the line below the message box says it, which the next
// press takes down, and its words are not read for a press that shares its place with another,
// whose task the other closed, or that stands in one of those last two pairs, except that each
// refused or lost line says so: those are the presses that may end as if made.

const TASK_MOVES = [
  "start t",
  "queue t",
  "unqueue t",
  "pin t",
  "unpin t",
  "tag t",
  "drop t",
  "home revises t",
] as const;
const CREW_MOVES = ["stop r", "steer r", "switch r", "home revises r"] as const;
const IDLE_MOVES = ["close i", "switch i", "steer i"] as const;
/** Done on the answer of `a`, which it closes, and of `b`, which another of its cards holds open. */
const ANSWER_MOVES = ["done a", "done b"] as const;
const MESSAGE_MOVES = ["send", "take back"] as const;
/** The first mate's turn-1 runs beside a message an earlier interrupt set aside, and may end by itself. */
const TURN_MOVES = ["interrupt", "try again", "the turn ends"] as const;
/** Try again on a message only a page of the conversation holds, with that conversation open. */
const OLDER = "try an older one";
type Move =
  | (typeof TASK_MOVES)[number]
  | (typeof CREW_MOVES)[number]
  | (typeof IDLE_MOVES)[number]
  | (typeof ANSWER_MOVES)[number]
  | "close b"
  | (typeof MESSAGE_MOVES)[number]
  | (typeof TURN_MOVES)[number]
  | typeof OLDER
  /** Another window puts the message set aside back, and the first mate starts on it. */
  | "tried again elsewhere";

/** Presses on one place settle in the order made. */
const PLACE: Record<Move, string> = {
  "start t": "t's place",
  "queue t": "t's place",
  "unqueue t": "t's place",
  "drop t": "t's place",
  "pin t": "t's pin",
  "unpin t": "t's pin",
  "tag t": "t's tags",
  "home revises t": "nowhere",
  "stop r": "r's turn",
  "steer r": "r's transcript",
  "switch r": "r's model",
  "home revises r": "nowhere",
  "close i": "i's place",
  "switch i": "i's model",
  "steer i": "i's transcript",
  "done a": "a's place",
  "done b": "b's place",
  "close b": "b's place",
  send: "the messages",
  "take back": "a message",
  interrupt: "the turn",
  "try again": "the message set aside",
  [OLDER]: "an older message",
  "the turn ends": "nowhere",
  "tried again elsewhere": "nowhere",
};
/** The moves whose request the link asks about after a drop (docs/connection.md, "A message whose answer was lost"). */
const ASKED_ABOUT: readonly Move[] = ["steer r", "steer i", "send"];
/** A message's refusal, and one about the first mate's turn, comes by an error. */
const BY_ERROR: readonly Move[] = ["send", "take back", "interrupt", "try again", OLDER];
const UNCONFIRMED = m.phoneJoinUnconfirmed();
const STEER = "Use the second workspace";
const MESSAGE = "Call the survey boat back";
const TAG = { id: "tag-tides", name: "tides" };
const AT = 1_791_210_000_000;

function task(id: string, more: Partial<TaskView>): TaskView {
  return {
    id,
    projectId: "p-harbor",
    key: `HAR-${id}`,
    title: "Chart the northern entrance",
    kind: "work",
    status: "open",
    activity: null,
    startPolicy: "on-request",
    priority: 2,
    parentId: null,
    blockedBy: [],
    flags: { blocked: false, held: false, needsYou: false },
    waitingCardId: null,
    children: { total: 0, closed: 0 },
    closedReason: null,
    closedAt: null,
    startedAt: null,
    createdAt: AT - 9_000_000,
    updatedAt: AT - 5_000_000,
    ...more,
  } as TaskView;
}

/** A line the crewmate had from the person before this window opened. */
const SAID_BEFORE: CrewTranscript["lines"][number] = {
  kind: "sent",
  id: "0",
  at: AT - 6_000_000,
  from: "captain",
  queued: false,
  text: "Start with the north basin",
};

type TaskId = "t" | "r" | "i" | "a" | "b";
/** What the window has open beside the board, and whether the crewmates' transcripts are still being read. */
type Opened = { record?: TaskId; unread?: true; neverDrops?: true; conversation?: true };
type List =
  | { of: "board"; tasks: TaskView[] }
  | { of: "record"; task: TaskView }
  | { of: "crew"; transcript: CrewTranscript }
  | { of: "turn"; words: string; ask: string; at: number }
  | { of: "running"; turn: FirstmateTurnView | null };

/** The answer of a task, whose own button says whether its Done closes the task. */
const noteOf = (id: "a" | "b") =>
  card({
    id: `note-${id}`,
    status: "ready",
    title: "Which lamps the breakwater takes",
    taskId: id,
    noteDone: noteDoneOf(`HAR-${id}`, id === "a"),
  });

/** A round as the record pages it: its id is its place, and its message is named beside it. */
const round = (askId: string, reply: { text: string; interrupted?: true } | null) =>
  ({
    id: `a:${askId.slice(4).padStart(19, "0")}`,
    askId,
    at: AT,
    kind: "message",
    you: "Which lamps are out?",
    reply,
  }) satisfies ConversationRound;

const boardOf = (tasks: TaskView[]) =>
  ({
    seq: 1,
    at: AT,
    projects: [{ id: "p-harbor", name: "Harbor", tags: [TAG] }],
    tasks,
    links: [],
  }) as unknown as TaskBoard;

class Home extends SlowHome<Move, List> {
  /** This window's open reads: the board, the record of the task it is about and two transcripts. */
  readonly reads = { board: {}, record: {}, r: {}, i: {} };
  readonly tasks: Record<TaskId, TaskView>;
  readonly crew: Record<string, CrewTranscript> = {
    r: { taskId: "r", earlier: 0, lines: [SAID_BEFORE], revision: "1" },
    i: { taskId: "i", earlier: 0, lines: [SAID_BEFORE], revision: "1" },
  };
  turn: LastTurn = {
    you: "Has the survey boat left?",
    askId: "ask-1",
    sentAt: Date.now(),
    reply: null,
    previous: null,
  };
  running: FirstmateTurnView | null = { id: "turn-1", offered: true };
  older = round("ask-0", { text: "Interrupted", interrupted: true });
  private asked = 1;
  private clock = AT;

  constructor(
    script: readonly Move[],
    readonly opened: Opened,
  ) {
    super({
      place: (move) => PLACE[move],
      askedAbout: (move) => ASKED_ABOUT.includes(move),
      land: (list) => this.hears(list),
      replaceable: (list) => list.of === "board",
      // A task's refusal comes in its answer, a message's by an error.
      refusal: (move) => (BY_ERROR.includes(move) ? undefined : { ok: false, text: REFUSAL }),
    });
    const model = { model: "tide-large" };
    const answer = (id: string) => ({ answerNoteId: `note-${id}`, answerSince: AT });
    const started = { status: "active", startPolicy: "when-ready", startedAt: AT, ...model };
    this.tasks = {
      t: task("t", {
        ...(script[0] === "unqueue t" ? { startPolicy: "when-ready" } : {}),
        ...(script[0] === "unpin t" ? { pinnedAt: AT } : {}),
      }),
      r: task("r", { ...started, activity: "running" } as Partial<TaskView>),
      i: task("i", { ...started, activity: "idle" } as Partial<TaskView>),
      a: task("a", { ...started, activity: "idle", ...answer("a") } as Partial<TaskView>),
      b: task("b", { ...started, activity: "idle", ...answer("b") } as Partial<TaskView>),
    };
    this.hears({ of: "board", tasks: Object.values(copy(this.tasks)) });
    const { record, unread, neverDrops } = opened;
    if (neverDrops) this.dropped = true;
    page = [copy(this.older)];
    if (record) this.hears({ of: "record", task: copy(this.tasks[record]) });
    const reading = unread && (script.some((move) => move.endsWith("i")) ? "i" : "r");
    for (const id of ["r", "i"])
      if (id === reading) this.readCrew(id);
      else this.hears({ of: "crew", transcript: copy(this.crew[id] as CrewTranscript) });
    if (script.some((move) => move.includes("again")))
      this.turn.reply = { text: "Interrupted", interrupted: true };
    shell().applyTurn(copy(this.turn));
    shell().applyFirstmateTurn(copy(this.running));
    shell().applyCards([noteOf("a"), noteOf("b")]);
    // The window's first read of the cards has landed: an accepted press waits out one that has not.
    useShellStore.setState({ cardsSnapshotLoaded: true });
  }

  /** The tab's own read of its transcript; one a drop lost is asked for again. */
  private readCrew(id: string): void {
    void this.request(() => this.crew[id]).then(
      (transcript) => this.hears({ of: "crew", transcript }),
      () => {
        this.lostRead = () => this.readCrew(id);
      },
    );
  }
  /** An open conversation reads its page again at each sign of a new round (./ConversationCard.tsx). */
  readPage(): void {
    void this.request(() => [this.older]).then(
      (rounds) => {
        page = rounds;
        shell().heardPage(rounds);
      },
      () => {
        this.lostRead = () => this.readPage();
      },
    );
  }
  private lostRead: (() => void) | undefined;

  override async step(step: Step): Promise<void> {
    await super.step(step);
    if (step.do !== "link back") return;
    this.lostRead?.();
    this.lostRead = undefined;
  }

  private hears(list: List): void {
    if (list.of === "running") {
      shell().applyFirstmateTurn(list.turn);
      return;
    }
    if (list.of === "turn") {
      shell().applyEvent({
        type: "user_turn",
        text: list.words,
        askId: list.ask,
        sentAt: list.at,
      } as Parameters<ReturnType<typeof shell>["applyEvent"]>[0]);
      return;
    }
    if (list.of === "board") holdReading(this.reads.board, "tasks.board", boardOf(list.tasks));
    else if (list.of === "record") holdReading(this.reads.record, "tasks.detail", list.task);
    else {
      const { transcript } = list;
      const held = heldCrew([transcript.taskId])[transcript.taskId];
      // The window reads again at each push, so a list on its way never takes a newer reading's place.
      if (held && Number(held.revision) >= Number(transcript.revision)) return;
      holdReading(this.reads[transcript.taskId as "r" | "i"], "tasks.crewmate", transcript);
    }
    shell().heardTasks();
  }

  change(id: TaskId, more: Partial<TaskView>): void {
    const next = Object.entries({ ...this.tasks[id], ...more, updatedAt: ++this.clock });
    this.tasks[id] = Object.fromEntries(
      next.filter(([, value]) => value !== undefined),
    ) as TaskView;
    this.tell({ of: "board", tasks: Object.values(this.tasks) });
    if (this.opened.record === id) this.tell({ of: "record", task: this.tasks[id] });
  }

  steer(id: string, text: string): void {
    const held = this.crew[id] as CrewTranscript;
    const revision = String(Number(held.revision) + 1);
    const line = {
      kind: "sent",
      id: revision,
      at: ++this.clock,
      from: "captain",
      queued: false,
      text,
    };
    this.crew[id] = {
      ...held,
      revision,
      lines: [...held.lines, line as CrewTranscript["lines"][number]],
    };
    this.tell({ of: "crew", transcript: this.crew[id] as CrewTranscript });
  }

  converse(words: string): void {
    const { previous: _older, ...round } = this.turn;
    const ask = `ask-${++this.asked}`;
    const at = Date.now();
    this.turn = { you: words, reply: null, askId: ask, sentAt: at, previous: round };
    this.tell({ of: "turn", words, ask, at });
  }

  /** It is told of in the answer alone. */
  takeBack(ask: string): void {
    const { previous } = this.turn;
    if (this.turn.askId === ask) this.turn = { ...this.turn, takenBack: true };
    else if (previous?.askId === ask)
      this.turn = { ...this.turn, previous: { ...previous, takenBack: true } };
  }

  runs(turn: FirstmateTurnView | null): void {
    this.running = turn;
    this.tell({ of: "running", turn });
  }

  /** It answers once the turn has ended (docs/firstmate-runaway-hardening.md, "The person's stop"). */
  interrupt(id: string): void {
    if (this.running?.id !== id) return;
    this.runs({ id, offered: true, stopping: true });
    this.runs(null);
  }

  /** No list tells of it but the turn the first mate then starts, once it is free. */
  tryAgain(ask = "ask-1"): void {
    if (ask === this.older.askId) {
      this.older = { ...this.older, reply: null };
      return;
    }
    const { previous } = this.turn;
    if (this.turn.reply?.interrupted) this.turn = { ...this.turn, reply: null };
    else if (previous?.reply?.interrupted)
      this.turn = { ...this.turn, previous: { ...previous, reply: null } };
    else return;
    if (!this.running) this.runs({ id: "turn-2", offered: true });
  }

  /** A model picked for work under way waits for its turn's end; idle work moves at once. */
  switchModel(id: TaskId): void {
    this.change(
      id,
      this.tasks[id].activity === "running"
        ? { modelSwitch: { to: "Tide Small", running: "Tide Large", state: "waiting" } }
        : { model: "tide-small" },
    );
  }

  stop(id: TaskId): void {
    const waiting = this.tasks[id].modelSwitch;
    this.change(id, {
      activity: "idle",
      ...(waiting ? { modelSwitch: undefined, model: "tide-small" } : {}),
    });
  }
}

const RUNS = {
  "start t": "start-task",
  "queue t": "queue-task",
  "unqueue t": "unqueue-task",
  "drop t": "drop-task",
} as const;

/** What each press's own sender was told, as its control would say it. */
let told: Partial<Record<Move, string>> = {};
/** The page of the conversation this window has open, and what ends reading it. */
let page: readonly ConversationRound[] = [];
let stopReading = () => {};
/** The presses whose sender has heard nothing yet. */
let unanswered: Move[] = [];

function press(move: Move): void {
  const { task: ask } = window.infinitary;
  const hear = (sent: Promise<{ ok: boolean; text: string } | undefined>) => {
    unanswered.push(move);
    void sent
      .then(
        (answer) => {
          if (answer?.ok === false) told[move] = answer.text;
        },
        (error: Error) => {
          told[move] = error.message;
        },
      )
      .finally(() => {
        unanswered = unanswered.filter((other) => other !== move);
      });
  };
  const change = (send: () => Promise<{ ok: boolean; text: string }>) => hear(sendChange(send));
  if (move === "send") {
    shell().setInputText(MESSAGE);
    shell().submit();
  } else if (move === "take back") void shell().takeBackLast();
  else if (move === "interrupt") void shell().interruptFirstmate();
  else if (move === "try again") void shell().tryAgain("ask-1");
  else if (move === OLDER) void shell().tryAgain("ask-0");
  else if (move === "steer r" || move === "steer i") {
    const id = move === "steer r" ? "r" : "i";
    const unconfirmed = () => {
      told[move] = UNCONFIRMED;
    };
    hear(
      sendPress(() => ask.steer(id, STEER), unconfirmed).then((sent) =>
        "lost" in sent ? undefined : (sent.answer as { ok: boolean; text: string }),
      ),
    );
  } else if (move === "pin t" || move === "unpin t")
    change(() => ask.pin("t", move === "pin t") as never);
  else if (move === "tag t") change(() => ask.tags("t", [TAG.id]) as never);
  else if (move === "stop r") change(() => ask.interrupt("r") as never);
  else if (move === "close i" || move === "close b")
    change(() => ask.closeDone(move.slice(-1)) as never);
  else if (move === "done a" || move === "done b")
    change(() => ask.run(move.slice(-1), "answer-done") as never);
  else if (move === "switch r")
    change(() => ask.switchModel("r", { model: "tide-small" }) as never);
  else if (move === "switch i")
    change(() => ask.switchModel("i", { model: "tide-small" }) as never);
  else change(() => ask.run("t", RUNS[move as keyof typeof RUNS]) as never);
}

function connect(script: readonly Move[], opened: Opened): Home {
  told = {};
  unanswered = [];
  const home = new Home(script, opened);
  for (const reader of Object.values(home.reads)) open.add(reader);
  const ok = () => ({ ok: true, text: "" });
  const changing = (id: string, more: Partial<TaskView>) =>
    home.request(ok, () => home.change(id as TaskId, more));
  const run = {
    "start-task": { startAttempt: { phase: "preparing", since: AT } },
    "queue-task": { startPolicy: "when-ready" },
    "unqueue-task": { startPolicy: "on-request" },
    "drop-task": { status: "dropped", closedReason: "cancelled", closedAt: AT },
  } as Record<string, Partial<TaskView>>;
  const read = { answerNoteId: undefined, answerSince: undefined };
  const answered = {
    a: { ...read, status: "done", closedReason: "answered", closedAt: AT },
    b: read,
  } as Record<"a" | "b", Partial<TaskView>>;
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      conversation: {
        // Beside a shown card the message goes with that card's name.
        send: (turn: string | { text: string }) =>
          home.request(
            () => undefined,
            () => home.converse(typeof turn === "string" ? turn : turn.text),
          ),
        takeBack: (ask: string) =>
          home.request(
            () => ({ outcome: "withdrawn" }),
            () => home.takeBack(ask),
          ),
        lastTurn: () => home.request(() => home.turn),
        state: () => home.request(() => ({ busy: home.running !== null, turn: home.running })),
        interrupt: (id: string) =>
          home.request(
            () => ({ outcome: "interrupted" }),
            () => home.interrupt(id),
          ),
        tryAgain: (ask: string) =>
          home.request(
            () => ({ outcome: "trying" }),
            () => home.tryAgain(ask),
          ),
        // The newest page ends short of the older message, which the one before it holds.
        thread: (request: ConversationPageRequest) =>
          home.request(() =>
            request.before
              ? { rounds: [home.older], more: false }
              : { rounds: [round("ask-9", null)], more: true },
          ),
      },
      task: {
        run: (id: string, op: string) =>
          changing(id, op === "answer-done" ? answered[id as "a" | "b"] : (run[op] ?? {})),
        pin: (id: string, on: boolean) => changing(id, { pinnedAt: on ? AT : undefined }),
        tags: (id: string) => changing(id, { tags: [{ ...TAG, by: "captain" }] }),
        closeDone: (id: string) =>
          changing(id, { status: "done", closedReason: "finished", closedAt: AT }),
        interrupt: (id: string) => home.request(ok, () => home.stop(id as TaskId)),
        switchModel: (id: string) => home.request(ok, () => home.switchModel(id as TaskId)),
        steer: (id: string, text: string) => home.request(ok, () => home.steer(id, text)),
      },
      tasks: { detail: (id: TaskId) => home.request(() => home.tasks[id]) },
      plugins: {
        read: (_name: string, { id }: { id: string }) => home.request(() => home.crew[id]),
      },
      app: { firstRun: async () => null },
    }),
  });
  if (opened.conversation)
    stopReading = useShellStore.subscribe((now, was) => {
      if (now.lastTurnReplySeq !== was.lastTurnReplySeq) home.readPage();
    });
  const small = { key: "tide-small", name: "Tide Small" };
  const large = { key: "tide-large", name: "Tide Large" };
  for (const id of ["r", "i"])
    noteSwitchOptions(id, {
      ok: true,
      running: "tide-large",
      levels: [{ level: "small", models: [small, large] }],
    } as unknown as Parameters<typeof noteSwitchOptions>[1]);
  return home;
}

type Shown = {
  tasks: Record<TaskId, readonly ShownTask[]>;
  crew: Record<string, CrewTranscript>;
  turn: LastTurn | null;
  running: FirstmateTurnView | null | undefined;
  page: readonly ConversationRound[];
};

const TASKS = ["t", "r", "i", "a", "b"] as const;
/** The home's own lists, as they last reached the window. */
const landed = (): Shown => ({
  tasks: heldTasks(TASKS) as Shown["tasks"],
  crew: heldCrew(["r", "i"]),
  turn: homeTurnOf(shell()).turn,
  running: (shell().homeRunning ?? { turn: shell().firstmateTurn }).turn,
  page,
});
/** The same with the presses the window draws over them (../plugins/reads/appExecutor.ts). */
const drawing = (): Shown => {
  const { tasks, crew } = landed();
  const draw = (one: ShownTask) => foldTask(one, drawnTaskPresses(shell()));
  return {
    tasks: {
      t: tasks.t.map(draw),
      r: tasks.r.map(draw),
      i: tasks.i.map(draw),
      a: tasks.a.map(draw),
      b: tasks.b.map(draw),
    },
    crew: Object.fromEntries(
      ["r", "i"].flatMap((id) => {
        const steers = drawnSteers(shell());
        const read = crew[id];
        const drawn = read ? foldTranscript(read, steers) : unreadTranscript(id, steers);
        return drawn ? [[id, drawn]] : [];
      }),
    ),
    turn: shell().lastTurn,
    running: shell().firstmateTurn,
    page: foldPage(page, drawnTries(shell())),
  };
};
const row = (id: TaskId) => drawing().tasks[id][0] as ShownTask;

/** Whether the person could make this press now, on what the window draws. */
function canMake(move: Move): boolean {
  const t = row("t");
  const waits = t.status === "open" && !t.startAttempt;
  switch (move) {
    case "start t":
      // A queued task starts by itself, so its record offers no Start.
      return waits && t.startPolicy === "on-request";
    case "drop t":
      return waits;
    case "queue t":
      return waits && t.startPolicy === "on-request";
    case "unqueue t":
      return waits && t.startPolicy === "when-ready";
    case "pin t":
      return t.pinnedAt === undefined;
    case "unpin t":
      return t.pinnedAt !== undefined;
    case "tag t":
      return !t.tags;
    case "stop r":
      return row("r").activity === "running" && !row("r").stopping;
    case "switch r":
      return row("r").model === "tide-large" && !row("r").modelSwitch;
    case "switch i":
      return (
        row("i").status === "active" && row("i").model === "tide-large" && !row("i").modelSwitch
      );
    case "close i":
    case "steer i":
      return row("i").status === "active";
    case "done a":
    case "done b":
      return row(move === "done a" ? "a" : "b").answerNoteId !== undefined;
    case "close b":
      return recordOffersCloseDone(row("b"));
    case "take back":
      return shell().lastTurn?.askId !== undefined && !shell().lastTurn?.takenBack;
    case "interrupt":
      return shell().firstmateTurn?.id === "turn-1" && !shell().firstmateTurn?.stopping;
    case "try again":
      return !triedAgain(drawing());
    default:
      return true;
  }
}

const linesOf = (shown: Shown, id: string) =>
  shown.crew[id]?.lines.filter((line) => "text" in line && line.text === STEER).length ?? 0;
const roundsOf = ({ turn }: Shown) =>
  turn ? [turn, ...(turn.previous ? [turn.previous] : [])] : [];
const messagesOf = (shown: Shown) => roundsOf(shown).filter(({ you }) => you === MESSAGE).length;

/** The message an interrupt set aside is back with the first mate, or on its way there. */
const triedAgain = (shown: Shown) =>
  roundsOf(shown).some(({ askId, reply }) => askId === "ask-1" && !reply?.interrupted);

/** Whether every place in these lists shows what the press did, with `count` lines or messages of that kind. */
function shows(move: Move, shown: Shown, count = 1): boolean {
  if (move === "send") return messagesOf(shown) >= count;
  if (move === "take back") return roundsOf(shown).some(({ takenBack }) => takenBack === true);
  if (move === "try again") return triedAgain(shown);
  if (move === OLDER)
    return shown.page.every((each) => "reply" in each && !each.reply?.interrupted);
  if (move === "interrupt")
    return shown.running?.stopping === true || shown.running?.id !== "turn-1";
  if (move === "steer r") return linesOf(shown, "r") >= count;
  if (move === "steer i") return linesOf(shown, "i") >= count;
  const id = move.at(-1) as TaskId;
  return shown.tasks[id].every((one) => {
    switch (move) {
      case "start t":
        return one.startAttempt !== undefined;
      case "queue t":
        return one.startPolicy === "when-ready";
      case "unqueue t":
        return one.startPolicy === "on-request";
      case "pin t":
        return one.pinnedAt !== undefined;
      case "unpin t":
        return one.pinnedAt === undefined;
      case "tag t":
        return one.tags?.some((tag) => tag.name === "tides") === true;
      case "drop t":
        return one.status === "dropped";
      case "close i":
      case "close b":
      case "done a":
        return one.status === "done";
      case "done b":
        // The home closes it only once its other card is answered, so nothing says it is done.
        return one.answerNoteId === undefined && one.status === "active";
      case "stop r":
        return one.stopping === true || one.activity === "idle";
      default:
        return one.modelSwitch?.to === "Tide Small" || one.model === "tide-small";
    }
  });
}

/** The moves that add a line or a message, so one can follow another. */
const REPEATS: readonly Move[] = ["send", "steer r", "steer i"];

/** What the window says of a press that was not made: its own control, or the line below the message box. */
function wordsOf(move: Move): string | undefined {
  const { composerNotice, pressNotice } = shell();
  if (move === "send" && composerNotice === "not-sent") return REFUSAL;
  return told[move] ?? pressNotice?.words;
}

type Reached = Set<string>;

/** Runs these steps in a fresh window, checking the rules after each, and answers what can come next. */
async function run(
  script: readonly Move[],
  opened: Opened,
  path: readonly Step[],
  reached: Reached,
) {
  const home = connect(script, opened);
  let made = 0;
  const wrong = (what: string) =>
    expect.fail(
      `${what}\n${script.join(" + ")}${opened.record ? `, ${opened.record}'s record open` : ""}${opened.unread ? ", transcript unread" : ""}: ${path.map(said).join(", ")}`,
    );
  /** What this one was pressed on may have gone or moved on without it. */
  const outlived = (move: Move) =>
    (move === "switch i" && script.includes("close i")) ||
    (move === "interrupt" && script.includes("the turn ends")) ||
    (move === "try again" && script.includes("tried again elsewhere"));
  const check = () => {
    const own = landed();
    const now = drawing();
    if (shell().presses.length === 0) {
      const same =
        now.turn === own.turn &&
        now.running === own.running &&
        now.page === own.page &&
        TASKS.every((id) => now.tasks[id].every((one, at) => one === own.tasks[id][at])) &&
        ["r", "i"].every((id) => now.crew[id] === own.crew[id]);
      if (!same) wrong("Drawn over with none pending");
    }
    for (const one of home.pressed) {
      if (one.sent > 1) wrong(`${one.move} was sent ${one.sent} times`);
      const beside = home.beside(one.move);
      if (beside.length > 1 && REPEATS.includes(one.move)) {
        const drawnNow =
          one.move === "send" ? messagesOf(now) : linesOf(now, one.move.at(-1) ?? "");
        const standing = beside.filter(({ heard }) => !heard || heard === "accepted").length;
        const refused = beside.filter(({ heard }) => heard === "refused").length;
        if (drawnNow < standing || drawnNow > beside.length - refused)
          wrong(`${drawnNow} of ${one.move} drawn, ${standing} standing and ${refused} refused`);
      }
      if (beside.length > 1 || outlived(one.move)) continue;
      if (shows(one.move, own)) one.held = true;
      if (one.heard === "refused" && !shows(one.move, own) && shows(one.move, now))
        wrong(`${one.move} stays drawn, refused`);
      if (one.heard === "lost" && home.linked) continue;
      if (one.heard === "refused" || one.held) continue;
      if (!shows(one.move, now)) wrong(`${one.move} was taken back early`);
    }
  };
  /** Rule 6. */
  const checkWords = () => {
    if (unanswered.length > 0) wrong(`Nothing was heard of ${unanswered.join(" and ")}`);
    const failed = home.pressed.filter(
      (one) => one.heard === "refused" || (one.heard === "lost" && !one.made),
    );
    if (failed.length === 0)
      for (const { move } of home.pressed)
        if (wordsOf(move) !== undefined) wrong(`${move} was made, and says ${wordsOf(move)}`);
    for (const one of failed) {
      // Its sender says each line's own refusal, so one of several not made still says why.
      if (one.move.startsWith("steer") && told[one.move] === undefined)
        wrong(`${one.move} was not made, and nothing says so`);
      if (outlived(one.move) || home.beside(one.move).length > 1) continue;
      const own = told[one.move];
      const byLine = BY_ERROR.includes(one.move);
      if (byLine && one !== home.pressed.at(-1) && own === undefined) continue;
      const words = own ?? wordsOf(one.move);
      const right = one.heard === "refused" ? REFUSAL : UNCONFIRMED;
      // The line is one, so what an earlier press hears later takes its place.
      const later = byLine && failed.length > 1 && (words === REFUSAL || words === UNCONFIRMED);
      if (words !== right && !later) wrong(`${one.move} says ${words}, ${one.heard}`);
    }
  };
  for (const step of path) {
    if (step.do === "move") {
      const move = script[made++] as Move;
      if (move === "home revises t" || move === "home revises r")
        home.change(move === "home revises t" ? "t" : "r", { title: "Chart the entrance again" });
      else if (move === "the turn ends") home.runs(null);
      else if (move === "tried again elsewhere") {
        home.runs(null);
        home.tryAgain();
      } else {
        const before =
          move === "send" ? messagesOf(drawing()) : linesOf(drawing(), move.at(-1) ?? "");
        await home.press(move, () => press(move));
        if (!shows(move, drawing(), before + 1)) wrong(`${move} was not drawn at the press`);
      }
    } else await home.step(step);
    check();
  }
  const steps = home.steps();
  const move = script[made];
  if (home.linked && move && canMake(move)) steps.push({ do: "move" });
  if (steps.length > 0) return { steps, home };
  const late = home.leftToTimer();
  if (late) wrong(`${late.move} was lost, and is left to the timer`);
  // Everything has landed: what still waits goes by itself, and the window then holds the home's own.
  for (let round = 0; round < 4 && shell().presses.length > 0; round++) {
    await vi.advanceTimersByTimeAsync(PRESS_WAIT_MS);
    while (home.steps().length > 0) await home.step(home.steps()[0] as Step);
  }
  if (shell().presses.length > 0) wrong(`Never ended: ${JSON.stringify(shell().presses)}`);
  const end = drawing();
  for (const id of TASKS) for (const one of end.tasks[id]) expect(one).toEqual(home.tasks[id]);
  expect(end.crew).toEqual(home.crew);
  expect(end.running).toEqual(home.running);
  expect(end.page).toEqual([home.older]);
  if (JSON.stringify(end.turn) !== JSON.stringify(home.turn))
    expect(end.turn, `${script.join(" + ")}: ${path.map(said).join(", ")}`).toEqual(home.turn);
  checkWords();
  for (const one of home.pressed) {
    reached.add(`${one.move}: ${one.heard}`);
    if (one.heard === "lost" && one.made) reached.add(`${one.move}: lost, though made`);
  }
  return { steps: [], home };
}

/** The reads this window has open, closed after each run, one that failed included. */
const open = new Set<object>();
function closeReads(): void {
  stopReading();
  stopReading = () => {};
  for (const reader of open) releaseReading(reader);
  open.clear();
}

/** Ends what a cut-short run left under way, so the next one starts clean. */
async function finish(home: Home): Promise<void> {
  await home.end();
  closeReads();
  shell().forgetCards();
  await settle();
  vi.clearAllTimers();
  resetShell();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetShell();
});
afterEach(() => {
  closeReads();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetShell();
});

async function everyOrder(
  script: readonly Move[],
  opened: Opened,
  reached: Reached,
): Promise<void> {
  await exploreOrders(async (path) => {
    const { steps, home } = await run(script, opened, path, reached);
    await finish(home);
    return steps;
  });
}

const GROUPS: readonly (readonly Move[])[] = [
  TASK_MOVES,
  CREW_MOVES,
  IDLE_MOVES,
  ANSWER_MOVES,
  MESSAGE_MOVES,
  TURN_MOVES,
];
describe("the press ledger over messages and tasks, in every order of its presses, lists and answers", () => {
  it.each(GROUPS.flat())(
    "keeps its rules from %s and any press after it",
    async (first) => {
      const reached: Reached = new Set();
      const beside = GROUPS.find((group) => group.includes(first)) ?? [];
      for (const second of beside)
        if (second !== first || REPEATS.includes(second))
          await everyOrder(
            [first, second],
            first === "interrupt" && second === "try again" ? { neverDrops: true } : {},
            reached,
          );
      if (first.startsWith("home revises") || first === "the turn ends") return;
      if (TASK_MOVES.includes(first as never) || CREW_MOVES.includes(first as never))
        await everyOrder([first], { record: first.at(-1) as TaskId }, reached);
      if (first === "close i" || first === "switch i")
        await everyOrder([first], { record: "i" }, reached);
      if (ANSWER_MOVES.includes(first as never))
        await everyOrder([first], { record: first.at(-1) as TaskId }, reached);
      for (const heard of ["accepted", "refused", "lost"])
        expect(reached).toContain(`${first}: ${heard}`);
    },
    120_000,
  );

  const UNREAD: readonly (readonly Move[])[] = [
    ["steer r"],
    ["steer r", "steer r"],
    ["steer r", "home revises r"],
    ["home revises r", "steer r"],
    ["close i", "steer i"],
  ];
  it.each(UNREAD.map((script) => [script.join(", then "), script] as const))(
    "keeps its rules from %s, while the transcript is still being read",
    async (_name, script) => {
      const reached: Reached = new Set();
      await everyOrder(script, { unread: true }, reached);
      const line = script.find((move) => move.startsWith("steer"));
      for (const heard of ["accepted", "refused", "lost"])
        expect(reached).toContain(`${line}: ${heard}`);
    },
    120_000,
  );

  it("keeps its rules from a Try again on a message older than the last turn, made or not", async () => {
    const reached: Reached = new Set();
    await everyOrder([OLDER], { conversation: true }, reached);
    for (const heard of ["accepted", "refused", "lost", "lost, though made"])
      expect(reached).toContain(`${OLDER}: ${heard}`);
  }, 120_000);

  it.each([
    ["send", "steer r"],
    ["stop r", "pin t"],
    // Its answer read, a task held open by another card offers Close as done.
    ["done b", "close b"],
    ["send", "try again"],
    ["try again", "send"],
    ["tried again elsewhere", "try again"],
    ["try again", "tried again elsewhere"],
  ] as const)(
    "keeps its rules from %s and %s together",
    async (first, second) => {
      await everyOrder([first, second], {}, new Set());
    },
    120_000,
  );
});
