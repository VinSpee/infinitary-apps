import { onStage } from "@shared/cards";
import { FIRST_CREWMATE_ANSWER, FIRST_CREWMATE_TITLE } from "@shared/firstCrewmateNote";
import { type FirstRunRecord, showsStageGreeting } from "@shared/firstRun";
import { WELCOME_NOTE, WELCOME_TITLE } from "@shared/welcome";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  crewFacts,
  FIRST_CREWMATE_CARD_ARRIVED,
  FirstRunService,
  type FirstRunStep,
  hasPriorActivity,
  presentFirstCrewmateNote,
} from "./firstRun";
import { CardDrafts } from "./orchestrator/cardDrafts";
import { CardService } from "./orchestrator/cardService";
import { CardStore } from "./storage/cardStore";
import { openInMemoryDatabase } from "./storage/db";
import { SettingsStore } from "./storage/settingsStore";
import { seedTask } from "./tasks/seedTask";
import { TaskService } from "./tasks/taskService";

const closeFixtures = new Set<() => void>();

function setup(initialOpen = true) {
  const db = openInMemoryDatabase();
  const settings = new SettingsStore(db);
  const tasks = new TaskService({ db });
  const cardStore = new CardStore(db);
  const cardDrafts = new CardDrafts(db, () => {});
  let open = initialOpen;
  let usable = !open;
  let activity = false;
  let clock = 1000;
  const steps: FirstRunStep[] = [];
  const published: string[][] = [];
  /** Each gate close the service said, with the welcome's state at that moment. */
  const closed: (string | undefined)[] = [];
  let onCardPlaced: ((card: import("@shared/cards").Card) => void) | undefined;
  const makeCards = () =>
    new CardService({
      now: () => clock,
      tasks,
      cardStore,
      syncCaptainGate: () => {},
      closeAnsweredTask: () => false,
      settleFacts: () => undefined,
      followupNotice: () => undefined,
      broadcastCrewCounts: () => {},
      broadcastEvent: () => {},
      broadcastCards: (cards) => published.push(cards.map((card) => card.id)),
      cardPlaced: (card) => onCardPlaced?.(card),
    });
  let cards = makeCards();
  const makeService = () =>
    new FirstRunService({
      settings,
      gateOpen: () => open,
      usable: () => usable,
      hasActivity: () =>
        activity ||
        hasPriorActivity({ tasks, cards: cardStore, repos: { hasProject: () => false } }),
      ...crewFacts(tasks),
      createFirstCrewmateNote: (record, welcomeCardId) =>
        presentFirstCrewmateNote(cards)(record, welcomeCardId),
      getCard: (cardId) => cards.get(cardId),
      isTypingInCard: (cardId) => cardDrafts.hasReplyDraft(cardId),
      takeDownCard: (cardId, resolution) => cards.takeDown(cardId, resolution),
      onStep: (step) => steps.push(step),
      onGateClosed: () => closed.push(settings.getFirstRun().welcomeState),
      now: () => clock,
    });
  let service = makeService();
  onCardPlaced = (card) => service.noteCardArrived(card);
  const close = () => {
    cards.dispose();
    db.close();
    closeFixtures.delete(close);
  };
  closeFixtures.add(close);
  return {
    close,
    db,
    settings,
    tasks,
    cardStore,
    cardDrafts,
    steps,
    published,
    closed,
    service: () => service,
    cards: () => cards,
    ready: () => {
      open = false;
      usable = true;
    },
    unavailable: () => {
      usable = false;
    },
    reopen: () => {
      open = true;
      usable = false;
    },
    activity: () => {
      activity = true;
    },
    tick: () => {
      clock++;
    },
    restart: () => {
      cards.dispose();
      // Mirror production startup: CardService's constructor runs before
      // homeStartEnd.ts binds onCardPlaced, then firstLaunch.begin() catches up.
      onCardPlaced = undefined;
      cards = makeCards();
      service = makeService();
      onCardPlaced = (card) => service.noteCardArrived(card);
      service.reconcileFirstCrewmateArrival([...cards.values()]);
    },
  };
}

afterEach(() => {
  for (const close of closeFixtures) close();
  vi.restoreAllMocks();
});

// Source: user feedback that the first answer hid behind the welcome (INF-9573, part stage-greeting).
describe("stage greeting", () => {
  it("persists pending on fresh gated setup, then records stage greeting without committing a welcome card", () => {
    const f = setup();
    expect(f.service().view()).toMatchObject({
      gateOpen: true,
      welcomeState: "pending",
      welcomedAt: null,
    });
    expect(f.published).toEqual([]);
    f.ready();
    const view = f.service().view();
    expect(view).toMatchObject({
      gateOpen: false,
      welcomeState: "consumed",
      greetingState: "stage",
      welcomedAt: 1000,
    });
    expect(view.welcomeCardId).toBeUndefined();
    expect(showsStageGreeting(view, false)).toBe(true);
    expect(f.published).toEqual([]);
    expect(f.cards().snapshot()).toEqual([]);
    expect(f.tasks.list()).toEqual([]);
    f.service().reconcile();
    f.reopen();
    f.service().view();
    f.ready();
    f.service().view();
    expect(f.tasks.list()).toEqual([]);
    expect(f.cardStore.listOpen()).toEqual([]);
    expect(f.settings.getFirstRun().welcomedAt).toBe(1000);
    f.close();
  });

  it("recovers pending readiness changed while closed and keeps stage greeting across restarts", () => {
    const f = setup();
    f.service().reconcile();
    f.ready();
    f.restart();
    const first = f.service().view();
    expect(first).toMatchObject({
      gateOpen: false,
      welcomeState: "consumed",
      greetingState: "stage",
      welcomedAt: 1000,
    });
    expect(showsStageGreeting(first, false)).toBe(true);
    f.restart();
    f.service().reconcile();
    expect(f.settings.getFirstRun()).toEqual(firstRunRecord(first));
    expect(f.cards().snapshot()).toEqual([]);
    f.close();
  });

  it("preserves an existing welcome card without showing the stage greeting or recreating it after dismissal", () => {
    const f = setup(false);
    let id = "";
    f.cards().addRecordedFirstmateNote(
      WELCOME_NOTE,
      (cardId) => {
        id = cardId;
        f.settings.setFirstRun({
          welcomedAt: 500,
          firstTurnAt: null,
          welcomeState: "consumed",
          welcomeCardId: cardId,
        });
      },
      { replies: false, width: "regular" },
    );
    const view = f.service().view();
    expect(view).toMatchObject({ welcomeState: "consumed", welcomeCardId: id });
    expect(view.greetingState).toBeUndefined();
    expect(showsStageGreeting(view, false)).toBe(false);
    expect(
      f
        .cards()
        .snapshot()
        .map((c) => c.title),
    ).toEqual([WELCOME_TITLE]);
    const card = f.cards().get(id);
    if (!card) throw new Error("no welcome");
    f.cards().pressNote(card);
    f.restart();
    f.service().reconcile();
    expect(f.cards().snapshot()).toEqual([]);
    expect(f.settings.getFirstRun()).toMatchObject({ welcomeState: "consumed", welcomeCardId: id });
    expect(f.settings.getFirstRun().greetingState).toBeUndefined();
    f.close();
  });

  it.each(["legacy without stamp", "legacy with stamp", "preconfigured", "prior activity"])(
    "skips %s conservatively",
    (kind) => {
      const f = setup(kind !== "preconfigured");
      if (kind.startsWith("legacy"))
        f.settings.setFirstRun({
          welcomedAt: kind === "legacy with stamp" ? 12 : null,
          firstTurnAt: null,
        });
      if (kind === "prior activity") f.activity();
      f.service().reconcile();
      f.ready();
      f.service().view();
      f.restart();
      f.service().view();
      expect(f.settings.getFirstRun().welcomeState).toBe("skipped");
      expect(f.settings.getFirstRun().greetingState).toBeUndefined();
      expect(f.cards().snapshot()).toEqual([]);
      expect(f.settings.getFirstRun().welcomedAt).toBe(kind === "legacy with stamp" ? 12 : null);
      f.close();
    },
  );

  it("keeps the stage greeting through the captain's own setup changes, which are bookkeeping, not use", () => {
    const f = setup();
    expect(f.service().view().welcomeState).toBe("pending");
    // Saving a connection, a crew slot and the Firstmate's model each leave
    // the action catalog's settled operation row on the board.
    for (const [id, title] of [
      ["saved", "custom connection saved"],
      ["slot", "custom/operator-model added to medium"],
      ["seat", "First mate model custom/operator-model"],
    ] as const)
      f.tasks.capture.fileOperation({
        id,
        title,
        outcome: title,
        tool: "app_change",
        actor: "captain",
      });
    expect(f.service().view().welcomeState).toBe("pending");
    f.ready();
    const view = f.service().view();
    expect(view).toMatchObject({
      gateOpen: false,
      welcomeState: "consumed",
      greetingState: "stage",
    });
    expect(f.cards().snapshot()).toEqual([]);
    f.close();
    // Any other row is still prior use.
    const used = setup();
    seedTask(used.tasks, {
      id: "asked",
      title: "Earlier ask",
      kind: "question",
      status: "completed",
    });
    expect(used.service().view().welcomeState).toBe("skipped");
    used.close();
  });

  it("keeps the existing diagnostic beats independent and the first-turn stamp once-only", () => {
    const f = setup();
    f.service().view();
    f.service().view();
    expect(f.steps).toEqual(["gate_shown"]);
    f.ready();
    f.service().view();
    f.service().noteCaptainTurn();
    f.service().noteCaptainTurn();
    f.reopen();
    f.service().view();
    f.ready();
    f.service().view();
    expect(f.steps).toEqual(["gate_shown", "signed_in", "first_turn", "gate_shown"]);
    f.close();
    const configured = setup(false);
    configured.service().view();
    expect(configured.steps).toEqual([]);
    configured.close();
  });

  it("a pause-closed gate cannot qualify; serving recovery can, without inference", () => {
    const f = setup();
    f.service().view();
    f.ready();
    f.unavailable();
    expect(f.service().view()).toMatchObject({
      gateOpen: false,
      welcomeState: "pending",
      welcomedAt: null,
    });
    expect(f.cards().snapshot()).toEqual([]);
    f.ready();
    expect(f.service().view()).toMatchObject({
      welcomeState: "consumed",
      greetingState: "stage",
    });
    f.close();
  });

  it("leaves pending for retry if recording stage greeting fails", () => {
    const f = setup();
    f.service().view();
    f.ready();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const set = f.settings.setFirstRun.bind(f.settings);
    vi.spyOn(f.settings, "setFirstRun").mockImplementation((record) => {
      if (record.welcomeState === "consumed") throw new Error("crash before commit");
      set(record);
    });
    expect(f.service().view()).toMatchObject({
      gateOpen: false,
      welcomeState: "pending",
      welcomedAt: null,
    });
    expect(f.cards().snapshot()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    f.restart();
    expect(f.service().view()).toMatchObject({
      welcomeState: "consumed",
      greetingState: "stage",
    });
    expect(f.cards().snapshot()).toEqual([]);
    f.close();
  });

  it("input accepted first terminally skips pending greeting; greeting first ends visibility at firstTurnAt", () => {
    const inputFirst = setup();
    inputFirst.service().view();
    inputFirst.service().noteCaptainTurn();
    inputFirst.ready();
    expect(inputFirst.service().view()).toMatchObject({
      firstTurnAt: 1000,
      welcomeState: "skipped",
      welcomedAt: null,
    });
    expect(inputFirst.settings.getFirstRun().greetingState).toBeUndefined();
    expect(inputFirst.cards().snapshot()).toEqual([]);
    inputFirst.tick();
    inputFirst.service().noteCaptainTurn();
    expect(inputFirst.settings.getFirstRun().firstTurnAt).toBe(1000);

    const greetingFirst = setup();
    greetingFirst.service().view();
    greetingFirst.ready();
    const beforeTurn = greetingFirst.service().view();
    expect(showsStageGreeting(beforeTurn, false)).toBe(true);
    greetingFirst.service().noteCaptainTurn();
    const afterTurn = greetingFirst.service().view();
    expect(afterTurn).toMatchObject({
      welcomeState: "consumed",
      greetingState: "stage",
      firstTurnAt: 1000,
    });
    expect(showsStageGreeting(afterTurn, false)).toBe(false);
    inputFirst.close();
    greetingFirst.close();
  });
});

describe("the gate's close", () => {
  // A card that waits for the first mate to answer, such as a joined
  // computer's setup card, goes up on this word: after the welcome, so the
  // card is never the use that skips it.
  it("is said once per close, after the read that commits the welcome", () => {
    const f = setup();
    f.service().view();
    expect(f.service().gateUpAsRead()).toBe(true);
    expect(f.closed).toEqual([]);
    f.ready();
    f.service().view();
    expect(f.closed).toEqual(["consumed"]);
    expect(f.service().gateUpAsRead()).toBe(false);
    f.service().view();
    expect(f.closed).toEqual(["consumed"]);
    f.reopen();
    f.service().view();
    expect(f.service().gateUpAsRead()).toBe(true);
    f.ready();
    f.service().view();
    expect(f.closed).toEqual(["consumed", "consumed"]);
  });

  it("is said at a launch's first read when the gate is already closed, and the gate reads up before it", () => {
    const f = setup(false);
    expect(f.service().gateUpAsRead()).toBe(true);
    f.service().reconcile();
    expect(f.closed).toHaveLength(1);
    expect(f.service().gateUpAsRead()).toBe(false);
  });
});

describe("crewmate state words", () => {
  it("leaves a profile without crew history to be taught, and records each word once", () => {
    const f = setup();
    expect(f.service().view()).toMatchObject({ workingWordAt: null, idleWordAt: null });
    // The welcome note's task is not a crewmate.
    f.ready();
    f.service().view();
    expect(f.service().view()).toMatchObject({ workingWordAt: null, idleWordAt: null });
    f.tick();
    expect(f.service().noteCrewWord("idle")).toMatchObject({
      workingWordAt: null,
      idleWordAt: 1001,
    });
    f.tick();
    f.service().noteCrewWord("idle");
    f.service().noteCrewWord("working");
    expect(f.settings.getFirstRun()).toMatchObject({ workingWordAt: 1002, idleWordAt: 1001 });
    f.close();
  });

  it("marks a profile that already has crew history as taught when it first reads the record", () => {
    const f = setup(false);
    seedTask(f.tasks, { id: "built-before", title: "Earlier work", status: "completed" });
    f.settings.setFirstRun({ welcomedAt: null, firstTurnAt: 5 });
    expect(f.service().view()).toMatchObject({ workingWordAt: 1000, idleWordAt: 1000 });
    f.close();
  });
});

// docs/first-launch.md, "The first crewmate's note" (INF-5532's approved plan).
describe("the first crewmate's note", () => {
  const openTitles = (f: ReturnType<typeof setup>) =>
    f
      .cards()
      .snapshot()
      .map((card) => card.title);

  it("shows the note once at a stage-greeted new person's first start", () => {
    const f = setup();
    f.service().view();
    f.ready();
    const greeted = f.service().view();
    expect(greeted).toMatchObject({
      welcomeState: "consumed",
      greetingState: "stage",
      firstCrewmateAt: null,
    });
    expect(openTitles(f)).toEqual([]);
    seedTask(f.tasks, { id: "first", title: "First work", status: "running" });
    f.tick();
    f.service().noteCrewmateStarted();
    const record = f.settings.getFirstRun();
    expect(record.firstCrewmateAt).toBe(1001);
    expect(openTitles(f)).toEqual([FIRST_CREWMATE_TITLE]);
    expect(f.cards().snapshot()[0]).toMatchObject({
      id: record.firstCrewmateNoteId,
      author: "firstmate",
      actions: [],
      width: "regular",
    });
    // The captain's choice on INF-7001's review: the note takes a reply the first mate answers.
    expect(f.cards().snapshot()[0]).not.toHaveProperty("replies");
    expect(f.tasks.capture.taskForCard(record.firstCrewmateNoteId as string)).toMatchObject({
      kind: "question",
      status: "done",
      outcome: FIRST_CREWMATE_ANSWER,
    });
    expect(f.cardStore.listOpen().map((card) => card.id)).toEqual([record.firstCrewmateNoteId]);
    // A second start, a restart, and the note put away never bring it back.
    f.cards().takeDown(record.firstCrewmateNoteId as string, "read");
    f.tick();
    f.service().noteCrewmateStarted();
    f.restart();
    f.service().view();
    f.service().noteCrewmateStarted();
    expect(openTitles(f)).toEqual([]);
    expect(f.settings.getFirstRun()).toMatchObject({
      firstCrewmateAt: 1001,
      firstCrewmateNoteId: record.firstCrewmateNoteId,
    });
    f.close();
  });

  it("puts an existing saved welcome card away when the first crewmate's note goes up", () => {
    const f = setup();
    let welcomeId = "";
    f.cards().addRecordedFirstmateNote(WELCOME_NOTE, (id) => {
      welcomeId = id;
      f.settings.setFirstRun({
        ...f.settings.getFirstRun(),
        welcomedAt: 1000,
        welcomeState: "consumed",
        welcomeCardId: id,
        firstCrewmateAt: null,
      });
    });
    expect(openTitles(f)).toEqual([WELCOME_TITLE]);
    seedTask(f.tasks, { id: "first", title: "First work", status: "running" });
    f.tick();
    f.service().noteCrewmateStarted();
    const record = f.settings.getFirstRun();
    expect(record.firstCrewmateAt).toBe(1001);
    expect(openTitles(f)).toEqual([FIRST_CREWMATE_TITLE]);
    expect(f.cards().has(welcomeId)).toBe(false);
    expect(f.cardStore.listOpen().map((card) => card.id)).toEqual([record.firstCrewmateNoteId]);
    f.close();
  });

  it("shows nothing to a profile without the greeting, or one that already had a crewmate", () => {
    const skipped = setup(false);
    expect(skipped.service().view()).toMatchObject({
      welcomeState: "skipped",
      firstCrewmateAt: null,
    });
    skipped.service().noteCrewmateStarted();
    expect(openTitles(skipped)).toEqual([]);
    expect(skipped.settings.getFirstRun()).toMatchObject({ firstCrewmateAt: 1000 });
    expect(skipped.settings.getFirstRun().firstCrewmateNoteId).toBeUndefined();
    skipped.close();

    const crewed = setup();
    crewed.service().view();
    crewed.ready();
    crewed.service().view();
    const { firstCrewmateAt: _, ...older } = crewed.settings.getFirstRun();
    crewed.settings.setFirstRun(older);
    seedTask(crewed.tasks, { id: "built-before", title: "Earlier work", status: "completed" });
    expect(crewed.service().view().firstCrewmateAt).toBe(1000);
    crewed.service().noteCrewmateStarted();
    expect(openTitles(crewed)).toEqual([]);
    crewed.close();
  });

  // Source: user feedback that the first answer hid behind a first-run card as 1 NEW (INF-9573).
  it("takes the note down with a typed resolution when its crewmate's first on-stage card arrives", () => {
    const f = setup();
    f.service().view();
    f.ready();
    f.service().view();
    seedTask(f.tasks, { id: "first", title: "First work", status: "running" });
    f.tick();
    f.service().noteCrewmateStarted("first");
    const noteId = f.settings.getFirstRun().firstCrewmateNoteId as string;
    expect(f.settings.getFirstRun().firstCrewmateTaskId).toBe("first");
    expect(openTitles(f)).toEqual([FIRST_CREWMATE_TITLE]);

    // Emitting a crewmate card holds it off stage (`awaiting: "close-out"`): the note stays until close-out.
    const emittedId = f.cards().emitCrewmateCard(
      "first",
      {
        title: "First answer",
        body: "<p>Done.</p>",
        actions: [{ id: "keep", label: "Keep", default: true }],
      },
      "worker",
    );
    expect(
      f
        .cards()
        .snapshot()
        .filter(onStage)
        .map((card) => card.title),
    ).toEqual([FIRST_CREWMATE_TITLE]);
    expect(f.cards().has(noteId)).toBe(true);

    // Close-out releases the card onto the stage: the note steps aside and the answer takes the stage.
    f.cards().closeOut({ kind: "crewmate", taskId: "first" }, "report");
    expect(openTitles(f)).toEqual(["First answer"]);
    expect(f.cards().has(noteId)).toBe(false);
    expect(f.cards().has(emittedId)).toBe(true);
    expect(f.cards().chosenAction(noteId)).toBe(FIRST_CREWMATE_CARD_ARRIVED);
    expect(f.cardStore.past(noteId)).toMatchObject({
      id: noteId,
      title: FIRST_CREWMATE_TITLE,
      ending: { how: "host-withdrawal", by: "host" },
    });
    // Once-only delivery is unchanged across a restart; firstCrewmateTaskId is cleared once decided.
    f.restart();
    f.service().noteCrewmateStarted("second");
    expect(f.settings.getFirstRun()).toMatchObject({
      firstCrewmateNoteId: noteId,
    });
    expect(f.settings.getFirstRun().firstCrewmateTaskId).toBeUndefined();
    expect(openTitles(f)).toEqual(["First answer"]);
    f.close();
  });

  it("keeps the note when the person is typing in its reply field, and leaves it for another task's card", () => {
    const f = setup();
    f.service().view();
    f.ready();
    f.service().view();
    seedTask(f.tasks, { id: "first", title: "First work", status: "running" });
    seedTask(f.tasks, { id: "other", title: "Other work", status: "running" });
    f.service().noteCrewmateStarted("first");
    const noteId = f.settings.getFirstRun().firstCrewmateNoteId as string;

    // A card from another task leaves the note in place.
    f.cards().emitCrewmateCard(
      "other",
      {
        title: "Other answer",
        body: "<p>From another task.</p>",
        actions: [],
      },
      "worker",
    );
    f.cards().closeOut({ kind: "crewmate", taskId: "other" }, "report");
    expect(f.cards().has(noteId)).toBe(true);
    expect(openTitles(f)).toContain(FIRST_CREWMATE_TITLE);
    expect(openTitles(f)).toContain("Other answer");

    // Typing in the note's reply field keeps the note when the first crewmate's card arrives.
    const note = f.cards().get(noteId);
    f.cardDrafts.change(noteId, {
      since: 0,
      ...(note?.lifecycleId ? { lifecycle: note.lifecycleId } : {}),
      words: "How long will this take?",
    });
    f.cards().emitCrewmateCard(
      "first",
      {
        title: "First answer",
        body: "<p>Done.</p>",
        actions: [],
      },
      "worker",
    );
    f.cards().closeOut({ kind: "crewmate", taskId: "first" }, "report");
    expect(f.cards().has(noteId)).toBe(true);
    expect(openTitles(f)).toContain(FIRST_CREWMATE_TITLE);
    expect(openTitles(f)).toContain("First answer");

    // Clearing the draft later and receiving a second card from that task still leaves the note in place.
    f.cardDrafts.change(noteId, {
      since: 1,
      ...(note?.lifecycleId ? { lifecycle: note.lifecycleId } : {}),
      words: "",
    });
    f.cards().emitCrewmateCard(
      "first",
      {
        title: "Second answer",
        body: "<p>More.</p>",
        actions: [],
      },
      "worker",
    );
    f.cards().closeOut({ kind: "crewmate", taskId: "first" }, "report");
    expect(f.cards().has(noteId)).toBe(true);
    f.close();
  });

  // Formal verification (bounded check over all 108 combinations of note state, arriving card task, stage state and
  // restart order, including restart while a card is held at close-out and restart after a kept first arrival).
  // Rule: when the first crewmate's note is open and that crewmate's first on-stage card arrives, the host takes the note
  // down (leaving it in past cards and keeping once-only delivery) if and only if the person is not typing in the note's
  // reply field and has not sent a reply awaiting an answer; cards held off stage, cards from other tasks, and later
  // arrivals after a kept note leave the note in place, across restarts.
  it("satisfies the note-arrival rule across all 108 combinations of state, task, stage and restart order", {
    timeout: 90_000,
  }, () => {
    const noteStates = [
      "open-typing-words",
      "open-idle",
      "open-typing-notes",
      "open-whitespace-only",
      "open-awaiting-answer",
      "already-closed",
    ] as const;
    const cardTasks = ["first-crewmate", "other-task", "no-task"] as const;
    const stageStates = ["on-stage", "awaiting-close-out"] as const;
    const restartOrders = ["none", "before-arrival", "while-held-at-close-out"] as const;
    let checked = 0;

    for (const noteState of noteStates) {
      for (const cardTask of cardTasks) {
        for (const stageState of stageStates) {
          for (const restartOrder of restartOrders) {
            const f = setup();
            f.service().view();
            f.ready();
            f.service().view();
            seedTask(f.tasks, { id: "first", title: "First work", status: "running" });
            seedTask(f.tasks, { id: "other", title: "Other work", status: "running" });
            f.service().noteCrewmateStarted("first");
            const noteId = f.settings.getFirstRun().firstCrewmateNoteId as string;
            const noteBefore = f.cards().get(noteId);
            const lifecycle = noteBefore?.lifecycleId;

            if (noteState === "open-typing-words") {
              f.cardDrafts.change(noteId, {
                since: 0,
                ...(lifecycle ? { lifecycle } : {}),
                words: "Wait a second",
              });
            } else if (noteState === "open-typing-notes") {
              f.cardDrafts.change(noteId, {
                since: 0,
                ...(lifecycle ? { lifecycle } : {}),
                notes: [
                  {
                    kind: "text",
                    key: "p0",
                    start: 0,
                    excerpt: "A crewmate works",
                    comment: "Question about this",
                    line: 1,
                  },
                ],
              });
            } else if (noteState === "open-whitespace-only") {
              f.cardDrafts.change(noteId, {
                since: 0,
                ...(lifecycle ? { lifecycle } : {}),
                words: "   \n\t ",
              });
            } else if (noteState === "open-awaiting-answer") {
              f.cards().addMessage(noteId, "captain", "Can I ask something?");
            } else if (noteState === "already-closed") {
              f.cards().takeDown(noteId, "read");
            }

            if (restartOrder === "before-arrival") f.restart();

            if (cardTask === "no-task") {
              f.cards().put({
                id: "host-card",
                author: "host",
                priority: 20,
                title: "Host notice",
                meta: "host",
                body: "<p>Notice.</p>",
                actions: [],
                status: "ready",
                createdAt: 1002,
                ...(stageState === "awaiting-close-out" ? { awaiting: "close-out" as const } : {}),
              });
              if (restartOrder === "while-held-at-close-out") f.restart();
            } else {
              const targetTask = cardTask === "first-crewmate" ? "first" : "other";
              f.cards().emitCrewmateCard(
                targetTask,
                {
                  title: "Arriving card",
                  body: "<p>Body.</p>",
                  actions: [],
                },
                "worker",
              );
              if (restartOrder === "while-held-at-close-out") {
                // Restart releases awaiting:"close-out" cards inside CardService's constructor
                // before onCardPlaced binds, then firstLaunch.begin() reconciles open cards.
                f.restart();
              } else if (stageState === "on-stage") {
                f.cards().closeOut({ kind: "crewmate", taskId: targetTask }, "report");
              }
            }

            // Restarting while a card is awaiting close-out releases it onto the stage.
            const cardReachedStage =
              stageState === "on-stage" || restartOrder === "while-held-at-close-out";
            const shouldTakeDown =
              (noteState === "open-idle" || noteState === "open-whitespace-only") &&
              cardTask === "first-crewmate" &&
              cardReachedStage;

            const expectedOpen = noteState !== "already-closed" && !shouldTakeDown;
            expect(f.cards().has(noteId)).toBe(expectedOpen);

            if (shouldTakeDown) {
              expect(f.cards().chosenAction(noteId)).toBe(FIRST_CREWMATE_CARD_ARRIVED);
              expect(f.cardStore.past(noteId)).toMatchObject({
                id: noteId,
                ending: { how: "host-withdrawal", by: "host" },
              });
            } else if (noteState !== "already-closed") {
              expect(f.cards().chosenAction(noteId)).toBeUndefined();
            }

            // After a kept first arrival (typing/awaiting-answer), even across a restart,
            // clearing the draft and receiving a later card from the same task still leaves
            // the note in place.
            const decided = cardTask === "first-crewmate" && cardReachedStage;
            if (decided && !shouldTakeDown && noteState !== "already-closed") {
              if (noteState === "open-typing-words" || noteState === "open-typing-notes") {
                f.cardDrafts.change(noteId, {
                  since: 1,
                  ...(lifecycle ? { lifecycle } : {}),
                  words: "",
                  notes: [],
                });
              }
              f.restart();
              f.cards().emitCrewmateCard(
                "first",
                {
                  title: "Later card",
                  body: "<p>Later.</p>",
                  actions: [],
                },
                "worker",
              );
              f.cards().closeOut({ kind: "crewmate", taskId: "first" }, "report");
              expect(f.cards().has(noteId)).toBe(true);
            }

            // Once-only delivery record stays intact; firstCrewmateTaskId clears once decided.
            expect(f.settings.getFirstRun()).toMatchObject({
              firstCrewmateAt: 1000,
              firstCrewmateNoteId: noteId,
            });
            expect(f.settings.getFirstRun().firstCrewmateTaskId).toBe(
              decided ? undefined : "first",
            );

            f.close();
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(108);
  });
});

describe("the first finished task (kept for a view on an older version)", () => {
  it("counts no host note or app change, then records the first answered question once", () => {
    const f = setup();
    expect(f.service().view().welcomeState).toBe("pending");
    f.ready();
    // The welcome is a host note: a completed question that answers no message.
    expect(f.service().view().welcomeState).toBe("consumed");
    f.tasks.capture.fileOperation({
      id: "theme",
      title: "Light theme",
      outcome: "ok",
      tool: "app_change",
    });
    expect(f.service().view().firstTaskDoneAt).toBeUndefined();
    f.tasks.capture.openAsk({ id: "turn-1", text: "what time is it in Tokyo?" });
    f.tick();
    expect(f.service().view().firstTaskDoneAt).toBeUndefined();
    const answer = f.tasks.capture.fileQuestion({
      id: "tokyo",
      title: "Tokyo time",
      outcome: "9 AM",
    });
    f.tasks.capture.attachAsk("turn-1", answer.id, "tool:emit_card");
    expect(f.service().view().firstTaskDoneAt).toBe(1001);
    f.tick();
    seedTask(f.tasks, { id: "later", title: "Later work", status: "queued" });
    f.tasks.close("later", { status: "done", reason: "finished", actor: "host" });
    expect(f.service().view().firstTaskDoneAt).toBe(1001);
    f.close();
  });

  it("counts done work, never dropped work, and back-fills a profile that already has it", () => {
    const f = setup(false);
    seedTask(f.tasks, { id: "dropped", title: "Gave up", status: "cancelled" });
    expect(f.service().view().firstTaskDoneAt).toBeUndefined();
    seedTask(f.tasks, { id: "built", title: "Earlier work", status: "queued" });
    f.tasks.close("built", { status: "done", reason: "finished", actor: "host" });
    f.restart();
    expect(f.service().view().firstTaskDoneAt).toBe(1000);
    f.close();
  });
});

// docs/first-launch.md, "A finished crewmate": the rule the slot's
// `thirdCrewmateDoneAt` is decided by, now read by a bounded count instead
// of composing every task (INF-2338).
describe("the third finished crewmate", () => {
  it("counts only work a crewmate started that closed done, and records the third once", () => {
    const f = setup(false);
    // Work closed before a crewmate started it was nobody's, dropped work
    // did not finish, and a question the Firstmate answered had no crewmate.
    seedTask(f.tasks, { id: "unstarted", title: "Closed before it started", status: "queued" });
    f.tasks.close("unstarted", { status: "done", reason: "finished", actor: "host" });
    seedTask(f.tasks, { id: "dropped", title: "Gave up", status: "cancelled" });
    f.tasks.capture.openAsk({ id: "turn-1", text: "what time is it in Tokyo?" });
    const answer = f.tasks.capture.fileQuestion({
      id: "tokyo",
      title: "Tokyo time",
      outcome: "9 AM",
    });
    f.tasks.capture.attachAsk("turn-1", answer.id, "tool:emit_card");
    for (const n of [1, 2]) {
      seedTask(f.tasks, { id: `crew-${n}`, title: `Finished work ${n}`, status: "completed" });
      f.tasks.close(`crew-${n}`, { status: "done", reason: "merged", actor: "captain" });
    }
    expect(f.service().view().thirdCrewmateDoneAt).toBeUndefined();
    f.tick();
    seedTask(f.tasks, { id: "crew-3", title: "Finished work 3", status: "completed" });
    f.tasks.close("crew-3", { status: "done", reason: "merged", actor: "captain" });
    expect(f.service().view().thirdCrewmateDoneAt).toBe(1001);
    f.tick();
    seedTask(f.tasks, { id: "crew-4", title: "Finished work 4", status: "completed" });
    f.tasks.close("crew-4", { status: "done", reason: "merged", actor: "captain" });
    expect(f.service().view().thirdCrewmateDoneAt).toBe(1001);
    f.close();
  });
});

function firstRunRecord(view: ReturnType<FirstRunService["view"]>) {
  const { gateOpen: _open, untouched: _untouched, ...record } = view;
  return record;
}

describe("a connection's fresh check", () => {
  it("names the connection only while the gate is open", () => {
    const db = openInMemoryDatabase();
    let open = true;
    const freshCheck = {
      accountId: "acct_1",
      label: "Operator gateway",
      models: ["operator-model"],
    };
    const service = new FirstRunService({
      settings: new SettingsStore(db),
      gateOpen: () => open,
      freshCheck: () => freshCheck,
      usable: () => !open,
      hasActivity: () => true,
      hasCrewHistory: () => false,
      hasFinishedTask: () => false,
      thirdCrewmateDone: () => false,
      createFirstCrewmateNote: () => {},
    });
    expect(service.view()).toMatchObject({ gateOpen: true, freshCheck });
    open = false;
    const closed = service.view();
    expect(closed.gateOpen).toBe(false);
    expect(closed.freshCheck).toBeUndefined();
    db.close();
  });
});

// INF-4931's plan, step 1: a home may take this computer over in place only while "nothing has been
// done here" - a saved sign-in, a project, a card or a turn each count, though the gate is still up.
describe("an untouched profile", () => {
  it("is untouched only while the gate is up and nothing was saved or done here", () => {
    const fixture = setup();
    let accounts = false;
    const service = new FirstRunService({
      settings: fixture.settings,
      gateOpen: () => true,
      usable: () => false,
      hasActivity: () =>
        hasPriorActivity({
          tasks: fixture.tasks,
          cards: fixture.cardStore,
          repos: { hasProject: () => false },
        }),
      hasConnections: () => accounts,
      ...crewFacts(fixture.tasks),
      createFirstCrewmateNote: () => {},
    });
    expect(service.view().untouched).toBe(true);
    // A saved sign-in whose subscription cannot serve leaves the gate up, but it was done here.
    accounts = true;
    expect(service.view()).toMatchObject({ gateOpen: true, firstTurnAt: null });
    expect(service.view().untouched).toBeUndefined();
    accounts = false;
    // So does a task on the board.
    seedTask(fixture.tasks, { id: "first", title: "First work", status: "queued" });
    expect(service.view().untouched).toBeUndefined();
  });
});

// Formal verification (bounded checks) for INF-9573 part stage-greeting:
// Rule 1: Across every sequence of up to 4 events from every initial profile state,
// an eligible new profile enters greetingState "stage" at most once, never creates
// a welcome card, a profile with prior activity/turn/welcome card never enters
// greetingState "stage", and the first crewmate's note is presented at most once
// and only when welcomeState is "consumed".
// Rule 2: showsStageGreeting is true if and only if view != null, !gateOpen,
// greetingState === "stage", firstTurnAt === null, and !cardUp.
describe("formal verification: stage greeting invariants (bounded)", () => {
  it("Rule 1: once-only greeting delivery, legacy preservation, and note eligibility across all sequences up to length 4", () => {
    type InitKind = "uninitialized" | "pending" | "skipped" | "legacy-welcome" | "already-stage";
    type Event = "gate-open" | "usable" | "activity" | "turn" | "crewmate";
    const initKinds: InitKind[] = [
      "uninitialized",
      "pending",
      "skipped",
      "legacy-welcome",
      "already-stage",
    ];
    const events: Event[] = ["gate-open", "usable", "activity", "turn", "crewmate"];

    const initialRecord = (kind: InitKind): FirstRunRecord => {
      switch (kind) {
        case "uninitialized":
          return { welcomedAt: null, firstTurnAt: null, welcomeState: "uninitialized" };
        case "pending":
          return { welcomedAt: null, firstTurnAt: null, welcomeState: "pending" };
        case "skipped":
          return { welcomedAt: null, firstTurnAt: null, welcomeState: "skipped" };
        case "legacy-welcome":
          return {
            welcomedAt: 50,
            firstTurnAt: null,
            welcomeState: "consumed",
            welcomeCardId: "card-legacy",
          };
        case "already-stage":
          return {
            welcomedAt: 50,
            firstTurnAt: null,
            welcomeState: "consumed",
            greetingState: "stage",
          };
      }
    };

    const sequences: Event[][] = [[]];
    for (let len = 1; len <= 4; len++) {
      const prev = sequences.filter((s) => s.length === len - 1);
      for (const prefix of prev) {
        for (const ev of events) sequences.push([...prefix, ev]);
      }
    }

    let checked = 0;
    for (const kind of initKinds) {
      for (const seq of sequences) {
        checked++;
        let record = initialRecord(kind);
        let gateOpen = kind === "uninitialized" || kind === "pending";
        let usable = !gateOpen;
        let hasActivity = false;
        let clock = 100;
        let noteCreations = 0;
        let stageEntries = 0;
        let disqualifiedBeforeGreeting = false;
        let sawWelcomedAt: number | null = record.welcomedAt;

        const service = new FirstRunService({
          settings: {
            getFirstRun: () => record,
            setFirstRun: (next) => {
              if (record.greetingState !== "stage" && next.greetingState === "stage") {
                stageEntries++;
              }
              record = next;
            },
          },
          gateOpen: () => gateOpen,
          usable: () => usable,
          hasActivity: () => hasActivity,
          hasCrewHistory: () => false,
          hasFinishedTask: () => false,
          thirdCrewmateDone: () => false,
          createFirstCrewmateNote: (stamp) => {
            noteCreations++;
            stamp(`note-${noteCreations}`);
          },
          now: () => ++clock,
        });

        for (const ev of seq) {
          switch (ev) {
            case "gate-open":
              gateOpen = true;
              usable = false;
              service.reconcile();
              break;
            case "usable":
              gateOpen = false;
              usable = true;
              service.reconcile();
              break;
            case "activity":
              if (record.greetingState !== "stage") disqualifiedBeforeGreeting = true;
              hasActivity = true;
              service.reconcile();
              break;
            case "turn":
              if (record.greetingState !== "stage") disqualifiedBeforeGreeting = true;
              service.noteCaptainTurn();
              break;
            case "crewmate":
              service.noteCrewmateStarted();
              break;
          }
          if (sawWelcomedAt !== null) {
            expect(record.welcomedAt).toBe(sawWelcomedAt);
          } else if (record.welcomedAt !== null) {
            sawWelcomedAt = record.welcomedAt;
          }
        }

        // Never enters stage greeting more than once.
        expect(stageEntries).toBeLessThanOrEqual(1);
        // Skipped, legacy-welcome, or profiles with activity/turn before greeting never enter stage greeting.
        if (kind === "skipped" || kind === "legacy-welcome" || disqualifiedBeforeGreeting) {
          expect(record.greetingState).toBeUndefined();
          expect(stageEntries).toBe(0);
        }
        // Legacy welcome retains its welcomeCardId.
        if (kind === "legacy-welcome") {
          expect(record.welcomeCardId).toBe("card-legacy");
        }
        // New profiles never get a welcomeCardId.
        if (kind !== "legacy-welcome") {
          expect(record.welcomeCardId).toBeUndefined();
        }
        // First crewmate note is created at most once, and never for skipped profiles.
        expect(noteCreations).toBeLessThanOrEqual(1);
        if (record.welcomeState !== "consumed") {
          expect(noteCreations).toBe(0);
        }
      }
    }
    expect(checked).toBe(5 * (1 + 5 + 25 + 125 + 625));
  });

  it("Rule 2: showsStageGreeting holds iff view is present, gate is closed, greetingState is stage, firstTurnAt is null, and no card is up", () => {
    type Case = [Parameters<typeof showsStageGreeting>[0], boolean, boolean];
    const cases: Case[] = [
      [null, false, false],
      [null, true, false],
      [undefined, false, false],
      [undefined, true, false],
      [{ gateOpen: false, greetingState: "stage", firstTurnAt: null }, false, true],
      [{ gateOpen: false, greetingState: "stage", firstTurnAt: null }, true, false],
      [{ gateOpen: false, greetingState: "stage", firstTurnAt: 1000 }, false, false],
      [{ gateOpen: false, greetingState: "stage", firstTurnAt: 1000 }, true, false],
      [{ gateOpen: false, greetingState: undefined, firstTurnAt: null }, false, false],
      [{ gateOpen: false, greetingState: undefined, firstTurnAt: null }, true, false],
      [{ gateOpen: false, greetingState: undefined, firstTurnAt: 1000 }, false, false],
      [{ gateOpen: false, greetingState: undefined, firstTurnAt: 1000 }, true, false],
      [{ gateOpen: true, greetingState: "stage", firstTurnAt: null }, false, false],
      [{ gateOpen: true, greetingState: "stage", firstTurnAt: null }, true, false],
      [{ gateOpen: true, greetingState: "stage", firstTurnAt: 1000 }, false, false],
      [{ gateOpen: true, greetingState: "stage", firstTurnAt: 1000 }, true, false],
      [{ gateOpen: true, greetingState: undefined, firstTurnAt: null }, false, false],
      [{ gateOpen: true, greetingState: undefined, firstTurnAt: null }, true, false],
      [{ gateOpen: true, greetingState: undefined, firstTurnAt: 1000 }, false, false],
      [{ gateOpen: true, greetingState: undefined, firstTurnAt: 1000 }, true, false],
    ];
    for (const [view, cardUp, expected] of cases) {
      expect(showsStageGreeting(view, cardUp)).toBe(expected);
    }
    expect(cases).toHaveLength(20);
  });
});
