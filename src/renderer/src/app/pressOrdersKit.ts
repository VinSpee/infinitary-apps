import { LOST_ANSWER } from "@shared/lostAnswer";
import { expect, vi } from "vitest";
import { UNDO_MS } from "./pressWait";
import { useShellStore } from "./store";
import { settle } from "./storeTestKit";

/**
 * The first mate's computer and the link to it, as the press ledger's bounded
 * checks drive them (pressLedger.bounded.test.ts and pressLedger.tasks.bounded.test.ts):
 * a stand-in that keeps what the real ones promise (docs/connection.md). It takes
 * requests in the order they were sent and may refuse any change; its lists
 * arrive in the order it sent them, a drop's included, since the link replays
 * them, and two that wait together may arrive as the newer one alone; an answer
 * arrives before or after any list. A drop loses the answers under way, except
 * those the link asks about once it is back, which the window then hears, or
 * hears that the press never arrived. Tests only; no app code imports it.
 */

// i18n-exempt: a stand-in's refusal, never drawn for a person
export const REFUSAL = "This changed while you pressed.";

export type Step =
  | { do: "move" | "take" | "refuse" | "list lands" | "newest list lands" | "drop" | "link back" }
  | { do: "time is up" | "undo" | "window closes" }
  | { do: "answer lands"; ask: number };

export type Pressed<Move> = {
  move: Move;
  /** The ledger's number for it. */
  id?: number | undefined;
  sent: number;
  /** What came of it, as the window has heard. */
  heard?: "accepted" | "refused" | "lost";
  /** A list that reached the window has shown it. */
  held?: true;
  /** The home did it. */
  made?: true;
  /** How its wait for Undo ended, by the step that ended it. */
  wait?: "going" | "let go" | "undone" | "changed" | "link lost";
  /** Refused, lost or dropped before a later press that takes its words down. */
  past?: true;
};

/** It waited for Undo, and was never sent. */
export const tookBack = ({ wait }: Pick<Pressed<string>, "wait">): boolean =>
  wait === "undone" || wait === "changed" || wait === "link lost";

type Ask<Move> = {
  id: number;
  /** The change it makes there, or nothing for a read. */
  change?: { of: Pressed<Move>; make: () => void };
  answer: () => unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/** The home's answer to a request, or that the request never reached it. */
type Answer<Move> =
  | { ask: Ask<Move>; no: boolean; value: unknown }
  | { ask: Ask<Move>; never: true };

export const shell = () => useShellStore.getState();
export const copy = <T>(value: T): T => structuredClone(value);
// i18n-exempt: the name of a step in a failed check
export const said = (step: Step) =>
  step.do === "answer lands" ? `answer ${step.ask} lands` : step.do;

export type HomeRules<Move, List> = {
  /** Which part of the window a move draws on; two presses there may stand over each other. */
  place: (move: Move) => string;
  /** Whether the link asks about its request after a drop (docs/connection.md, "A message whose answer was lost"). */
  askedAbout: (move: Move) => boolean;
  /** One list reaches the window. */
  land: (list: List) => void;
  /** Whether a newer list of its kind may arrive in its stead. */
  replaceable: (list: List) => boolean;
  /** The answer this home words a refusal of the move with; any other move's refusal is an error. */
  refusal: (move: Move) => unknown;
  /** Whether a move takes down the words standing for one on another place; on its own place it always does a refusal's. */
  alsoClears?: (move: Move, earlier: Move) => boolean;
  /** Whether its press waits for Undo before it is sent; none does by default. */
  waits?: (move: Move) => boolean;
  /** Whether a list shows the card of a waiting press changed, which ends the wait. */
  revises?: (list: List) => boolean;
};

export class SlowHome<Move extends string, List> {
  linked = true;
  dropped = false;
  readonly pressed: Pressed<Move>[] = [];
  /** The changes that left, in order. */
  readonly sends: Move[] = [];
  private pressing: Pressed<Move> | undefined;
  private asks = 0;
  private readonly going: Ask<Move>[] = [];
  private readonly answers: Answer<Move>[] = [];
  /** Answers to what the link asks once it is back. */
  private unsure: Answer<Move>[] = [];
  private readonly lists: List[] = [];

  constructor(private readonly rules: HomeRules<Move, List>) {}

  /** The home sends the window a list. */
  tell(list: List): void {
    this.lists.push(copy(list));
  }

  /** The press that waits for Undo. */
  get waiting(): Pressed<Move> | undefined {
    return this.pressed.find((one) => one.wait === "going");
  }

  private endWait(how: NonNullable<Pressed<Move>["wait"]>): void {
    const { waiting } = this;
    if (waiting) waiting.wait = how;
  }

  private land(list: List): void {
    if (this.rules.revises?.(list)) this.endWait("changed");
    this.rules.land(list);
  }

  /** The window's request, on its way there; one that waited names its move, since it leaves after its press. */
  request(answer: () => unknown, make?: () => void, move?: Move): Promise<never> {
    if (!this.linked) {
      // i18n-exempt: a failed check's own words
      if (make) expect.fail("A change was sent while the link was down");
      return Promise.reject(new Error("out of reach"));
    }
    const of = move ? this.pressed.find((one) => one.move === move) : this.pressing;
    if (make && of) {
      of.sent += 1;
      this.sends.push(of.move);
    }
    return new Promise((resolve, reject) => {
      this.going.push({
        id: ++this.asks,
        answer,
        resolve: resolve as (value: unknown) => void,
        reject,
        ...(make && of ? { change: { of, make } } : {}),
      });
    });
  }

  async press(move: Move, press: () => void): Promise<void> {
    const { place, alsoClears, waits } = this.rules;
    const pressed: Pressed<Move> = { move, sent: 0, ...(waits?.(move) ? { wait: "going" } : {}) };
    // i18n-exempt: how a wait ended, never drawn for a person
    this.endWait("let go");
    for (const one of this.pressed)
      if (
        ((one.heard === "refused" || tookBack(one)) && place(one.move) === place(move)) ||
        alsoClears?.(move, one.move)
      )
        one.past = true;
    this.pressed.push(pressed);
    this.pressing = pressed;
    const before = shell().presses.map(({ id }) => id);
    press();
    await settle();
    // Read once it has settled: a reply is sent only after the pictures in its words are.
    pressed.id = shell().presses.find(({ id }) => !before.includes(id))?.id;
    // i18n-exempt: a failed check's own words
    if (pressed.id === undefined) expect.fail(`${move} joined no ledger`);
    this.pressing = undefined;
  }

  /** The presses that share a move's place, itself included, in the order made. */
  beside(move: Move): Pressed<Move>[] {
    return this.pressed.filter((other) => this.rules.place(other.move) === this.rules.place(move));
  }

  steps(): Step[] {
    // i18n-exempt: the names of steps, never drawn for a person
    if (!this.linked) return [{ do: "link back" }];
    const [first] = this.going;
    // i18n-exempt: the names of steps, never drawn for a person
    return [
      ...(first ? [{ do: "take" as const }] : []),
      ...(first?.change ? [{ do: "refuse" as const }] : []),
      ...(this.lists.length > 0 ? [{ do: "list lands" as const }] : []),
      ...(this.lists.filter(this.rules.replaceable).length > 1
        ? [{ do: "newest list lands" as const }]
        : []),
      ...this.answers.map(({ ask }) => ({ do: "answer lands" as const, ask: ask.id })),
      ...(this.waiting
        ? [{ do: "time is up" as const }, { do: "undo" as const }, { do: "window closes" as const }]
        : []),
      ...(!this.dropped &&
      (this.waiting ||
        this.going.some((ask) => ask.change) ||
        this.answers.some(({ ask }) => ask.change))
        ? [{ do: "drop" as const }]
        : []),
    ];
  }

  private hear(ask: Ask<Move>, heard: NonNullable<Pressed<Move>["heard"]>): void {
    if (ask.change) ask.change.of.heard = heard;
  }

  private lose(ask: Ask<Move>): void {
    const lost = new Error("The connection went mid-request.");
    lost.name = LOST_ANSWER;
    this.hear(ask, "lost");
    ask.reject(lost);
  }

  /** Leaves nothing under way. */
  async end(): Promise<void> {
    await this.step({ do: "drop" });
    for (const { ask } of this.unsure.splice(0)) this.lose(ask);
    await settle();
  }

  async step(step: Step): Promise<void> {
    if (step.do === "time is up") {
      // i18n-exempt: how a wait ended, never drawn for a person
      this.endWait("let go");
      await vi.advanceTimersByTimeAsync(UNDO_MS);
    } else if (step.do === "undo") {
      this.endWait("undone");
      shell().undoPress();
    } else if (step.do === "window closes") {
      // i18n-exempt: how a wait ended, never drawn for a person
      this.endWait("let go");
      void shell().letPressGo();
    } else if (step.do === "take" || step.do === "refuse") {
      const ask = this.going.shift();
      if (!ask) return;
      if (step.do === "take" && ask.change) {
        ask.change.make();
        ask.change.of.made = true;
      }
      this.answers.push({ ask, no: step.do === "refuse", value: copy(ask.answer()) });
    } else if (step.do === "list lands") {
      const list = this.lists.shift();
      if (list) this.land(list);
    } else if (step.do === "newest list lands") {
      const rest = this.lists.splice(0);
      this.lists.push(...rest.filter((list) => !this.rules.replaceable(list)));
      const newest = rest.findLast(this.rules.replaceable);
      if (newest) this.land(newest);
    } else if (step.do === "answer lands") {
      const at = this.answers.findIndex(({ ask }) => ask.id === step.ask);
      const [landed] = this.answers.splice(at, 1);
      if (landed && "never" in landed) this.lose(landed.ask);
      else if (landed) this.answer(landed);
    } else if (step.do === "drop") {
      // i18n-exempt: how a wait ended, never drawn for a person
      this.endWait("link lost");
      shell().dropWaitingPress();
      this.linked = false;
      this.dropped = true;
      const waiting: Answer<Move>[] = [
        ...this.answers.splice(0),
        ...this.going.splice(0).map((ask) => ({ ask, never: true as const })),
      ];
      for (const one of waiting)
        if (one.ask.change && this.rules.askedAbout(one.ask.change.of.move)) this.unsure.push(one);
        else this.lose(one.ask);
    } else if (step.do === "link back") {
      this.linked = true;
      this.answers.push(...this.unsure.splice(0));
      shell().confirmLost();
    }
    await settle();
  }

  private answer({ ask, no, value }: Extract<Answer<Move>, { no: boolean }>): void {
    this.hear(ask, no ? "refused" : "accepted");
    if (!no) {
      ask.resolve(value);
      return;
    }
    const worded = ask.change && this.rules.refusal(ask.change.of.move);
    if (worded === undefined) ask.reject(new Error(REFUSAL));
    else ask.resolve(worded);
  }

  /** The first lost press the home never made that only the timer could end, none accepted ahead of it on its place. */
  leftToTimer(): Pressed<Move> | undefined {
    const { presses } = shell();
    return this.pressed.find((one, at) => {
      if (one.heard !== "lost" || one.made || !presses.some(({ id }) => id === one.id))
        return false;
      return !this.pressed
        .slice(0, at)
        .some(
          (ahead) =>
            this.rules.place(ahead.move) === this.rules.place(one.move) &&
            presses.some(({ id, state }) => id === ahead.id && state === "accepted"),
        );
    });
  }
}

/** Runs every order of steps from none, asking `run` after each path what can come next. */
export async function exploreOrders(run: (path: readonly Step[]) => Promise<Step[]>) {
  const explore = async (path: Step[]): Promise<void> => {
    for (const step of await run(path)) await explore([...path, step]);
  };
  await explore([]);
}
