import type { Card } from "@shared/cards";
import { endedCloseOf, endedCornerOf, endedLineOf } from "@shared/endedCard";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS } from "./pressWait";
import { listRests, stackOf } from "./stack";
import { useShellStore } from "./store";
import {
  card,
  DECIDE,
  picture,
  resetShell,
  settle,
  throughDoor,
  viewOfOlderHome,
} from "./storeTestKit";
import { holdsUnsentWords } from "./unsentWords";
import { followWaitingPress } from "./waitingPress";

/**
 * Outside issue #2904, "take back a press made by mistake on a card", and its
 * approved plan: what the window sends, draws and says around the wait before
 * a send (primitives/predicted-changes.md, "The wait before a send"). When
 * the wait ends, and which choices wait, are the shared cases of
 * ./pressWait.test.ts.
 */

const state = () => useShellStore.getState();
const stackIds = () => stackOf(state()).map((entry) => entry.id);
const shownId = () => stackIds()[state().cardIndex];
const WORDS = "Use the east harbour";

const plan = (id: string, extra: Partial<Card> = {}): Card =>
  card({
    id,
    status: "ready",
    title: `Choose ${id}`,
    lifecycleId: `life-${id}`,
    offerId: `offer-${id}`,
    corner: { icon: "minus", label: "Put aside", restWords: "Put aside", operation: "aside" },
    actions: DECIDE,
    ...extra,
  });

/** An ended card, as the home sends one its author withdrew. */
const endedCard = (id: string): Card =>
  plan(id, {
    actions: [],
    ended: { by: "crewmate", at: 1, ...endedLineOf("crewmate") },
    noteDone: endedCloseOf(),
    corner: endedCornerOf(),
  });

/** What the page hears: a key in `target`, words typed in it, or the page leaving. */
class Page extends EventTarget {
  key(target: object, chord: Partial<KeyboardEvent>) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "z",
      code: "KeyZ",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...chord,
    });
    Object.defineProperty(event, "target", { value: target });
    this.dispatchEvent(event);
    return event.defaultPrevented;
  }
  types(target: object) {
    const event = new Event("input");
    Object.defineProperty(event, "target", { value: target });
    this.dispatchEvent(event);
  }
}

let home: Card[];
let sent: string[];
let page: Page;
const pageWith = (attribute?: string) => ({
  getAttribute: () => null,
  hasAttribute: (name: string) => name === attribute,
});
/** The page's document: whether it is hidden, and the marks a paired browser's page carries. */
let view: EventTarget & { visibilityState: string; documentElement: object };
let quitting: () => Promise<unknown>;
let stop: () => void;

beforeEach(() => {
  resetShell();
  vi.useFakeTimers();
  sent = [];
  home = [plan("first"), plan("second"), plan("third")];
  const answer =
    (what: string) =>
    async (id: string, ...rest: unknown[]) => {
      sent.push(`${what} ${id}${typeof rest[0] === "string" ? ` ${rest[0]}` : ""}`);
      if (what !== "minimize" && what !== "reply") home = home.filter((one) => one.id !== id);
      return {};
    };
  page = Object.assign(new Page(), {
    infinitary: throughDoor({
      cards: {
        act: answer("choose"),
        noteDone: answer("done"),
        minimize: answer("minimize"),
        close: answer("close"),
        reply: answer("reply"),
        list: async () => home,
        thread: async () => ({ messages: [] }),
      },
      app: {
        firstRun: async () => null,
        onLeaving: (send: () => Promise<unknown>) => {
          quitting = send;
          return () => {};
        },
      },
    }),
  });
  view = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: pageWith(),
  });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", view);
  vi.stubGlobal("HTMLElement", class {});
  stop = followWaitingPress();
  state().applyCards(home);
});
afterEach(() => {
  stop();
  state().forgetCards();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetShell();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("a press that closes a card", () => {
  it("is drawn at once and sent once, when the 4 seconds are over", async () => {
    void state().actOnCard("first", "go");
    await settle();
    expect(stackIds()).toEqual(["second", "third"]);
    expect(state().waitingPress?.label).toBe(DECIDE[0]?.label);
    // An update never restarts the app over a choice not yet sent.
    expect(holdsUnsentWords(state())).toBe(true);
    await pass(3_999);
    expect(sent).toEqual([]);
    await pass(1);
    expect(sent).toEqual(["choose first go"]);
    expect(state().waitingPress).toBeNull();
    await pass(UNDO_MS);
    expect(sent).toEqual(["choose first go"]);
  });

  it("comes back in front with its words after Undo, and nothing is ever sent", async () => {
    state().setReplyDraft("first", WORDS);
    const pressed = state().actOnCard("first", "go");
    await settle();
    await pass(2_000);
    state().undoPress();
    await pressed;
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(shownId()).toBe("first");
    expect(state().replyDrafts.first).toBe(WORDS);
    expect(state().pendingCardActions).toEqual({});
    // It came back by the person's own press, so it is not new and the caret goes to its field.
    expect(state().unreadCardIds).not.toContain("first");
    expect(state().cardFocusField).toBe(true);
    await pass(2 * UNDO_MS);
    expect(sent).toEqual([]);
  });

  it.each([
    { left: "two more", cards: ["first", "second", "third"] },
    { left: "a single card, shown open", cards: ["first", "second"] },
  ])(
    "comes back as the lit row of the list it was pressed in, with $left left",
    async ({ cards }) => {
      home = home.filter((one) => cards.includes(one.id));
      state().applyCards(home);
      useShellStore.setState({ cardView: "list", listOpen: false });
      void state().actOnCard("second", "go");
      await settle();
      expect(listRests(state())).toBe(cards.length > 2);
      state().undoPress();
      expect(listRests(state())).toBe(true);
      expect(shownId()).toBe("second");
      expect(sent).toEqual([]);
    },
  );

  it("stops its time while the pointer or the keyboard is on Undo", async () => {
    void state().actOnCard("first", "go");
    await settle();
    await pass(3_000);
    state().restOnUndo(true);
    await pass(60_000);
    expect(sent).toEqual([]);
    state().restOnUndo(false);
    await pass(999);
    expect(sent).toEqual([]);
    await pass(1);
    expect(sent).toEqual(["choose first go"]);
  });

  it("is sent by the next press on another card, which alone can be taken back", async () => {
    void state().actOnCard("first", "go");
    await settle();
    void state().pressNote("second");
    await settle();
    expect(sent).toEqual(["choose first go"]);
    state().undoPress();
    await settle();
    expect(stackIds()).toEqual(["second", "third"]);
    await pass(UNDO_MS);
    expect(sent).toEqual(["choose first go"]);
  });

  it("goes before a press that waits for nothing, in the order they were made", async () => {
    void state().actOnCard("first", "go");
    await settle();
    state().closeCard("second");
    await settle();
    expect(sent).toEqual(["choose first go", "close second"]);
    expect(state().waitingPress).toBeNull();
  });

  it("goes before Send my answers on an ended card, and stays for a plain reply", async () => {
    home = [plan("first"), endedCard("second"), plan("third")];
    state().applyCards(home);
    void state().actOnCard("first", "go");
    await settle();
    state().setReplyDraft("third", WORDS);
    await state().sendReply("third");
    expect(sent.map((one) => one.split(" ").slice(0, 2).join(" "))).toEqual(["reply third"]);
    const answers = [{ name: "harbour", values: ["south"], changed: true }];
    const picked = async () => ({ answered: 1, of: 1, changed: 1, picked: 1, answers });
    await state().sendReply("second", picked, true);
    expect(sent.map((one) => one.split(" ").slice(0, 2).join(" "))).toEqual([
      "reply third",
      "choose first",
      "reply second",
    ]);
  });

  it("is not ended by a reply typed on another card", async () => {
    void state().actOnCard("first", "go");
    await settle();
    state().setReplyDraft("second", WORDS);
    await pass(1_000);
    expect(state().waitingPress).not.toBeNull();
    expect(sent).toEqual([]);
  });
});

/** docs/task-graph.md, "Settings picked at approval": the press sends the picks, 4 seconds later. */
describe("a waiting plan approval", () => {
  const PICKS = { actionId: "go", settings: { priority: "high", merging: "own" } } as const;
  const nothingAsked = async () => ({ answered: 0, of: 0, changed: 0, picked: 0, answers: [] });
  const approve = async () => {
    const act = vi.spyOn(window.infinitary.cards, "act");
    home = [plan("first", { actions: DECIDE.map((one) => ({ ...one, builds: true })) })];
    state().applyCards(home);
    state().setBuildSettings("first", PICKS);
    void state().actOnCard("first", "go", "chrome", undefined, nothingAsked);
    await settle();
    // A list from the home while it waits, which clears what is kept for cards that are gone.
    state().applyCards([...home]);
    return act;
  };

  it("sends the build settings picked on it", async () => {
    const act = await approve();
    expect(act).not.toHaveBeenCalled();
    await pass(UNDO_MS);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]?.[3]).toMatchObject({ buildSettings: PICKS.settings });
  });

  it("keeps the picks through Undo, and sends them with the next press", async () => {
    const act = await approve();
    state().undoPress();
    await settle();
    expect(shownId()).toBe("first");
    expect(state().buildSettings.first).toEqual(PICKS);
    void state().actOnCard("first", "go", "chrome", undefined, nothingAsked);
    await settle();
    await pass(UNDO_MS);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]?.[3]).toMatchObject({ buildSettings: PICKS.settings });
  });
});

describe("what goes at once", () => {
  it.each([
    { name: "a choice that opens something", press: () => state().actOnCard("open", "open") },
    { name: "a card's own button", press: () => state().actOnCard("open", "go", "frame") },
    { name: "Put aside", press: () => state().closeCard("open") },
  ])("$name", async ({ press }) => {
    home = [
      plan("open", {
        actions: [
          ...DECIDE,
          // i18n-exempt: not shown, test data
          { id: "open", label: "Open Settings", effect: { kind: "open", target: "settings" } },
        ],
      }),
    ];
    state().applyCards(home);
    void press();
    await settle();
    expect(sent).toHaveLength(1);
    expect(state().waitingPress).toBeNull();
  });
});

describe("Close on an ended card", () => {
  it("waits, and Undo keeps what was entered on it", async () => {
    home = [endedCard("first"), plan("second")];
    state().applyCards(home);
    state().setReplyDraft("first", WORDS);
    void state().pressNote("first");
    await settle();
    expect(stackIds()).toEqual(["second"]);
    expect(sent).toEqual([]);
    state().undoPress();
    await settle();
    expect(shownId()).toBe("first");
    expect(state().replyDrafts.first).toBe(WORDS);
    await pass(UNDO_MS);
    expect(sent).toEqual([]);
  });
});

describe("a waiting press that can no longer be sent", () => {
  it.each([
    {
      name: "its card changed",
      now: () => [plan("first", { offerId: "offer-revised" }), plan("second"), plan("third")],
      says: () => m.phoneCardsSwipeNotSentChanged(),
    },
    {
      name: "its author withdrew it",
      now: () => [endedCard("first"), plan("second"), plan("third")],
      says: () => m.phoneCardsSwipeNotSentClosed(),
    },
  ])(
    "is dropped once $name, and the card is back with its words and why",
    async ({ now, says }) => {
      state().setReplyDraft("first", WORDS);
      void state().actOnCard("first", "go");
      await settle();
      home = now();
      state().applyCards(home);
      expect(stackIds()).toEqual(["first", "second", "third"]);
      expect(state().cardActionErrors.first).toBe(says());
      expect(state().replyDrafts.first).toBe(WORDS);
      await pass(2 * UNDO_MS);
      expect(sent).toEqual([]);
    },
  );

  it("is dropped once another window answered the card, and says so with no card to say it on", async () => {
    void state().actOnCard("first", "go");
    await settle();
    home = home.slice(1);
    state().applyCards(home);
    expect(state().pressNotice).toEqual({
      card: null,
      words: m.phoneCardsSwipeNotSentClosed(),
    });
    await pass(UNDO_MS);
    expect(sent).toEqual([]);
  });

  // Outside issue #2901: what a press carried is never lost with its question, nor left to the next one.
  it.each([
    { press: "choice", after: "its card is gone", now: [] },
    {
      press: "choice",
      after: "its card asks another question",
      now: [plan("first", { lifecycleId: "life-again", offerId: "offer-again" })],
    },
    { press: "note's button", after: "its card is gone", now: [] },
    {
      press: "note's button",
      after: "its card asks another question",
      now: [plan("first", { lifecycleId: "life-again", offerId: "offer-again" })],
    },
  ])("gives what a $press carried to the message box once $after", async ({ press, now }) => {
    const shot = picture("c2hvdA==");
    state().setReplyDraft("first", WORDS);
    state().attachReplyImages("first", [shot]);
    const pressed =
      press === "choice"
        ? state().actOnCard("first", "go", "chrome", undefined, async () => undefined)
        : state().pressNote("first");
    await settle();
    expect(state().waitingPress).not.toBeNull();
    state().applyCards([...now, plan("second")]);
    await pressed;
    expect(state().inputText).toBe(WORDS);
    expect(state().attachments).toEqual([shot]);
    expect(state().replyDrafts.first).toBeUndefined();
    expect(state().replyImages.first).toBeUndefined();
    expect(state().cardActionErrors.first).toBeUndefined();
    expect(state().pressNotice).toEqual({ card: null, words: m.phoneCardsSwipeNotSentClosed() });
    expect(holdsUnsentWords(state())).toBe(true);
    await pass(2 * UNDO_MS);
    expect(sent).toEqual([]);
  });

  it("gives its words to the message box when refused after the wait with its card gone", async () => {
    const refusal = "This card closed before your answer arrived.";
    Object.assign(window.infinitary.cards, {
      act: async () => {
        state().applyCards([plan("second")]);
        return { refusal };
      },
    });
    state().setReplyDraft("first", WORDS);
    const pressed = state().actOnCard("first", "go", "chrome", undefined, async () => undefined);
    await settle();
    await pass(UNDO_MS);
    await pressed;
    expect(state().inputText).toBe(WORDS);
    expect(state().pressNotice).toEqual({ card: null, words: refusal });
    expect(state().awaitedPresses).toEqual([]);
  });

  it("is dropped when the link goes, and not sent once it is back", async () => {
    const { thisMac } = viewOfOlderHome;
    state().applyThisMac(thisMac);
    void state().actOnCard("first", "go");
    await settle();
    state().applyThisMac({ ...thisMac, contact: "lost" });
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(state().cardActionErrors.first).toBe(
      m.phoneCardsSwipeNotSentOutOfReach({ computer: "Studio" }),
    );
    state().applyThisMac(thisMac);
    await pass(2 * UNDO_MS);
    expect(sent).toEqual([]);
  });
});

describe("a window that goes", () => {
  it("sends the waiting press within its last event", async () => {
    void state().actOnCard("first", "go");
    await settle();
    page.dispatchEvent(new Event("pagehide"));
    // Read with no turn given to the page: a closing one has none.
    expect(sent).toEqual(["choose first go"]);
  });

  // The approved plan has a phone's app send as it leaves the front, and the browser page's phone
  // layout follow the desktop's rule.
  it.each([
    { layout: "phone", narrow: true, now: ["choose first go"] },
    { layout: "desktop", narrow: false, now: [] },
  ])(
    "hidden, sends the waiting press at once in the $layout layout alone",
    async ({ narrow, now }) => {
      view.documentElement = pageWith(IN_BROWSER_ATTRIBUTE);
      Object.assign(page, { matchMedia: () => ({ matches: narrow }) });
      void state().actOnCard("first", "go");
      await settle();
      view.dispatchEvent(new Event("visibilitychange"));
      expect(sent).toEqual([]);
      view.visibilityState = "hidden";
      view.dispatchEvent(new Event("visibilitychange"));
      expect(sent).toEqual(now);
    },
  );

  it("answers a quit once the waiting press has been taken", async () => {
    void state().actOnCard("first", "go");
    await settle();
    await quitting();
    expect(sent).toEqual(["choose first go"]);
    expect(home.map((one) => one.id)).toEqual(["second", "third"]);
  });
});

describe("the undo key", () => {
  const command = () => ({ metaKey: true, ctrlKey: false });
  const field = {};

  it("takes the waiting press back, and is the field's own once it was typed in since", async () => {
    page.types(field);
    void state().actOnCard("first", "go");
    await settle();
    page.types(field);
    expect(page.key(field, command())).toBe(false);
    expect(state().waitingPress).not.toBeNull();
    // Another field was not typed in, so there the key is Undo.
    expect(page.key({}, command())).toBe(true);
    await settle();
    expect(shownId()).toBe("first");
    // Nothing waits: the key belongs to whatever has it.
    expect(page.key({}, command())).toBe(false);
  });

  it("forgets the typing once another press waits", async () => {
    void state().actOnCard("first", "go");
    await settle();
    page.types(field);
    void state().actOnCard("second", "go");
    await settle();
    expect(page.key(field, command())).toBe(true);
    await settle();
    expect(shownId()).toBe("second");
  });

  it("is not a held key's repeat, nor redo", async () => {
    void state().actOnCard("first", "go");
    await settle();
    expect(page.key(field, { ...command(), repeat: true })).toBe(false);
    expect(page.key(field, { ...command(), shiftKey: true })).toBe(false);
    expect(state().waitingPress).not.toBeNull();
  });
});
