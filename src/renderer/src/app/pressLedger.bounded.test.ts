import type { Card, CardMessage, CardThread } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstMatePlace } from "../devices/viewWords";
import { homeCardsOf, homeThreadOf } from "./predictedCards";
import { PRESS_WAIT_MS } from "./pressLedger";
import {
  copy,
  exploreOrders,
  type Pressed,
  REFUSAL,
  SlowHome,
  type Step,
  said,
  shell,
  tookBack,
} from "./pressOrdersKit";
import { useShellStore } from "./store";
import { card, resetShell, settle, throughDoor } from "./storeTestKit";

// Intent: the ask "when i use my macbook to control my first mate on mac mini and i'm on a slow
// network, almost every action i take has a delay", and its approved plan's rules for the press
// ledger (primitives/predicted-changes.md):
//
// 1. A press is drawn as it is made.
// 2. With no press pending, the window draws the home's own list exactly.
// 3. A refused press never stays drawn, and one the home has not refused stays drawn until a list
//    that reached the window has shown it.
// 4. A press is sent at most once.
// 5. Every press ends, and the window then draws what the home holds.
// 6. Once all has landed, a press that was not made says why where it was made, until its card is
//    pressed or replied to again, and one that was made says nothing.
// 7. A lost press the home never made ends with a list read once the link is back, never by
//    waiting out the timer.
//
// And, from outside issue #2904 and its approved plan, the rules for a press that closes its card,
// which waits for Undo before it is sent (primitives/predicted-changes.md, "The wait before a send"):
//
// 8. A waiting press is sent at most once, and before any press made after it.
// 9. It is never sent once it was taken back, its card changed or the link was lost, and its card
//    is then back.
// 10. Every waiting press ends as sent, taken back or dropped.
// 11. With nothing waiting, the window draws exactly the list it was sent, as rule 2 says.
// 12. A choice that goes at once never waits.
//
// Bounded check: every order of the steps below, on the window's real store, card actions, change
// door and ledger, for every script of one or two moves over two cards, with at most one drop of
// the link. The first mate's computer and the link are the stand-in in ./pressOrdersKit.ts; the link
// asks after a drop about a reply, a button and a Got it. A waiting press ends by its time, Undo,
// the window closing, the next press, the home revising its card or a drop.
// Not reached: the time standing still under the pointer and two presses waiting one after the other
// on two cards, which the shared cases replay (./pressWait.test.ts); three presses under way, two
// drops, the real socket, and an older list that a
// reading overtook, which shows the card as it was until the lists behind it land, as before.
// Rule 3 is not read while two presses share a place or the home revises the card, since what the
// window shows may then be the other's; rule 6 is not read for a card that went, whose words go
// with it, for the earlier of two presses on one place, nor for a lost press the home never made
// when another shares its place or the home revises the card, which may end without words. A
// refused press that shares its place is only held to say something, its reason or that it could
// not be confirmed. Rule 7 is not read behind an accepted press on the same place that no list has
// shown, which waits out its own time first.

const MOVES = [
  "put a aside",
  "bring a back",
  "got it on a",
  "choose on a",
  "reply on a",
  "see a",
  "put b aside",
  "home revises a",
] as const;
type Move = (typeof MOVES)[number];

/** Which part of the window a move draws on; two presses there may stand over each other. */
const PLACE: Record<Move, string> = {
  "put a aside": "a's place",
  "bring a back": "a's place",
  "got it on a": "a's place",
  "choose on a": "a's place",
  "reply on a": "a's thread",
  "see a": "a's update",
  "put b aside": "b's place",
  "home revises a": "nowhere",
};
/** The moves whose request the link asks about after a drop (docs/connection.md, "A message whose answer was lost"). */
const ASKED_ABOUT: readonly Move[] = ["got it on a", "choose on a", "reply on a"];
/** The moves whose press waits for Undo. */
const WAITS: readonly Move[] = ["got it on a", "choose on a"];
const UNCONFIRMED = m.phoneJoinUnconfirmed();
const WORDS = "Use the second workspace";

type Snapshot = { cards: Card[]; threads: Record<string, CardMessage[]> };
type List = { of: "cards"; cards: Card[] } | { of: "thread"; thread: CardThread };

function firstCards(aside: boolean): Card[] {
  const on = (id: string) =>
    card({
      id,
      status: "ready",
      title: `Card ${id}`,
      body: "Ready.",
      lifecycleId: `life-${id}`,
      offerId: `offer-${id}-1`,
      currentUpdateId: `update-${id}-1`,
      corner: { icon: "minus", label: "Put aside", restWords: "Put aside", operation: "aside" },
      actions: [{ id: "go", label: "Go", default: true }],
    });
  return [aside ? { ...on("a"), minimized: true } : on("a"), on("b")];
}

class Home extends SlowHome<Move, List> {
  readonly has: Snapshot;

  constructor(aside: boolean) {
    super({
      place: (move) => PLACE[move],
      askedAbout: (move) => ASKED_ABOUT.includes(move),
      land: (list) => {
        if (list.of === "cards") shell().applyCards(list.cards);
        else shell().applyThread(list.thread.cardId, list.thread.messages);
      },
      replaceable: (list) => list.of === "cards",
      waits: (move) => WAITS.includes(move),
      revises: (list) =>
        list.of === "cards" &&
        list.cards.find((entry) => entry.id === "a")?.offerId !== "offer-a-1",
      // The home words a refusal both ways: a choice's in its answer, any other's by an error.
      refusal: (move) => (move === "choose on a" ? { refusal: REFUSAL } : undefined),
      // A reply takes down what its card says, never the line below the message box.
      alsoClears: (move, earlier) =>
        move === "reply on a" &&
        PLACE[earlier] === "a's place" &&
        earlier !== "bring a back" &&
        wordsAt(earlier) !== undefined,
    });
    this.has = {
      cards: firstCards(aside),
      threads: { a: [{ id: 1, cardId: "a", who: "crewmate", text: "Ready to go.", at: 1 }] },
    };
  }
  change(cardId: string, next: (card: Card) => Card | undefined): void {
    this.has.cards = this.has.cards.flatMap((entry) =>
      entry.id === cardId ? (next(entry) ?? []) : [entry],
    );
    this.tell({ of: "cards", cards: this.has.cards });
  }
  write(text: string): void {
    const thread = this.has.threads.a ?? [];
    thread.push({ id: thread.length + 1, cardId: "a", who: "captain", text, at: 1 });
    this.tell({ of: "thread", thread: { cardId: "a", messages: thread } });
  }
}

function press(move: Move): void {
  if (move === "put a aside") shell().closeCard("a");
  else if (move === "put b aside") shell().closeCard("b");
  else if (move === "bring a back") shell().focusCard("a");
  else if (move === "got it on a") void shell().pressNote("a");
  else if (move === "choose on a") void shell().actOnCard("a", "go");
  else if (move === "see a")
    void window.infinitary.cards
      .seenUpdate("a", "life-a", drawn("a")?.currentUpdateId ?? "")
      .catch(() => {});
  else {
    shell().setReplyDraft("a", WORDS);
    void shell().sendReply("a");
  }
}

function connect(startsAside: boolean): Home {
  const home = new Home(startsAside);
  const ok = () => ({ ok: true });
  const aside = (id: string, minimized: true | undefined) => () =>
    home.change(id, (entry) => ({ ...entry, minimized }));
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      cards: {
        list: () => home.request(() => home.has.cards),
        thread: () => home.request(() => ({ cardId: "a", messages: home.has.threads.a })),
        close: (id: string) => home.request(ok, aside(id, true)),
        minimize: (id: string, minimized: boolean) =>
          home.request(ok, aside(id, minimized ? true : undefined)),
        noteDone: (id: string) =>
          home.request(ok, () => home.change(id, () => undefined), "got it on a"),
        act: (id: string) =>
          home.request(
            () => ({}),
            () => home.change(id, () => undefined),
            "choose on a",
          ),
        seenUpdate: (id: string, _life: string, update: string) =>
          home.request(ok, () =>
            home.change(id, (entry) =>
              entry.currentUpdateId === update ? { ...entry, currentUpdateSeen: true } : entry,
            ),
          ),
        reply: (_id: string, text: string) =>
          home.request(
            () => ({ cardId: "a", messages: home.has.threads.a }),
            () => home.write(text),
          ),
      },
      app: { firstRun: async () => null },
    }),
  });
  shell().applyCards(copy(home.has.cards));
  shell().applyThread("a", copy(home.has.threads.a ?? []));
  // The window's first read of the cards has landed: an accepted press waits out one that has not.
  useShellStore.setState({ cardsSnapshotLoaded: true });
  return home;
}

type Shown = { cards: readonly Card[]; thread: readonly CardMessage[] };
const drawing = (): Shown => ({ cards: shell().cards, thread: shell().threads.a ?? [] });
/** The home's own lists, as they last reached the window. */
const landed = (): Shown => ({
  cards: homeCardsOf(shell()),
  thread: homeThreadOf(shell(), "a") ?? [],
});
const drawn = (id: string) => shell().cards.find((entry) => entry.id === id);
const lines = (thread: readonly CardMessage[]) =>
  thread.filter((line) => line.text === WORDS).length;

/** Whether the captain could make this press now, on what the window draws. */
function canMake(move: Move): boolean {
  const a = drawn("a");
  if (move === "home revises a") return true;
  if (move === "put b aside") return drawn("b") !== undefined && !drawn("b")?.minimized;
  if (move === "bring a back") return a?.minimized === true;
  if (move === "see a") return a !== undefined && !a.minimized && !a.currentUpdateSeen;
  if (move === "reply on a") return a !== undefined && !a.minimized && !shell().sendingReplies.a;
  return a !== undefined && !a.minimized && !shell().pendingCardActions.a;
}

/** Whether these lists show what the press did, with `replies` lines of the captain's for a reply. */
function shows(move: Move, { cards, thread }: Shown, replies = 1): boolean {
  const a = cards.find((entry) => entry.id === "a");
  if (move === "put a aside") return a?.minimized === true;
  if (move === "put b aside") return cards.find((entry) => entry.id === "b")?.minimized === true;
  if (move === "bring a back") return a !== undefined && !a.minimized;
  if (move === "see a") return a?.currentUpdateSeen === true;
  if (move === "reply on a") return lines(thread) >= replies;
  return a === undefined;
}

/** What the window says of the presses at a move's place. */
function wordsAt(move: Move): string | undefined {
  const { cardActionErrors, pressNotice, replyErrors } = shell();
  if (move === "reply on a") return replyErrors.a;
  // Its card is off the stage, so the line below the message box says it.
  if (move === "bring a back") return pressNotice?.words;
  return move === "put b aside" ? cardActionErrors.b : cardActionErrors.a;
}

/** What a card says of a waiting press that was dropped. */
const NOT_SENT = {
  changed: m.phoneCardsSwipeNotSentChanged(),
  "link lost": m.phoneCardsSwipeNotSentOutOfReach({ computer: firstMatePlace(null).this }),
};
/** The ledger's number for the request a press on a's place drew. */
const idOf = (move: Move) =>
  shell().presses.find(
    ({ id, intent }) => id > 0 && intent.kind === (move === "choose on a" ? "choose" : "close"),
  )?.id;

type Reached = { orders: number; ends: Set<string> };

/** Runs these steps in a fresh window, checking the rules after each, and answers what can come next. */
async function run(script: readonly Move[], path: readonly Step[], reached: Reached) {
  const home = connect(script[0] === "bring a back");
  let made = 0;
  const wrong = (what: string) =>
    expect.fail(`${what}\n${script.join(" + ")}: ${path.map(said).join(", ")}`);
  const check = () => {
    const s = shell();
    if (s.presses.length === 0 && s.cards !== homeCardsOf(s)) wrong("Drawn over with none pending");
    if ((home.waiting === undefined) !== (s.waitingPress === null))
      wrong(home.waiting ? `${home.waiting.move} no longer waits` : "A press still waits");
    for (const one of home.pressed) {
      if (one.sent > 1) wrong(`${one.move} was sent ${one.sent} times`);
      if (one.wait === "let go" || one.wait === undefined) {
        if (one.sent !== 1) wrong(`${one.move} was not sent at once`);
        // It answers to the number of the press its request drew.
        one.id = one.wait ? (idOf(one.move) ?? one.id) : one.id;
      } else if (one.sent > 0) wrong(`${one.move} was sent, though it is ${one.wait}`);
      if (tookBack(one)) {
        const back = landed().cards.some((entry) => entry.id === "a");
        if (back && !shownAgain(one)) wrong(`${one.move} was ${one.wait}, and its card is gone`);
        continue;
      }
      const beside = home.beside(one.move);
      // With another press on the same place, that one may be what the window shows.
      if (beside.length > 1 || script.includes("home revises a")) continue;
      if (shows(one.move, landed())) one.held = true;
      if (one.heard === "refused" && shows(one.move, drawing()))
        wrong(`${one.move} stays drawn, refused`);
      // A sighting is the window's own report, which goes again by itself: a lost one is let go.
      if (one.move === "see a" && one.heard === "lost") continue;
      if (one.heard === "lost" && home.linked) continue;
      if (one.heard === "refused" || one.held || outlived(one.move)) continue;
      if (!shows(one.move, drawing())) wrong(`${one.move} was taken back early`);
    }
  };
  /** Its card is drawn again, unless a later press took it away. */
  const shownAgain = (one: Pressed<Move>) =>
    drawn("a") !== undefined || home.pressed.slice(home.pressed.indexOf(one) + 1).some(takesAway);
  const takesAway = (one: Pressed<Move>) => WAITS.includes(one.move) && !tookBack(one);
  /** Another press took the whole card away, this one's mark with it. */
  const outlived = (move: Move) =>
    home.pressed.some((other) => other.move !== move && takesAway(other));
  /** Rule 6, for the last press on each place. */
  const checkWords = () => {
    const { waiting } = home;
    if (waiting) wrong(`${waiting.move} never ended`);
    const failed = (one: Pressed<Move>) =>
      one.heard === "refused" || (one.heard === "lost" && !one.made);
    for (const one of home.pressed) {
      if (one.move === "see a" || outlived(one.move)) continue;
      const beside = home.beside(one.move);
      if (one !== beside.at(-1)) continue;
      const words = wordsAt(one.move);
      if ((one.wait === "changed" || one.wait === "link lost") && !one.past) {
        if (words !== NOT_SENT[one.wait]) wrong(`${one.move} says ${words}, ${one.wait}`);
      } else if (!beside.some((other) => failed(other) && !other.past)) {
        if (words !== undefined) wrong(`${one.move} was made, and says ${words}`);
      } else if (one.heard === "refused") {
        const may = beside.length === 1 ? [REFUSAL] : [REFUSAL, UNCONFIRMED];
        if (!may.includes(words ?? "")) wrong(`${one.move} says ${words}, refused`);
      } else if (failed(one) && beside.length === 1 && !script.includes("home revises a")) {
        if (words !== UNCONFIRMED) wrong(`${one.move} says ${words}, never made`);
      }
    }
  };
  for (const step of path) {
    if (step.do === "move") {
      const move = script[made++] as Move;
      if (move === "home revises a")
        home.change("a", (entry) => ({ ...entry, offerId: "offer-a-2", title: "Card a again" }));
      else {
        const before = lines(drawing().thread);
        await home.press(move, () => press(move));
        if (!shows(move, drawing(), before + 1)) wrong(`${move} was not drawn at the press`);
        const made = home.pressed.filter((one) => one.sent > 0).map((one) => one.move);
        if (home.sends.join() !== made.join()) wrong(`Sent out of order: ${home.sends.join()}`);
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
  expect(shell().cards).toEqual(home.has.cards);
  expect(shell().threads.a).toEqual(home.has.threads.a);
  checkWords();
  reached.orders += 1;
  for (const one of home.pressed) reached.ends.add(`${one.move}: ${one.heard ?? one.wait}`);
  return { steps: [], home };
}

/** Ends what a cut-short run left under way, so the next one starts clean. */
async function finish(home: Home): Promise<void> {
  await home.end();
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetShell();
});

async function everyOrder(script: readonly Move[], reached: Reached): Promise<void> {
  await exploreOrders(async (path) => {
    const { steps, home } = await run(script, path, reached);
    await finish(home);
    return steps;
  });
}

describe("the press ledger, in every order of its presses, lists and answers", () => {
  it.each(MOVES)(
    "keeps its rules from %s and any press after it",
    async (first) => {
      const reached: Reached = { orders: 0, ends: new Set() };
      for (const second of MOVES)
        if (second !== first || second === "reply on a") await everyOrder([first, second], reached);
      if (first === "home revises a") return;
      for (const heard of ["accepted", "refused", "lost"])
        expect(reached.ends).toContain(`${first}: ${heard}`);
      if (WAITS.includes(first))
        for (const wait of ["undone", "changed", "link lost"])
          expect(reached.ends).toContain(`${first}: ${wait}`);
    },
    120_000,
  );
});
