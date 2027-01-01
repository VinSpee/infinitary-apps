import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { CREWMATE_WORDS } from "../../src/shared/crewTranscript";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskDetail } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { crewComposer, crewmateView, sentWords } from "./crewmateTab";
import { seedRepo } from "./githubStub";
import {
  bubbleWords,
  conversation,
  conversationReplies,
  conversationYou,
  mateBubble,
  yourBubble,
} from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { measured, PERF_TAG } from "./perf";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  expandDock,
  nowFrame,
  nowRow,
  nowRowGroup,
  openGroup,
  openRecord,
  recordBar,
  recordBarButton,
  recordCard,
  recordTab,
} from "./rails";
import { HELD_CREW_PROMPT_MARKER, heldCrewReport } from "./scenarios/heldCrewReport";
import { HELD_TURNS_MARKER, heldTurns } from "./scenarios/heldTurns";
import { AFTER_HANG_LINE, HANGS_ONCE_WORDS, hangsOnce } from "./scenarios/interruptFirstmate";
import {
  askForRead,
  endOneTurn,
  expectState,
  launchShortOnMemory,
  PROJECT as SHORT_PROJECT,
  seedGrokCrew,
} from "./shortOnMemory";
import { stageAtRest } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import {
  boardConfirm,
  boardEntry,
  boardMenu,
  boardTile,
  boardViewTab,
  dragTile,
  laneKeys,
  pressInBoard,
} from "./taskBoard";
import { taskTabs } from "./taskBrowser";
import { distantHome, drawnAfter, HOME, inReach, outOfReach, timesBack } from "./twoComputers";
import { PICK, RUNNING, seedTwoModels } from "./twoModels";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Message and task presses show at once (primitives/predicted-changes.md). The
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. [...] many other
 * interactions throughout the app as well."
 *
 * Two apps, each with its own data, as two computers; the second controls the
 * first mate on the first through a link this journey holds and cuts. A press
 * is made while the link carries nothing, so what the window then shows can
 * only be its own drawing.
 *
 * Promised result: a sent message, a message taken back, an interrupt and its
 * Try again, a line to a crewmate, its stop, and each change to a task stands on
 * the strip, the row, the record and the board with nothing yet at the first
 * mate's computer; once the link
 * moves both agree and each press was made once; one that was refused or never
 * made goes back with the reason. Data: one project with a tag, its backlog, an
 * idle, an interrupted and a held crewmate. Completion signal: the task's
 * own record and the last turn, read at the first mate's computer. Platform
 * prerequisites: none beyond a desktop, and a Mac for the task that waits for room. Shared resources: none.
 */

const PROJECT = "repo-harbour";
const TAG = "charts";
const WORDS = "Chart the north basin first";
const MORE = "Then sound the south basin";
const NEXT_MONTH = 30 * 24 * 60 * 60 * 1000;

type Seed = { id: string; title: string } & Pick<
  Parameters<typeof seedTask>[1],
  "status" | "startPolicy" | "gate"
>;

const planned = (id: string, title: string): Seed => ({
  id,
  title,
  status: "queued",
  startPolicy: "on-request",
});
/** Work that waits for a date, so that a queued press never starts it. */
const waiting = (id: string, title: string): Seed => ({
  ...planned(id, title),
  gate: { kind: "at-time", until: Date.now() + NEXT_MONTH },
});
const idle = (id: string, title: string): Seed => ({ id, title, status: "idle" });
const held = (id: string, title: string): Seed => planned(id, `${title} ${HELD_TURNS_MARKER}`);

async function harbour(
  seeds: readonly Seed[],
  link?: { roundTripMs: number; loss?: number },
): Promise<Awaited<ReturnType<typeof distantHome>> & { key: (id: string) => string; tag: string }> {
  const userDataDir = scratchDir("infinitary-message-task-presses-");
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, { id: PROJECT, path: repoDir, name: "harbour", key: "HAR", runsOn: null });
  const tasks = new TaskService({ db, strict: true });
  const keys = new Map(
    seeds.map((seed, index) => {
      const worktreeDir = join(userDataDir, "worktrees", seed.id);
      if (seed.status !== "queued") mkdirSync(worktreeDir, { recursive: true });
      const { key } = seedTask(tasks, {
        ...seed,
        repoId: PROJECT,
        intent: { goal: `${seed.title}.`, userWords: `${seed.title}.` },
        createdAt: Date.now() - 60_000 + index,
        ...(seed.status === "queued" ? {} : { worktreeDir }),
      });
      return [seed.id, key] as const;
    }),
  );
  db.close();
  const models = seedTwoModels(userDataDir);
  const two = await distantHome(
    () =>
      launchApp({ ...models, scenarios: [heldTurns, hangsOnce], env: { ...models.env, ...HOME } }),
    link,
  );
  // Both models at the level the seeded work runs at, so its menu lists one beside the other.
  await two.home.page.evaluate(
    async (models) => {
      for (const model of models)
        await window.infinitary.models.setSlotMembership(model, "medium", true);
    },
    [RUNNING.key, PICK.key],
  );
  await two.home.page.evaluate(async (name) => {
    const { projects } = await window.infinitary.tasks.board();
    const project = projects.find((one) => one.name === "harbour");
    if (!project) throw new Error("The seeded project is not on the board.");
    await window.infinitary.projects.tags({
      op: "add",
      projectId: project.id,
      name,
      description: "Sea charts.",
    });
  }, TAG);
  const tagId = () =>
    two.page.evaluate(
      async () =>
        (await window.infinitary.tasks.board()).projects.flatMap((one) => one.tags ?? [])[0]?.id ??
        "",
    );
  await expect.poll(tagId).not.toBe("");
  await resizeWindow(two.view.app, two.page, { width: 1440, height: 900 });
  // The rail hides the Tasks panel while it has no row to show.
  if (seeds.length > 0) await expandDock(two.page, "now");
  return Object.assign(two, { key: (id: string) => keys.get(id) as string, tag: await tagId() });
}

const detail = ({ page }: LaunchedApp, id: string): Promise<TaskDetail> =>
  page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);
const heard = ({ page }: LaunchedApp) =>
  page.evaluate(async () => {
    const turn = await window.infinitary.conversation.lastTurn();
    return { you: turn?.you, takenBack: turn?.takenBack === true };
  });

const pin = (page: Page, id: string) => nowFrame(page).locator(`[data-now-pin="${id}"]`);
const start = (page: Page, id: string) => nowFrame(page).locator(`[data-now-start="${id}"]`);
const INTERRUPT = "[data-interrupt-firstmate]";
const interrupting = `${INTERRUPT}[aria-label="${m.shellInterrupting()}"]`;
const tryAgain = (page: Page) => page.locator("[data-last-turn] [data-try-again]");
const revert = (page: Page) => page.locator("[data-last-turn-revert]");
const recordPin = (page: Page) => recordCard(page).locator("[data-record-pin]");
const recordTags = (page: Page) => recordCard(page).locator("[data-record-tags-row]");
const tagItem = (page: Page) => page.getByRole("menuitemcheckbox", { name: new RegExp(`^${TAG}`) });
const modelMenu = (page: Page) => recordCard(page).locator("[data-record-model-menu]");
const menuItem = (page: Page, id: string) => page.locator(`[data-menu-item="${id}"]`);
const switchLine = (page: Page) => recordCard(page).locator("[data-record-switch]");

/** A press in a panel's page: Chromium hands a hidden window's native click to a frame unreliably. */
async function pressInPanel(control: ReturnType<typeof pin>): Promise<void> {
  await focusOn(control);
  await control.evaluate((button) => (button as HTMLElement).click());
}

async function openTags(page: Page): Promise<void> {
  await recordTags(page).locator("[data-record-tags]").getByRole("button").click();
  await expect(tagItem(page)).toBeVisible();
}

/** From the Crewmate tab, whose strip is not the record's own, to Info. */
async function showInfo(page: Page): Promise<void> {
  await pressKey(taskTabs(page).strip.locator('[data-task-tab="info"]'), "Enter");
  await expect(modelMenu(page)).toBeVisible();
}

/** Opens the model menu at the other model, which one press then picks. */
async function openPick(page: Page): Promise<void> {
  await modelMenu(page).click();
  await pressKey(menuItem(page, "level:medium"), "ArrowRight");
  await expect(menuItem(page, `model:medium:${PICK.key}`)).toBeVisible();
}

async function openBoard(app: LaunchedApp["app"], page: Page): Promise<void> {
  await pressWindowKey(app, "b", ["meta"]);
  await expect(boardEntry(page)).toBeVisible();
}

async function boardMove(page: Page, key: string, entry: string): Promise<void> {
  await pressKey(boardTile(page, key), "Space");
  await expect(boardMenu(page, key).menu).toBeVisible();
  await focusOn(boardMenu(page, key).entry(entry));
}

/** Starts a held crewmate from the first mate's computer and shows its Crewmate tab here. */
async function underway(
  two: Awaited<ReturnType<typeof harbour>>,
  id: string,
): Promise<ReturnType<typeof crewmateView>> {
  const { home, page } = two;
  await home.page.evaluate((taskId) => window.infinitary.task.run(taskId, "start-task"), id);
  await expect
    .poll(async () => (await detail(home, id)).activity, { timeout: 60_000 })
    .toBe("running");
  await openRecord(page, two.key(id), id);
  await pressKey(recordTab(page, "crewmate"), "Enter");
  const view = crewmateView(page, id);
  await expect(view).toHaveAttribute("data-crew-state", "working");
  return view;
}

test("a message is drawn before the link carries it, and is taken back at the press", async () => {
  test.setTimeout(240_000);
  const two = await harbour([]);
  const { home, page, link } = two;
  const prompt = promptInput(page);
  try {
    await test.step("Enter puts the message on the strip marked Sending, with nothing heard yet", async () => {
      link.hold("to the home");
      await prompt.fill(WORDS);
      await prompt.press("Enter");
      await expect(bubbleWords(yourBubble(page))).toHaveText(WORDS);
      await expect(mateBubble(page)).toHaveAttribute("data-state", "sending");
      await expect(mateBubble(page)).toContainText(m.phoneCommonSendingEllipsis());
      await expect(prompt).toHaveValue("");
      // Not heard yet, so there is nothing to take back.
      await expect(revert(page)).toHaveCount(0);
      expect((await heard(home)).you).not.toBe(WORDS);
      link.release();
      await expect.poll(async () => (await heard(home)).you).toBe(WORDS);
      await expect(mateBubble(page)).toHaveAttribute("data-state", "reply", { timeout: 30_000 });
    });

    await test.step("the open conversation shows the next one once, marked Sending until it is heard", async () => {
      await yourBubble(page).click();
      await expect(conversationYou(page)).toHaveText([WORDS]);
      link.hold("to the home");
      await prompt.fill(MORE);
      await prompt.press("Enter");
      await expect(conversationYou(page)).toHaveText([WORDS, MORE]);
      const sending = conversation(page).locator('[data-state="sending"]');
      await expect(sending).toHaveText(m.phoneCommonSendingEllipsis());
      link.release();
      await expect.poll(async () => (await heard(home)).you).toBe(MORE);
      await expect(sending).toHaveCount(0);
      await expect(conversationYou(page)).toHaveText([WORDS, MORE]);
    });

    await test.step("taking it back marks it at the press, by the pointer", async () => {
      // The open conversation stands where the strip draws the last turn.
      await stageAtRest(page);
      await page.keyboard.press("Escape");
      await expect(conversation(page)).toHaveCount(0);
      await expect(mateBubble(page)).toHaveAttribute("data-state", "reply", { timeout: 30_000 });
      link.hold("to the home");
      await yourBubble(page).hover();
      await revert(page).click();
      const marked = page.locator("[data-last-turn] [data-last-turn-reverted]");
      await expect(marked).toHaveCount(1);
      await expect(revert(page)).toHaveCount(0);
      expect(await heard(home)).toEqual({ you: MORE, takenBack: false });
      link.release();
      await expect.poll(() => heard(home)).toEqual({ you: MORE, takenBack: true });
      await expect(marked).toHaveCount(1);
    });
  } finally {
    await two.close();
  }
});

test("an interrupt and its Try again are drawn before the link carries them, and one not made says so", async () => {
  test.setTimeout(240_000);
  const two = await harbour([]);
  const { home, page, link } = two;
  const prompt = promptInput(page);
  const running = () => home.page.evaluate(() => window.infinitary.conversation.state());
  const hang = async (words: string) => {
    await prompt.fill(words);
    await prompt.press("Enter");
    await expect.poll(async () => (await heard(home)).you).toBe(words);
    await expect(page.locator(INTERRUPT)).toBeVisible({ timeout: 30_000 });
  };
  try {
    await test.step("⌃C reads Interrupting at the press, and the message then waits for Try again", async () => {
      await hang(HANGS_ONCE_WORDS);
      link.hold("to the home");
      await prompt.press("Control+c");
      await expect(page.locator(interrupting)).toBeVisible();
      await expect(mateBubble(page)).toContainText(m.shellInterrupting());
      const { turn } = await running();
      expect(turn).toMatchObject({ offered: true });
      expect(turn?.stopping).toBeFalsy();
      link.release();
      await expect(mateBubble(page)).toHaveText(m.shellLastTurnInterrupted(), { timeout: 30_000 });
      await expect(page.locator(INTERRUPT)).toHaveCount(0);
    });

    await test.step("Try again on the strip reads Sending at the press, and is answered once", async () => {
      link.hold("to the home");
      await pressKey(tryAgain(page), "Enter");
      await expect(mateBubble(page)).toHaveAttribute("data-state", "sending");
      await expect(tryAgain(page)).toHaveCount(0);
      const still = await home.page.evaluate(() => window.infinitary.conversation.lastTurn());
      expect(still?.reply?.interrupted).toBe(true);
      link.release();
      await expect(mateBubble(page)).toHaveText(AFTER_HANG_LINE, { timeout: 30_000 });
    });

    await test.step("an interrupt the drop took before it arrived goes back, and the turn runs on", async () => {
      await hang(`${HANGS_ONCE_WORDS} 2`);
      const before = (await running()).turn?.id;
      link.hold("to the home");
      await page.locator(INTERRUPT).click();
      await expect(page.locator(interrupting)).toBeVisible();
      link.cut();
      link.release();
      await expect(page.getByText(m.phoneJoinUnconfirmed())).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(interrupting)).toHaveCount(0);
      await expect(page.locator(INTERRUPT)).toBeVisible();
      await inReach(page);
      const { turn } = await running();
      expect(turn?.id).toBe(before);
      expect(turn?.stopping).toBeFalsy();
    });

    await test.step("Try again in the open conversation reads Sending at the press, and says nothing twice", async () => {
      await page.locator(INTERRUPT).click();
      await expect(mateBubble(page)).toHaveText(m.shellLastTurnInterrupted(), { timeout: 30_000 });
      await yourBubble(page).click();
      const again = conversation(page).locator("[data-try-again]");
      await expect(again).toBeVisible();
      link.hold("to the home");
      await pressKey(again, "Enter");
      await expect(conversation(page).locator('[data-state="sending"]')).toHaveCount(1);
      await expect(again).toHaveCount(0);
      link.release();
      await expect(conversation(page).locator('[data-state="sending"]')).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(conversationReplies(page)).toHaveText([AFTER_HANG_LINE, AFTER_HANG_LINE], {
        timeout: 30_000,
      });
      await expect(conversationYou(page)).toHaveText([HANGS_ONCE_WORDS, `${HANGS_ONCE_WORDS} 2`]);
    });
  } finally {
    await two.close();
  }
});

test("a line to a crewmate, its stop and its model are drawn before the link carries them", async () => {
  test.setTimeout(240_000);
  const two = await harbour([held("survey", "Survey the reef")]);
  const { home, page, link } = two;
  try {
    const view = await underway(two, "survey");
    await test.step("another model waits for the running turn at the press, and Keep takes it back", async () => {
      await showInfo(page);
      await openPick(page);
      link.hold("to the home");
      await menuItem(page, `model:medium:${PICK.key}`).click();
      await expect(switchLine(page)).toHaveAttribute("data-record-switch", "waiting");
      await expect(switchLine(page).locator("[data-record-switch-line]")).toHaveText(
        m.recordSwitchWaiting({ to: PICK.name, running: RUNNING.name }),
      );
      expect((await detail(home, "survey")).modelSwitch).toBeUndefined();
      link.release();
      await expect.poll(async () => (await detail(home, "survey")).modelSwitch?.to).toBe(PICK.name);
      link.hold("to the home");
      await pressKey(recordCard(page).locator("[data-record-switch-keep]"), "Enter");
      await expect(switchLine(page)).toHaveCount(0);
      expect((await detail(home, "survey")).modelSwitch?.to).toBe(PICK.name);
      link.release();
      await expect.poll(async () => (await detail(home, "survey")).modelSwitch).toBeUndefined();
      await expect(switchLine(page)).toHaveCount(0);
    });

    await test.step("Enter puts the line in the transcript marked Sending, once", async () => {
      await pressKey(recordTab(page, "crewmate"), "Enter");
      link.hold("to the home");
      const field = crewComposer(view);
      await focusOn(field);
      await typeInto(field, WORDS);
      await page.keyboard.press("Enter");
      await expect(sentWords(view, "captain")).toHaveText([WORDS]);
      await expect(view.locator("[data-crew-sending]")).toHaveText(m.phoneCommonSendingEllipsis());
      await expect(field).toHaveValue("");
      link.release();
      await expect(view.locator("[data-crew-sending]")).toHaveCount(0);
      await expect(sentWords(view, "captain")).toHaveText([WORDS]);
      const steered = (await detail(home, "survey")).events.filter(
        (event) => event.kind === "steered",
      );
      expect(steered).toHaveLength(1);
    });

    await test.step("Stop reads as stopping at the press, and the turn then ends", async () => {
      link.hold("to the home");
      const stop = view.locator("[data-crew-stop]");
      await stop.click();
      await expect(stop).toBeDisabled();
      await expect(stop).toHaveText(CREWMATE_WORDS.stopping);
      expect((await detail(home, "survey")).activity).toBe("running");
      link.release();
      await expect
        .poll(async () =>
          (await detail(home, "survey")).events.some((event) => event.kind === "interrupted"),
        )
        .toBe(true);
    });
  } finally {
    await two.close();
  }
});

test("a task press is drawn on the row, the record and the board before the link carries it", async () => {
  test.setTimeout(240_000);
  const two = await harbour([
    planned("start", "Chart the harbour"),
    planned("pin", "Survey the reef"),
    waiting("move", "Sound the channel"),
    idle("close", "Fold the chart"),
    planned("drop", "Coil the lines"),
    { id: "resume", title: "Mend the sails", status: "interrupted" },
    planned("again", "Paint the buoy"),
  ]);
  const { home, view, page, link, key } = two;
  const own = (id: string) => detail(home, id);
  try {
    await openGroup(page, "backlog");
    await test.step("a row's pin and its Start, by the pointer and by keys", async () => {
      link.hold("to the home");
      await pressInPanel(pin(page, "pin"));
      await expect.poll(() => nowRowGroup(page, key("pin"))).toBe("pinned");
      await expect(pin(page, "pin")).toHaveAttribute("aria-pressed", "true");
      await pressKey(start(page, "start"), "Enter");
      await expect.poll(() => nowRowGroup(page, key("start"))).not.toBe("backlog");
      expect((await own("pin")).pinnedAt).toBeUndefined();
      expect((await own("start")).startAttempt).toBeUndefined();
      link.release();
      await expect.poll(async () => (await own("pin")).pinnedAt).toBeDefined();
      await expect
        .poll(async () => (await own("start")).status, { timeout: 30_000 })
        .toBe("active");
      expect(await nowRowGroup(page, key("pin"))).toBe("pinned");
      expect(await nowRowGroup(page, key("start"))).not.toBe("backlog");
    });

    await test.step("the record's pin and a tag, and the row beside it with them", async () => {
      await openRecord(page, key("move"), "move");
      await openTags(page);
      link.hold("to the home");
      await pressKey(tagItem(page), "Enter");
      await expect(tagItem(page)).toHaveAttribute("aria-checked", "true");
      await expect(recordTags(page)).toContainText(TAG);
      await page.keyboard.press("Escape");
      await recordPin(page).click();
      await expect(recordPin(page)).toHaveAttribute("data-record-pin", "pinned");
      await expect.poll(() => nowRowGroup(page, key("move"))).toBe("pinned");
      const before = await own("move");
      expect([before.tags, before.pinnedAt]).toEqual([undefined, undefined]);
      link.release();
      await expect
        .poll(async () => (await own("move")).tags)
        .toMatchObject([{ name: TAG, by: "captain" }]);
      await expect.poll(async () => (await own("move")).pinnedAt).toBeDefined();
    });

    await test.step("Continue, Close as done and Drop task end or move the record at the press", async () => {
      await openRecord(page, key("resume"), "resume");
      link.hold("to the home");
      await recordBarButton(page, "next").click();
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "starting");
      const continues = async () => (await own("resume")).moves?.["continue-task"].ok;
      expect(await continues()).toBe(true);
      link.release();
      await expect.poll(continues).toBe(false);

      await openRecord(page, key("close"), "close");
      await recordCard(page).locator("[data-record-close-done]").click();
      link.hold("to the home");
      await pressKey(recordCard(page).locator("[data-record-close-done-confirm]"), "Enter");
      await expect(recordBar(page)).toHaveCount(0);
      expect((await own("close")).status).toBe("active");
      link.release();
      await expect.poll(async () => (await own("close")).status).toBe("done");

      await openRecord(page, key("drop"), "drop");
      await recordBarButton(page, "end").click();
      link.hold("to the home");
      await recordBarButton(page, "next").click();
      await expect(nowRow(page, key("drop"))).toHaveCount(0);
      expect((await own("drop")).status).toBe("open");
      link.release();
      await expect.poll(async () => (await own("drop")).status).toBe("dropped");
    });

    await test.step("a drag queues on the board, and its menu puts it back, by keys", async () => {
      await openBoard(view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      const tile = boardTile(page, key("move"));
      await expect(tile).toHaveAttribute("data-board-lane", "backlog");
      link.hold("to the home");
      await dragTile(page, key("move"), "queued");
      await expect(tile).toHaveAttribute("data-board-lane", "queued");
      expect((await own("move")).startPolicy).toBe("on-request");
      link.release();
      await expect.poll(async () => (await own("move")).startPolicy).toBe("when-ready");
      await expect(tile).toHaveAttribute("data-board-lane", "queued");
      await boardMove(page, key("move"), "unqueue");
      link.hold("to the home");
      await page.keyboard.press("Enter");
      await expect(tile).toHaveAttribute("data-board-lane", "backlog");
      expect((await own("move")).startPolicy).toBe("when-ready");
      link.release();
      await expect.poll(async () => (await own("move")).startPolicy).toBe("on-request");
      await expect(tile).toHaveAttribute("data-board-lane", "backlog");
    });

    // Only the first mate's computer can name the task a Start again files.
    await test.step("a press only the first mate's computer can judge reads as working, and draws nothing else", async () => {
      // Nothing hangs on this task, so the drop is agreed to with nothing listed.
      const dropped = await home.page.evaluate(() =>
        window.infinitary.task.run("again", "drop-task", { parts: [], waiting: [], underway: [] }),
      );
      expect(dropped).toEqual({ ok: true });
      await expect(nowRow(page, key("again"))).toHaveCount(0);
      const search = page
        .locator('[data-side-panel="now"]')
        .getByRole("button", { name: "Search tasks" });
      await pressKey(search, "Enter");
      await nowFrame(page).locator("[data-now-query]").fill(key("again"));
      await openRecord(page, key("again"), "again");
      const again = recordBarButton(page, "next");
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "start-again");
      link.hold("to the home");
      await again.click();
      await expect(again).toHaveAttribute("aria-busy", "true");
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "start-again");
      expect((await own("again")).replacedBy).toBeFalsy();
      link.release();
      await expect.poll(async () => (await own("again")).replacedBy).toBeTruthy();
    });
  } finally {
    await two.close();
  }
});

test("Start now on a task that waits for room is drawn before the link carries it", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", "only a Mac reads a memory pressure level");
  test.setTimeout(300_000);
  const two = await distantHome(() =>
    launchShortOnMemory("infinitary-start-now-presses-", "warning", [heldCrewReport], (dir) => {
      const crew = seedGrokCrew(dir);
      return { ...crew, env: { ...crew.env, ...HOME } };
    }),
  );
  const { home, view, page, link } = two;
  const ask = (name: string) =>
    askForRead(home, `${name}: ${HELD_CREW_PROMPT_MARKER} in ${SHORT_PROJECT}`);
  const waitsForRoom = async (task: Awaited<ReturnType<typeof ask>>) => {
    await expect
      .poll(async () => (await task.detail()).queueWait?.startNow?.short, { timeout: 90_000 })
      .toBe("warning");
    return task.detail();
  };
  try {
    await resizeWindow(view.app, page, { width: 1440, height: 900 });
    const first = await ask("First");
    await expectState(first, "started");
    const second = await ask("Second");
    await waitsForRoom(second);

    await test.step("from the board's menu, by keys", async () => {
      await openBoard(view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      const tile = boardTile(page, second.key);
      await expect(tile).toHaveAttribute("data-board-lane", "queued");
      await expect(tile).not.toHaveAccessibleName(/, Starting/);
      await boardMove(page, second.key, "start");
      await page.keyboard.press("Enter");
      const asking = boardConfirm(page, second.key);
      await expect(asking.card).toHaveAttribute("data-board-confirm", "start-anyway");
      link.hold("to the home");
      await pressKey(asking.go, "Enter");
      await expect(tile).toHaveAccessibleName(/, Starting/);
      expect((await second.detail()).startAttempt).toBeUndefined();
      link.release();
      await expectState(second, "started");
    });

    const third = await ask("Third");
    const { id } = await waitsForRoom(third);
    await test.step("from the record, by the pointer", async () => {
      await openRecord(page, third.key, id);
      await recordBarButton(page, "next").click();
      link.hold("to the home");
      await recordCard(page).locator("[data-record-start-anyway-confirm]").click();
      await expect(recordBar(page)).toHaveAttribute("data-record-next", "starting");
      expect((await third.detail()).startAttempt).toBeUndefined();
      link.release();
      await expectState(third, "started");
    });
    for (const _started of [first, second, third]) await endOneTurn(home);
  } finally {
    await two.close();
  }
});

test("a message or task press that was not made goes back with the reason, and none is made twice", async () => {
  test.setTimeout(240_000);
  const two = await harbour([
    planned("tagged", "Chart the harbour"),
    planned("pin", "Survey the reef"),
    planned("away", "Sound the channel"),
  ]);
  const { page, link, key, tag } = two;
  const prompt = promptInput(page);
  try {
    await openGroup(page, "backlog");
    await test.step("a tag the project no longer has is unticked, with the first mate's words", async () => {
      await openRecord(page, key("tagged"), "tagged");
      await openTags(page);
      link.hold("from the home");
      await two.home.page.evaluate(
        (tagId) => window.infinitary.projects.tags({ op: "remove", tagId }),
        tag,
      );
      const refusal = await two.home.page.evaluate(
        async ([id, tagId]) => {
          const answer = await window.infinitary.task.tags(id, [tagId]);
          return answer.ok ? "" : answer.text;
        },
        ["tagged", tag] as const,
      );
      expect(refusal).not.toBe("");
      await tagItem(page).click();
      await expect(recordTags(page)).toContainText(TAG);
      link.release();
      await expect(recordTags(page).getByRole("alert")).toContainText(refusal);
      await expect(recordTags(page)).toContainText(m.recordTagsNone());
      expect((await detail(two.home, "tagged")).tags).toBeUndefined();
    });

    await test.step("a pin whose answer was lost stays drawn, and was made once", async () => {
      link.hold("from the home");
      await pressInPanel(pin(page, "pin"));
      await expect.poll(async () => (await detail(two.home, "pin")).pinnedAt).toBeDefined();
      const back = await timesBack(page);
      link.cut();
      link.release();
      await expect.poll(() => timesBack(page), { timeout: 30_000 }).toBeGreaterThan(back);
      await inReach(page);
      expect(await nowRowGroup(page, key("pin"))).toBe("pinned");
      await expect(page.getByText(m.phoneJoinUnconfirmed())).toHaveCount(0);
      expect(
        (await detail(two.home, "pin")).events.filter((event) => event.data?.pin === "pinned"),
      ).toHaveLength(1);
    });

    await test.step("a message the drop took before it arrived gives its words back, and is not sent later", async () => {
      link.hold("to the home");
      await prompt.fill(WORDS);
      await prompt.press("Enter");
      await expect(bubbleWords(yourBubble(page))).toHaveText(WORDS);
      link.cut();
      link.release();
      await expect(prompt).toHaveValue(WORDS, { timeout: 30_000 });
      await expect(yourBubble(page)).toHaveCount(0);
      await inReach(page);
      expect((await heard(two.home)).you).not.toBe(WORDS);
    });

    await test.step("out of reach, a press is refused where it is made and nothing lands afterwards", async () => {
      await two.without(async () => {
        await outOfReach(page);
        await pressInPanel(pin(page, "away"));
        await expect(nowRow(page, key("away")).locator("[data-now-refusal]")).toContainText(
          HOME.INFINITARY_DEVICE_NAME,
        );
        expect(await nowRowGroup(page, key("away"))).toBe("backlog");
        await prompt.press("Enter");
        await expect(prompt).toHaveValue(WORDS);
        await expect(yourBubble(page)).toHaveCount(0);
      });
      await inReach(page);
      expect((await detail(two.home, "away")).pinnedAt).toBeUndefined();
      expect((await heard(two.home)).you).not.toBe(WORDS);
    });
  } finally {
    await two.close();
  }
});

/** The approved plan's figure: each press drawn within 100 ms at 190 ms and 2% loss, by mouse and by keyboard. */
const PRESS_BUDGET_MS = 100;
const ROUNDS = 3;
const SENDING = '[data-last-turn] [data-state="sending"]';

test("a message or task press is drawn within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(600_000);
  const rounds = Array.from({ length: ROUNDS }, (_, index) => index);
  const two = await harbour(
    [
      // First, since a lane draws only its first tiles and each of these is dragged on the board.
      ...rounds.map((round) => waiting(`move-${round}`, `Sound leg ${round}`)),
      held("crew", "Survey the reef"),
      held("crew-2", "Survey the bay"),
      ...rounds.flatMap((round) => [
        planned(`start-${round}`, `Chart leg ${round}`),
        planned(`beside-${round}`, `Buoy leg ${round}`),
        planned(`begun-${round}`, `Light leg ${round}`),
        idle(`close-${round}`, `Fold leg ${round}`),
        planned(`drop-${round}`, `Coil leg ${round}`),
        { id: `resume-${round}`, title: `Mend leg ${round}`, status: "interrupted" as const },
      ]),
    ],
    { roundTripMs: 190, loss: 0.02 },
  );
  const { home, view, page, key } = two;
  const times: number[] = [];
  const time = async (
    name: string,
    root: Parameters<typeof drawnAfter>[0],
    drawn: Parameters<typeof drawnAfter>[1],
    press: () => Promise<void>,
    hears?: "press" | "release",
  ) => {
    const ms = await drawnAfter(root, drawn, press, hears);
    times.push(ms);
    test.info().annotations.push({ type: name, description: `${ms.toFixed(1)} ms` });
  };
  const shell = page.locator(":root");
  const list = nowFrame(page).locator(":root");
  const prompt = promptInput(page);
  const answered = () =>
    expect(mateBubble(page)).toHaveAttribute("data-state", "reply", { timeout: 60_000 });
  try {
    await openGroup(page, "backlog");
    for (const round of rounds) {
      const sending = { selector: SENDING };
      await prompt.fill(`${WORDS} ${round}`);
      await time("send", shell, sending, () => prompt.press("Enter"));
      await answered();
      const mark = { selector: "[data-last-turn] [data-last-turn-reverted]" };
      if (round === 0) {
        await yourBubble(page).hover();
        await time("take back by pointer", shell, mark, () => revert(page).click());
      } else if (round === 1) {
        await time(
          "take back by key",
          shell,
          { selector: "[data-last-turn-revert]", gone: true },
          () => pressKey(revert(page), "Enter"),
        );
      }
      await prompt.fill(`${MORE} ${round}`);
      await time("send again", shell, sending, () => prompt.press("Enter"));
      await answered();

      const row = (id: string, group: string) => ({
        selector: `[data-now-group="${group}"] [data-now-row="${id}"]`,
      });
      const move = `move-${round}`;
      await time("row pin", list, row(move, "pinned"), () => pressInPanel(pin(page, move)));
      const first = `start-${round}`;
      await time("row start", list, { ...row(first, "backlog"), gone: true }, () =>
        pressKey(start(page, first), "Enter"),
      );

      await openRecord(page, key(move), move);
      const unpinned = { selector: '[data-record-pin="unpinned"]' };
      await expect(recordPin(page)).toHaveAttribute("data-record-pin", "pinned");
      await time("record pin", shell, unpinned, () => recordPin(page).click());
      await openTags(page);
      await time(
        "record tag",
        shell,
        { selector: '[role="menuitemcheckbox"][aria-checked="true"]' },
        () => pressKey(tagItem(page), "Enter"),
      );
      await page.keyboard.press("Escape");

      const resume = `resume-${round}`;
      await openRecord(page, key(resume), resume);
      await time("continue", shell, { selector: '[data-record-next="starting"]' }, () =>
        recordBarButton(page, "next").click(),
      );
      const close = `close-${round}`;
      await openRecord(page, key(close), close);
      await recordCard(page).locator("[data-record-close-done]").click();
      const footer = { selector: `[data-task-record="${close}"] [data-record-footer]`, gone: true };
      await time("close as done", shell, { ...footer, gone: true }, () =>
        pressKey(recordCard(page).locator("[data-record-close-done-confirm]"), "Enter"),
      );
      const drop = `drop-${round}`;
      await openRecord(page, key(drop), drop);
      await recordBarButton(page, "end").click();
      await time(
        "drop",
        shell,
        { selector: `[data-task-record="${drop}"] [data-record-confirm]`, gone: true },
        () => recordBarButton(page, "next").click(),
      );

      await openBoard(view.app, page);
      await pressInBoard(boardViewTab(page, "board"));
      const board = boardEntry(page).locator("xpath=ancestor::html");
      const lane = (at: string) => ({
        selector: `[data-board-key="${key(move)}"][data-board-lane="${at}"]`,
      });
      await expect.poll(() => laneKeys(page, "backlog")).toContain(key(move));
      await time(
        "board drag",
        board,
        lane("queued"),
        () => dragTile(page, key(move), "queued"),
        "release",
      );
      await expect.poll(async () => (await detail(home, move)).startPolicy).toBe("when-ready");
      await boardMove(page, key(move), "unqueue");
      await time("unqueue by key", board, lane("backlog"), () => page.keyboard.press("Enter"));
      // The board stands open beside the panel, and its last press is answered as these are made.
      const beside = `beside-${round}`;
      await time("row pin beside the board", list, row(beside, "pinned"), () =>
        pressKey(pin(page, beside), "Enter"),
      );
      const begun = `begun-${round}`;
      await time("row start beside the board", list, { ...row(begun, "backlog"), gone: true }, () =>
        pressInPanel(start(page, begun)),
      );
    }

    // Last of the messages, since the first mate answers nothing else while one hangs.
    for (const round of rounds) {
      await prompt.fill(`${HANGS_ONCE_WORDS} ${round}`);
      await time("send before an interrupt", shell, { selector: SENDING }, () =>
        prompt.press("Enter"),
      );
      const button = page.locator(INTERRUPT);
      await expect(button).toBeVisible({ timeout: 60_000 });
      await time("interrupt", shell, { selector: interrupting }, () =>
        round === 1 ? prompt.press("Control+c") : button.click(),
      );
      await expect(tryAgain(page)).toBeVisible({ timeout: 60_000 });
      await time("try again", shell, { selector: SENDING }, () =>
        round === 1 ? pressKey(tryAgain(page), "Enter") : tryAgain(page).click(),
      );
      await answered();
    }

    for (const [index, id] of ["crew", "crew-2"].entries()) {
      const crew = await underway(two, id);
      await showInfo(page);
      await openPick(page);
      const line = { selector: `[data-task-record="${id}"] [data-record-switch]` };
      const pick = menuItem(page, `model:medium:${PICK.key}`);
      await time("switch model", shell, line, () =>
        index === 0 ? pick.click() : pressKey(pick, "Enter"),
      );
      await expect.poll(async () => (await detail(home, id)).modelSwitch).toBeDefined();
      const keep = recordCard(page).locator("[data-record-switch-keep]");
      await time("keep the model", shell, { ...line, gone: true }, () =>
        index === 0 ? pressKey(keep, "Enter") : keep.click(),
      );
      await pressKey(recordTab(page, "crewmate"), "Enter");
      await focusOn(crewComposer(crew));
      await typeInto(crewComposer(crew), WORDS);
      await time("steer", shell, { selector: "[data-crew-sending]" }, () =>
        page.keyboard.press("Enter"),
      );
      await expect(crew.locator("[data-crew-sending]")).toHaveCount(0);
      const stop = crew.locator("[data-crew-stop]");
      await time("stop", shell, { selector: "[data-crew-stop]:disabled" }, () =>
        index === 0 ? stop.click() : pressKey(crewComposer(crew), "Control+c"),
      );
    }
    measured("message or task press to its drawing at 190 ms and 2% loss", times, PRESS_BUDGET_MS);

    // Fast, and done: the first mate's computer has each press.
    for (const round of rounds) {
      await expect
        .poll(async () => {
          const [move, close, drop] = await Promise.all(
            ["move", "close", "drop"].map((each) => detail(home, `${each}-${round}`)),
          );
          return [
            move?.tags?.length,
            move?.pinnedAt,
            move?.startPolicy,
            close?.status,
            drop?.status,
          ];
        })
        .toEqual([1, undefined, "on-request", "done", "dropped"]);
    }
  } finally {
    await two.close();
  }
});
