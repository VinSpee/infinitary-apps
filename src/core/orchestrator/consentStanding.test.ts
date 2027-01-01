/**
 * Outside request #2906: a crewmate that read its own consent card found "is
 * kept as your yes to" on it whatever had happened, so an unanswered, a
 * declined, a withdrawn and a taken-back card each read as a kept yes. These
 * cases ask through the crewmate's own doors - the emit's answer, the task
 * read, the card read and the message a new conversation opens with - and
 * read back what each was told (docs/delivery-rigor.md, "What the captain
 * already allowed").
 */

import { fencedSpans } from "@shared/outsideData";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { queryTasks, type TaskQueryRow } from "../tasks/taskQuery";
import { TIMELINE_CAP } from "../tasks/timelineCompaction";
import type { CardRead } from "./cardThreads";
import { mayWait } from "./routineWakes";

fakeCrewTimersEachTest();

const TITLE = "Use the Android emulator?";
const COVERS = "starting the Android emulator on this computer for this task's screen checks";
const YES = "Use the emulator";
const CONSENT = {
  id: "emulator-consent",
  title: TITLE,
  body: "<p>The screen checks need the Android emulator, which takes about 4 GB of memory.</p>",
  actions: [
    { id: "yes", label: YES, default: true },
    { id: "no", label: "Not now" },
  ],
  allows: { action: "yes", covers: COVERS },
};
/** The words the card's saved body carried before this fix, on every card already on a record. */
const OLD_STRIP = `<section class="inf-call" data-inf-call="allows"><div class="inf-call-k">${YES} is kept as your yes to</div><div class="inf-call-line" data-inf-call-line>${COVERS}</div><p class="inf-muted">It holds for the rest of this task, its review, a retry on a stronger model and any task that takes over its work. Tell the first mate to take it back.</p></section>`;

async function askedConsent(crewmates: FakeCrewmate[] = [], reader = false) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { crewmates });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Check the tablet screens",
    intent: {
      ...intentOf("check the tablet screens"),
      ...(reader ? { constraints: [{ kind: "read-only" as const }] } : {}),
    },
    ...(reader ? { shape: { kind: "research", unsafe_data_reader: true } } : {}),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  const spec = h.specs[0];
  if (!spec?.onCard) throw new Error("the crewmate has no card door");
  const answer = await spec.onCard(CONSENT);
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the consent card did not go up");
  // The captain's buttons work once the turn that showed the card ended.
  await endTurn(crewmate, taskId, "The emulator waits on your answer.");
  return { ...h, crewmate, spec, taskId, answer, cardId: card.id };
}

type Asked = Awaited<ReturnType<typeof askedConsent>>;

/** Everything the crewmate reads about its card: the task read by key and the card read. */
async function reads(h: Asked): Promise<{ row: TaskQueryRow; card: CardRead }> {
  const key = h.tasks.get(h.taskId)?.key ?? h.taskId;
  const row = (await h.spec.onQueryTasks?.({ key }))?.rows[0];
  const card = await h.spec.onReadCard?.(h.cardId);
  if (!row || !card) throw new Error("the crewmate has no read doors");
  return { row, card: JSON.parse(card) as CardRead };
}

/** What each read says of the consent, which must be one state in one owner's words. */
async function standing(h: Asked) {
  const { row, card } = await reads(h);
  const consent = row.consents?.find((entry) => entry.card === h.cardId);
  expect(card.consent).toEqual(consent);
  for (const served of [row.card, row.card_words, card.body]) {
    expect(served).toContain(COVERS);
    expect(served).not.toContain("is kept as your yes to");
    expect(served?.replaceAll("&quot;", '"')).toContain(consent?.words);
  }
  return { consent, allowed: row.allowed, row };
}

/** The captain's own click on one of the card's buttons. */
async function clicks(h: Asked, action: "yes" | "no") {
  h.supervisor.cardActions.act(h.cardId, action, "chrome");
  await tick();
}

describe("#2906: a crewmate reads where its own consent card stands", () => {
  it("says an open card waits, that nobody answered it and that it allows nothing", async () => {
    const h = await askedConsent();
    const { consent, allowed } = await standing(h);
    expect(consent).toMatchObject({ card: h.cardId, state: "waiting", by: "nobody yet" });
    expect(consent?.words).toContain("nobody has answered it");
    expect(consent?.words).toContain("allows nothing yet");
    expect(allowed).toBeUndefined();
    // The person still reads what their click would allow, on the card itself.
    const shown = h.supervisor.cards.get(h.cardId)?.body;
    expect(shown).toContain(COVERS);
    expect(shown).toContain(YES);
    expect(shown).not.toContain("is kept as your yes to");
  });

  it("answers the emit that the card still waits", async () => {
    const h = await askedConsent();
    expect(h.answer).toContain("nobody has answered it");
    expect(h.answer).toContain("allows nothing yet");
  });

  it("reads an answered yes from the yes the app kept", async () => {
    const h = await askedConsent();
    await clicks(h, "yes");
    const { consent, allowed } = await standing(h);
    expect(consent).toMatchObject({ state: "yes", by: "captain" });
    expect(allowed).toMatchObject([{ card: h.cardId, covers: COVERS }]);
    expect(consent?.words).toContain(allowed?.[0]?.words);
  });

  it("never reads the pressed button as a yes the app did not keep", async () => {
    const h = await askedConsent();
    // The card's own script pressed it, not the captain.
    h.supervisor.cardActions.act(h.cardId, "yes", "frame");
    await tick();
    const { consent, allowed } = await standing(h);
    expect(consent?.state).toBe("withdrawn");
    expect(consent?.by).toBe("crewmate");
    expect(allowed).toBeUndefined();
  });

  it("reads a no as the captain's no", async () => {
    const h = await askedConsent();
    await clicks(h, "no");
    const { consent, allowed, row } = await standing(h);
    expect(consent).toMatchObject({ state: "declined", by: "captain" });
    expect(consent?.words).toContain("Not now");
    expect(allowed).toBeUndefined();
    const ending = row.decisions?.at(-1)?.data;
    expect(ending).toMatchObject({ cardId: h.cardId, asked: "permission" });
    expect(ending).not.toHaveProperty("permission");
  });

  it("reads its own withdrawal as its own, with nobody's yes", async () => {
    const h = await askedConsent();
    await h.spec.onCloseCard?.({ cardId: h.cardId, reason: "The phone checks were enough." });
    await tick();
    const { consent, allowed, row } = await standing(h);
    expect(consent).toMatchObject({ state: "withdrawn", by: "crewmate" });
    expect(allowed).toBeUndefined();
    const ending = row.decisions?.at(-1)?.data;
    expect(ending).toMatchObject({ cardId: h.cardId, asked: "permission" });
    expect(ending).not.toHaveProperty("permission");
  });

  it("reads a yes the captain took back as taken back", async () => {
    const h = await askedConsent();
    await clicks(h, "yes");
    h.supervisor.overrides.withdrawAllowance(h.taskId, h.cardId);
    const { consent, allowed } = await standing(h);
    expect(consent).toMatchObject({ state: "taken-back", by: "captain" });
    expect(allowed).toBeUndefined();
  });

  it("still reads it as taken back once a long task folds its older lines", async () => {
    const h = await askedConsent();
    await clicks(h, "yes");
    h.supervisor.overrides.withdrawAllowance(h.taskId, h.cardId);
    for (let line = 0; line <= TIMELINE_CAP; line += 1)
      h.tasks.noteProgress(h.taskId, `Read the tablet screens again, part ${line}.`);
    expect(h.tasks.timeline(h.taskId).some((event) => event.kind === "compacted")).toBe(true);
    const { consent, allowed } = await standing(h);
    expect(consent).toMatchObject({ state: "taken-back", by: "captain" });
    expect(allowed).toBeUndefined();
  });

  it.each([
    ["waiting", undefined],
    ["declined", "no"],
  ] as const)("covers a card saved with the old words: %s", async (state, action) => {
    const h = await askedConsent();
    const card = h.supervisor.cards.get(h.cardId);
    if (!card) throw new Error("the card is gone");
    const saved = card.body.replace(
      /<section class="inf-call" data-inf-call="allows">.*?<\/section>/s,
      OLD_STRIP,
    );
    expect(saved).toContain(OLD_STRIP);
    h.supervisor.cards.reviseBody(h.cardId, saved);
    if (action) await clicks(h, action);
    expect((await standing(h)).consent?.state).toBe(state);
  });

  it("tells a wider ask on the same card apart from the yes already given on it", async () => {
    const h = await askedConsent();
    await clicks(h, "yes");
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(2));
    await endTurn(h.crewmate, h.taskId, "The emulator is starting.");
    vi.setSystemTime(Date.now() + 60_000);
    // A note under the card's id brings it back, and the note then asks for more.
    await h.spec.onCard?.({
      id: CONSENT.id,
      title: "The emulator runs",
      body: "<p>It runs.</p>",
      actions: [],
    });
    const wider = "starting the emulator and signing in to the store on it";
    await h.spec.onCard?.({ ...CONSENT, allows: { action: "yes", covers: wider } });
    const { row } = await reads(h);
    const consent = row.consents?.find((entry) => entry.card === h.cardId);
    expect(consent).toMatchObject({ state: "waiting", by: "nobody yet" });
    expect(consent?.words).toContain(wider);
    // The earlier yes still stands for what it covered, as the task's list says.
    expect(row.allowed).toMatchObject([{ card: h.cardId, covers: COVERS }]);
    expect(consent?.words).toContain(COVERS);
  });

  it.each([
    ["the yes the app keeps", false, CONSENT],
    ["an ordinary choice", true, { ...CONSENT, allows: undefined }],
  ] as const)(
    "on the close of its own open card asking for %s, the wake may wait: %s",
    async (_, waits, card) => {
      const crewmate = fakeCrewmate();
      const h = setup(crewmate);
      const { taskId } = await h.supervisor.intake.commission({
        title: "Check the tablet screens",
        intent: intentOf("check the tablet screens"),
      });
      await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
      await h.specs[0]?.onCard?.(card);
      const shown = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
      if (!shown) throw new Error("the card did not go up");
      await h.specs[0]?.onCloseCard?.({
        cardId: shown.id,
        reason: "The phone checks were enough.",
      });
      await endTurn(crewmate, taskId, "I closed the card and go on with the phone screens.");
      const wake = h.ledgerFacts.at(-1);
      expect(wake).toMatchObject({ kind: "report", withdrawn: [{ id: shown.id, title: TITLE }] });
      expect(mayWait(wake)).toBe(waits);
    },
  );

  // The captain, asked whether they hear of it while the work goes on: "Tell the first mate at once,
  // whatever still runs." A job runs through each of these turns, so a report alone would wake nobody.
  type Asker = ReturnType<typeof setup> & { crewmate: FakeCrewmate; taskId: string };
  const says = (h: Asker, words?: string) => endTurn(h.crewmate, h.taskId, words);
  const TURN_ENDS: Record<string, (h: Asker) => Promise<unknown>> = {
    "closing words": (h) => says(h, "I closed the card and go on with the phone screens."),
    "a report that names a check-back": (h) => {
      h.specs[0]?.onReport?.("I closed the card and go on.", undefined, {
        checkBack: { minutes: 30, waitingFor: "the phone screens" },
      });
      return says(h);
    },
    "no report": (h) => says(h),
    "a report while another question of its own is up": async (h) => {
      await h.specs[0]?.onCard?.({
        ...CONSENT,
        id: "size",
        title: "Which size?",
        allows: undefined,
      });
      return says(h, "I closed the card and ask about the size.");
    },
    "a failure of its provider": (h) => {
      h.crewmate.emit({ type: "turn_failed", taskId: h.taskId, error: "503 overloaded" });
      return says(h);
    },
    "an interrupt": async (h) => {
      await h.supervisor.sessions.interruptCrewmate(h.taskId, "interrupt");
      return says(h);
    },
  };
  async function closesWhileAJobRuns(card: object, end: (h: Asker) => Promise<unknown>) {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate, { hasRunningJobs: () => true });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Check the tablet screens",
      intent: intentOf("check the tablet screens"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await h.specs[0]?.onCard?.({ ...CONSENT, ...card });
    const shown = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
    if (!shown) throw new Error("the card did not go up");
    await h.specs[0]?.onCloseCard?.({ cardId: shown.id, reason: "The phone checks are enough." });
    await end({ ...h, crewmate, taskId });
    await tick();
    return { cardId: shown.id, naming: h.opWakes.filter(({ line }) => line.includes(shown.id)) };
  }

  it.each(Object.entries(TURN_ENDS))(
    "wakes the first mate at once when the turn that closed its open card ends with %s",
    async (_, end) => {
      const { cardId, naming } = await closesWhileAJobRuns({}, end);
      expect(naming).toHaveLength(1);
      expect(naming[0]?.line).toContain(
        `It withdrew its own decision ${cardId} "${TITLE}" this turn; the captain chose none of its actions.`,
      );
      expect(mayWait(naming[0]?.wake.facts)).toBe(false);
    },
  );

  it.each(Object.entries(TURN_ENDS))(
    "wakes nobody for an ordinary choice closed in a turn that ends with %s",
    async (_, end) => {
      const { naming } = await closesWhileAJobRuns({ allows: undefined }, end);
      expect(naming).toEqual([]);
    },
  );

  it("sends no second wake when a relay already named the closed card and the turn then fails", async () => {
    const { naming } = await closesWhileAJobRuns({}, async (h) => {
      await h.specs[0]?.onReport?.("I closed the card.", undefined, {
        needsFirstmate: "start the screen checks elsewhere",
      });
      h.crewmate.emit({ type: "turn_failed", taskId: h.taskId, error: "503 overloaded" });
      await says(h);
    });
    expect(naming).toHaveLength(1);
    expect(naming[0]?.line).toContain("start the screen checks elsewhere");
  });

  it("tells a new conversation that the card still waits", async () => {
    const OPUS = { provider: "anthropic-claude", id: "claude-opus-5" };
    const CODEX = { provider: "openai-codex", id: "gpt-5.6-sol" };
    const moved = fakeCrewmate({
      model: CODEX,
      sessionId: "s-moved",
      resume: { backend: "pi", sessionFile: "/tmp/s-moved.jsonl" },
    });
    const crewmate = fakeCrewmate({ model: OPUS });
    const h = setup(crewmate, {
      routedModel: OPUS,
      crewmates: [moved],
      alsoServes: ["claude"],
      bind: async (accountId, provider) =>
        provider === "openai-codex"
          ? { backend: "pi", runtime: {} as never, ...(accountId ? { accountId } : {}) }
          : { backend: "claude", accountId: accountId ?? "acct_claude" },
      movePick: () => CODEX,
    });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Check the tablet screens",
      intent: intentOf("check the tablet screens"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    await h.specs[0]?.onCard?.(CONSENT);
    const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
    await endTurn(crewmate, taskId, "I asked for the emulator and wait on the answer.");
    await h.supervisor.moves.requestMove(taskId, {
      by: "firstmate",
      model: `${CODEX.provider}/${CODEX.id}`,
    });
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));
    await h.supervisor.steer.steerCrewmate(taskId, "Go on with the phone screens meanwhile.");
    await vi.waitFor(() => expect(moved.promptCalls.length).toBeGreaterThan(0));
    const first = moved.promptCalls[0] ?? "";
    expect(first).toContain(card?.id);
    expect(first).toContain("nobody has answered it");
    expect(first).toContain(COVERS);
  });

  it("marks an unsafe data reader's words on its card and in its standing", async () => {
    const h = await askedConsent([], true);
    // A reader reads no record itself; the first mate reads its card and its task.
    const [consent] =
      queryTasks(
        h.tasks,
        { key: h.tasks.get(h.taskId)?.key ?? h.taskId },
        () => undefined,
        undefined,
        undefined,
        h.supervisor.toolHooks.taskQueryReach(),
      ).rows[0]?.consents ?? [];
    expect(consent?.state).toBe("waiting");
    const marked = fencedSpans(consent?.words ?? "").map((span) => span.words);
    expect(marked).toEqual(expect.arrayContaining([YES, COVERS]));
    const card = JSON.parse(h.supervisor.crewmateCards.readCard(h.cardId) ?? "") as CardRead;
    expect(card.consent).toEqual(consent);
    expect(card.body).not.toContain("is kept as your yes to");
  });
});
