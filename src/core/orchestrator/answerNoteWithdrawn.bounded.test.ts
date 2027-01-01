import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import { setup as cardSetup } from "../../../tests/helpers/cardServiceHarness";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

/**
 * The rule, from INF-1879 and the report on INF-23461: a saved answer waits
 * for the captain until they mark it Done or its crewmate takes it back. One
 * they only put away or read still waits, after a restart and after its
 * crewmate left, and so does an answer still up under a newer card its
 * crewmate took back.
 *
 * A bounded check: every way below the task's newest crewmate card stands or
 * ended, for each kind that card can be, over each kind of older card, before
 * and after a restart, on the real card service, with the expected answer
 * worked out from the rule.
 */
const KINDS = ["answer", "note", "decision"] as const;
type Kind = (typeof KINDS)[number];

/** How the newest card stands. A legacy row was saved before rows kept how they ended. */
const STANDS = ["up", "put away", "read", "withdrawn", "duplicate"] as const;
type Stand = (typeof STANDS)[number];
const OLDER = [
  "nothing",
  "an answer up",
  "an answer put away",
  "an answer read",
  "a note up",
  "a decision up",
] as const;
type Older = (typeof OLDER)[number];

function* cases() {
  for (const kind of KINDS)
    for (const stand of STANDS)
      for (const legacy of stand === "up" || stand === "put away" ? [false] : [false, true])
        for (const older of OLDER) yield { kind, stand, legacy, older };
}

/** Which card the rule says waits for Done: the newest one, the older one, or none. */
function waits(c: { kind: Kind; stand: Stand; older: Older }): "newest" | "older" | undefined {
  const takenBack = c.stand === "withdrawn" || c.stand === "duplicate";
  if (!takenBack) return c.kind === "answer" ? "newest" : undefined;
  return c.older === "an answer up" || c.older === "an answer put away" ? "older" : undefined;
}

function cardOf(id: string, taskId: string, kind: Kind, createdAt: number): Card {
  return {
    id,
    taskId,
    author: "crewmate",
    title: "The launch window is ready",
    body: "<p>The launch window opens Tuesday.</p>",
    lifecycleId: `lifecycle-${id}`,
    offerId: `offer-${id}`,
    meta: "crew",
    status: "ready",
    priority: 10,
    createdAt,
    actions: kind === "decision" ? [{ id: "go", label: "Go ahead" }] : [],
    ...(kind === "answer" ? { answering: true } : {}),
  };
}

describe("a saved answer waits until it is Done or taken back", () => {
  it("names the answer that waits for every newest card, ending and older card, before and after a restart", () => {
    const { db, tasks, cardStore, make } = cardSetup();
    const all = [...cases()].map((c, n) => ({ ...c, taskId: `t${n}` }));
    for (const { taskId, kind, older } of all) {
      seedTask(tasks, {
        id: taskId,
        title: "Explain the launch window",
        status: "idle",
        shape: { kind: "research", deliverable: "answer" },
      });
      if (older !== "nothing") {
        const olderKind = KINDS.find((entry) => older.split(" ")[1] === entry) as Kind;
        cardStore.upsert(cardOf(`card-${taskId}-older`, taskId, olderKind, 1));
      }
      cardStore.upsert(cardOf(`card-${taskId}-newest`, taskId, kind, 2));
    }
    const cards = make();
    const end = (id: string, taskId: string, stand: Stand | "left") => {
      const card = cards.get(id) as Card;
      if (stand === "put away") cards.dismiss(card);
      if (stand === "read")
        cardStore.resolve(id, "close", undefined, { how: "note-read", by: "captain" });
      if (stand === "withdrawn") cards.close(id, { kind: "crewmate", taskId }, "The task moved on");
      if (stand === "duplicate")
        cards.flagDuplicate({ cardId: id, duplicateOf: `card-${taskId}-first`, note: "same" });
    };
    for (const { taskId, stand, legacy, older } of all) {
      if (older === "an answer put away") end(`card-${taskId}-older`, taskId, "put away");
      if (older === "an answer read") end(`card-${taskId}-older`, taskId, "read");
      if (stand === "duplicate")
        cardStore.upsert({ ...cardOf(`card-${taskId}-first`, taskId, "note", 0), author: "host" });
      end(`card-${taskId}-newest`, taskId, stand);
      if (legacy)
        db.prepare("UPDATE cards SET resolved_how = NULL, resolved_by = NULL WHERE id = ?").run(
          `card-${taskId}-newest`,
        );
    }
    const expected = all.map((c) => {
      const which = waits(c);
      return { ...c, waits: which && `card-${c.taskId}-${which}` };
    });
    const read = (service: typeof cards) =>
      all.map((c) => ({ ...c, waits: service.answerNoteForTask(c.taskId)?.id }));
    expect(all).toHaveLength(KINDS.length * (2 + 3 * 2) * OLDER.length);
    expect(read(cards)).toEqual(expected);
    expect(read(make())).toEqual(expected);
  });
});

// The reported case (INF-23461): the withdrawn note's gate stayed up, so the
// first mate's close was refused with "it still waits on the captain's decision".
describe("a task whose crewmate withdrew its answer", () => {
  async function answered() {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Reproduce the stuck sync",
      intent: { ...intentOf("does it reproduce?"), constraints: [{ kind: "read-only" }] },
    });
    await tick();
    await h.specs[0]?.onCard?.({
      title: "The stuck sync reproduces",
      body: "<p>It stops after sleep.</p>",
      actions: [],
      answering: true,
    });
    h.specs[0]?.onReport?.("The stuck sync reproduces.", undefined, { finished: true });
    await endTurn(crewmate, taskId);
    // The gate goes up with the host's regular sweep, as in the app.
    await h.supervisor.watch.sweepGates(Date.now());
    const note = h.supervisor.cards.answerNoteForTask(taskId) as Card;
    const waiting = {
      kind: "captain",
      ref: note.id,
      reason: "Read the answer or mark Done",
    } as const;
    expect(h.tasks.get(taskId)?.gate).toMatchObject(waiting);
    const close = () => h.supervisor.settling.done.close(taskId, { why: "answered" });
    expect(await close()).toMatchObject({ ok: false });
    const withdraw = () =>
      h.specs[0]?.onCloseCard?.({ cardId: note.id, reason: "Another task has the answer." });
    return { ...h, taskId, note, waiting, close, withdraw };
  }

  it("waits on the captain no longer, and the first mate can close it", async () => {
    const h = await answered();
    await h.withdraw();
    await tick();
    expect(h.tasks.get(h.taskId)?.gate ?? null).toBeNull();
    expect(await h.close()).toMatchObject({ ok: true });
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "done", closedReason: "answered" });
  });

  it("clears by itself when an earlier version left it waiting", async () => {
    const h = await answered();
    await h.withdraw();
    await tick();
    h.tasks.placement.setGate(h.taskId, h.waiting);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.tasks.get(h.taskId)?.gate ?? null).toBeNull();
    expect(await h.close()).toMatchObject({ ok: true });
  });

  it("still waits when the captain only put the answer away", async () => {
    const h = await answered();
    h.supervisor.cards.dismiss(h.note);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.tasks.get(h.taskId)?.gate).toMatchObject(h.waiting);
    expect(await h.close()).toMatchObject({
      ok: false,
      text: expect.stringContaining("it still waits on the captain's decision"),
    });
  });
});
