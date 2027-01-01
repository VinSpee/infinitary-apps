import type { Card } from "@shared/cards";
import type { ThisMac } from "@shared/devices";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { DEFAULT_LAYOUT } from "@shared/preferences";
import type { TaskBoard } from "@shared/tasks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freeSpentMemory } from "../../../../tests/helpers/spentMemory";
import { project } from "./projectFocusTestKit";
import { card, DECIDE } from "./storeTestKit";

/**
 * What a paired browser's window reads first (docs/browser-door.md, "What a
 * visit reads first"), from the person's report that the web page "took a
 * long time to load on my phone" and the task that answered it: the cards
 * before the task board, the board once per visit, and with a project focus
 * never a card it holds back.
 *
 * Rules, in every order of the steps below:
 * 1. With no focus saved, the board is asked for only once the first card is
 *    shown, or the stage without one.
 * 2. With one saved, no card of another project is ever shown, unless the
 *    computer refused the board, which alone says whose each card is.
 * 3. A visit asks for the board once, and again only after the link came back.
 * 4. Once every answer is in, the cards and the board are both there.
 *
 * Bounded check: the window's real store, focus, read executor and opening
 * screen, started as `main.tsx` starts them, over a stand-in link: with a
 * focus saved or none, a card that draws or never says it did, and any two
 * of a drop, a refused board and a change of focus from another device.
 * Not reached: all three in one visit, any of them twice, and the real socket.
 */

const FOCUSED = card({
  id: "berth",
  title: "Choose the berth",
  status: "ready",
  actions: DECIDE,
  taskId: "t-harbour",
});
/** First in the stack's order, so it is the one a window with no board would show. */
const HELD_BACK = card({
  id: "lamp",
  title: "Pick the lamp",
  status: "ready",
  actions: DECIDE,
  taskId: "t-light",
  priority: 90,
});
const CARDS: Card[] = [HELD_BACK, FOCUSED];
const BOARD = {
  seq: 1,
  at: 1_000,
  projects: [project("harbour", "HAR", "Harbour"), project("light", "LIG", "Lighthouse")],
  tasks: [
    { id: "t-harbour", projectId: "harbour" },
    { id: "t-light", projectId: "light" },
  ].map((task) => ({
    ...task,
    key: task.id,
    kind: "work",
    title: task.id,
    status: "active",
    activity: "idle",
    flags: { blocked: false, held: false, needsYou: false, ready: false },
    blockedBy: [],
    blocks: [],
    children: { total: 0, closed: 0 },
  })),
  links: [],
} as unknown as TaskBoard;

const STEPS = [
  "the cards arrive",
  "the board arrives",
  "the board is refused",
  "the card draws",
  "three seconds pass",
  "the link drops",
  "the link is back",
  "the focus changes",
] as const;
type Step = (typeof STEPS)[number];
/** What may go wrong on the way, each at most once in one visit. */
const DISTURBANCES: readonly Step[] = [
  "the board is refused",
  "the link drops",
  "the focus changes",
];
type Asked = { of: "cards" | "board"; answer: (value: unknown) => void; lose: () => void };

const lost = () => Object.assign(new Error("The connection went."), { name: LOST_ANSWER });
const mac = (linkBack: number, contact: "in-reach" | "lost" = "in-reach"): ThisMac => ({
  role: "view",
  name: "Studio",
  address: "studio.local",
  joinedAt: 0,
  contact,
  readOnly: null,
  heardAt: 1_000,
  caughtUp: 0,
  ...(linkBack > 0 ? { linkBack } : {}),
});

/** An API whose every other method answers nothing: a listener's stop, or a read still on its way. */
const unanswered = (known: Record<string, Record<string, unknown>>) =>
  new Proxy({} as Record<string, unknown>, {
    get: (_all, group: string) =>
      new Proxy(known[group] ?? {}, {
        get: (own, name: string) =>
          name in own
            ? own[name]
            : /^(on|follow)/.test(name)
              ? () => () => {}
              : () => new Promise(() => {}),
      }),
  });

/** Runs `path`, then goes on with the first step possible each time; answers what else each point allowed. */
async function visit(saved: string | null, path: readonly Step[]) {
  vi.resetModules();
  const asked: Asked[] = [];
  let boards = 0;
  let boardsAfterReturn = 0;
  const ask = (of: Asked["of"]) =>
    new Promise((resolve, reject) => {
      if (of === "board") {
        boards += 1;
        if (did.has("the link is back")) boardsAfterReturn += 1;
        if (boards === 1 && !focusNow && !canRead) early = taken.join(", ") || "the start";
      }
      asked.push({ of, answer: resolve, lose: () => reject(lost()) });
      refusals.set(asked.at(-1) as Asked, () => reject(new Error("The computer refused.")));
    });
  const refusals = new Map<Asked, () => void>();
  const did = new Set<Step>();
  const taken: Step[] = [];
  /** The steps before a board asked for too soon: failing here would read as a refused answer. */
  let early: string | null = null;
  let focusNow = saved;
  let canRead = false;
  vi.stubGlobal("window", {
    infinitary: unanswered({
      cards: { list: () => ask("cards") },
      tasks: { board: () => ask("board") },
      plugins: {
        read: (name: string) => (name === "tasks.board" ? ask("board") : new Promise(() => {})),
      },
      devices: { thisMac: async () => mac(0) },
    }),
  });
  vi.stubGlobal("document", {
    dispatchEvent: () => true,
    addEventListener: () => {},
    documentElement: {
      hasAttribute: (name: string) => name === IN_BROWSER_ATTRIBUTE,
      getAttribute: () => null,
    },
  });
  // What the store asks of the element in focus, which this window has none of.
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const { useShellStore } = await import("./store");
  const { firstReads } = await import("./firstReads");
  const { projectFocus } = await import("./projectFocus");
  const { railStore } = await import("../plugins/railStore");
  const { canBeRead, followWebOpening } = await import("./webOpening");
  const { shownEntry, stackOf } = await import("./stack");
  const state = useShellStore.getState;
  const focusOn = (id: string | null) => {
    focusNow = id;
    railStore.hydrate({ ...DEFAULT_LAYOUT, ...(id ? { focusedProjectId: id } : {}) });
  };
  const settled = async () => {
    await vi.advanceTimersByTimeAsync(60);
    canRead ||= canBeRead(state());
  };
  useShellStore.subscribe((now) => {
    canRead ||= canBeRead(now);
  });

  firstReads.start();
  projectFocus.subscribe(() => {});
  await settled();
  expect(boards, "asked for before the saved focus is known").toBe(0);
  focusOn(saved);
  state().init();
  followWebOpening();
  await settled();

  const first = (of: Asked["of"]) => asked.find((each) => each.of === of);
  const possible = (): Step[] => {
    const steps: Step[] = [];
    const down = did.has("the link drops") && !did.has("the link is back");
    if (down) steps.push("the link is back");
    if (!down && first("cards")) steps.push("the cards arrive");
    if (!down && first("board")) {
      steps.push("the board arrives", "the board is refused");
    }
    const entry = shownEntry(state());
    if (state().cardsSnapshotLoaded && entry && state().readyCardId !== entry.id && !canRead)
      steps.push("the card draws", "three seconds pass");
    if (asked.length > 0) steps.push("the link drops", "the focus changes");
    const disturbed = DISTURBANCES.filter((step) => did.has(step));
    return steps.filter(
      (step) => !DISTURBANCES.includes(step) || (disturbed.length < 2 && !disturbed.includes(step)),
    );
  };
  const take = (of: Asked["of"]) => {
    const at = asked.findIndex((each) => each.of === of);
    return asked.splice(at, 1)[0] as Asked;
  };
  const branches: Step[][] = [];
  /** Whether the focus saved now stood when the cards on screen landed. */
  let focusHeld = saved !== null;
  for (;;) {
    const next = possible();
    if (next.length === 0) break;
    const step = path[taken.length] ?? (next[0] as Step);
    if (!next.includes(step)) throw new Error(`${step} cannot follow ${taken.join(", ")}`);
    if (taken.length >= path.length)
      for (const other of next.slice(1)) branches.push([...taken, other]);
    taken.push(step);
    did.add(step);
    if (step === "the cards arrive") take("cards").answer(CARDS);
    else if (step === "the board arrives") take("board").answer(BOARD);
    else if (step === "the board is refused") refusals.get(take("board"))?.();
    else if (step === "the card draws")
      useShellStore.setState({ readyCardId: shownEntry(state())?.id ?? null });
    else if (step === "three seconds pass") {
      canRead = true;
      await vi.advanceTimersByTimeAsync(3_000);
    } else if (step === "the link drops") {
      state().applyThisMac(mac(0, "lost"));
      for (const each of asked.splice(0)) each.lose();
    } else if (step === "the link is back") state().applyThisMac(mac(1));
    else {
      const next = focusNow ? null : "harbour";
      // A focus chosen after the cards are on screen holds them once its board is in, as it always did.
      focusHeld = next !== null && !state().cardsSnapshotLoaded;
      focusOn(next);
    }
    await settled();
    expect(early, "the board was asked for before the first card, after").toBeNull();
    const shown = stackOf(state()).map((entry) => entry.id);
    if (
      focusHeld &&
      state().cardsSnapshotLoaded &&
      !did.has("the board is refused") &&
      shown.includes(HELD_BACK.id)
    )
      expect.fail(`A card the focus holds back was shown, after ${taken.join(", ")}`);
  }
  const how = `focus ${saved ?? "none"}: ${taken.join(", ")}`;
  expect(state().cardsSnapshotLoaded, how).toBe(true);
  expect(shownEntry(state()), how).toBeDefined();
  expect(canRead, how).toBe(true);
  expect(boards, how).toBeGreaterThan(0);
  if (!did.has("the board is refused"))
    expect(projectFocus.state().pills?.projects.length, how).toBe(2);
  if (did.has("the link is back")) expect(boardsAfterReturn, how).toBeGreaterThan(0);
  // A refusal is the older home's, which is asked once more for the whole board.
  else expect(boards, how).toBe(did.has("the board is refused") ? 2 : 1);
  return { branches, taken };
}

// Every visit starts the window's modules anew; its words hold no state, so they load once.
const kept = vi.hoisted(() => ({ words: undefined as object | undefined }));
vi.mock("@shared/i18n/messages.generated", async (load) => {
  kept.words ??= await load<object>();
  return kept.words;
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([null, "harbour"])(
  "a browser's window reads the cards and the board by the rules in every order, saved focus %s",
  { timeout: 120_000 },
  async (saved) => {
    const seen = new Set<Step>();
    const todo: Step[][] = [[]];
    let orders = 0;
    for (let path = todo.pop(); path; path = todo.pop()) {
      const { branches, taken } = await visit(saved, path);
      orders += 1;
      todo.push(...branches);
      for (const step of taken) seen.add(step);
      vi.clearAllTimers();
      vi.useRealTimers();
      await freeSpentMemory();
      vi.useFakeTimers();
    }
    expect([...seen].sort()).toEqual([...STEPS].sort());
    // Every order was run, not only the first of each branch: 76 with no focus, 252 with one.
    expect(orders).toBe(saved ? 252 : 76);
  },
);
