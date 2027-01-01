import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FORM_RESEND_CAPTAIN_WORDS } from "../../src/core/browser/taskBrowsers";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { BACKGROUND_RETRY } from "../../src/renderer/src/personal/panelBoundaryWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { TAKE_CONTROL_LABEL } from "../../src/shared/taskBrowser";
import { seedGrokVoicePicked } from "../helpers/liveVoiceHome";
import { scratchDir } from "../helpers/scratchDirs";
import { shareService, shareViewer } from "../helpers/shareViewer";
import { panelBody } from "./frames";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { openPanelStatus } from "./panelStatus";
import { measured, PERF_TAG } from "./perf";
import { seedPersonalWorkspace } from "./personalFixtures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { nowFrame, openRecord, pressRow, recordCard, taskFact } from "./rails";
import {
  TASK_BROWSER_READY_WORDS,
  TASK_BROWSER_WATCH_MARKER,
  taskBrowserJourneys,
} from "./scenarios/taskBrowserJourneys";
import { SHOWN_ENTRY, showCard, shownCard, shownEntry, stageAtRest } from "./stack";
import { browserView, clickOnPage } from "./taskBrowser";
import {
  distantHome,
  drawnAfter,
  HOME,
  HOME_NAME,
  inReach,
  type LinkSpeed,
  outOfReach,
} from "./twoComputers";
import { focusOn, pressKey } from "./windowKeys";

/**
 * The last window presses show at once (primitives/predicted-changes.md). The
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. [...] many other
 * interactions throughout the app as well."
 *
 * Two apps, each with its own data, as two computers; the second controls the
 * first mate on the first through a link this journey holds and cuts. A press
 * is made while the link carries nothing, so what the window then shows can
 * only be its own drawing.
 *
 * Promised result: a Tasks row whose card is put aside shows that card, a
 * share switch stands at its new value and a removed note is gone, with
 * nothing yet at the first mate's computer; a press only that computer can
 * judge, in a task's browser, a panel or a call on another device, reads as
 * working and draws nothing as done; one not made says why where it was
 * pressed. Data: tasks with a card put aside, a shared card with a note, a
 * panel with background work, a crewmate's browser and a call. Completion
 * signal: the first mate's own cards, link, panel store and call, read at its
 * computer. Platform prerequisites: none beyond a desktop; the voice and the
 * share service are stand-ins. Shared resources: none.
 */

const PROJECT = "repo-harbour";
const SHARED = "Choose the survey's first harbour";
const NOTE = "Start with the north basin";
const PANEL = "phone-tally";
const PANEL_SOURCE = join(process.cwd(), "tests", "fixtures", "phone-panels", PANEL);
const legCard = (leg: string) => `Which buoy marks ${leg}?`;

type Two = Awaited<ReturnType<typeof harbour>>;

/**
 * Each of `legs` is a task whose question was put aside at the first mate's
 * computer. `voice` signs that computer in to the voice stand-in's
 * subscription, which its crew would then work on too.
 */
async function harbour(
  legs: readonly string[],
  { link, voice: calls = false }: { link?: LinkSpeed; voice?: boolean } = {},
) {
  const userDataDir = scratchDir("infinitary-last-presses-");
  const { repoDir } = seedRepo(userDataDir);
  if (calls) seedGrokVoicePicked(userDataDir);
  seedPersonalWorkspace(userDataDir, PANEL_SOURCE, PANEL);
  const db = openDatabase(userDataDir);
  const keys = new Map<string, string>();
  try {
    seedProject(db, { id: PROJECT, path: repoDir, name: "harbour", key: "HAR", runsOn: null });
    const tasks = new TaskService({ db, strict: true });
    const cards = new CardStore(db);
    const card = { meta: "crewmate", author: "crewmate", priority: 20, status: "ready" } as const;
    cards.upsert({
      ...card,
      id: "shared",
      title: SHARED,
      createdAt: Date.now(),
      body: "<p>The survey boat leaves on the morning tide.</p>",
      actions: [{ id: "north", label: "The north basin", default: true }],
    });
    legs.forEach((leg, index) => {
      const worktreeDir = join(userDataDir, "worktrees", leg);
      mkdirSync(worktreeDir, { recursive: true });
      const { key } = seedTask(tasks, {
        id: leg,
        title: `Sound ${leg}`,
        repoId: PROJECT,
        status: "idle",
        worktreeDir,
        intent: { goal: `Sound ${leg}.`, userWords: `Sound ${leg}.` },
      });
      keys.set(leg, key);
      cards.upsert({
        ...card,
        id: `card-${leg}`,
        taskId: leg,
        title: legCard(leg),
        createdAt: Date.now() + index + 1,
        minimized: true,
        body: "<p>Two buoys carry the same number.</p>",
        actions: [{ id: "red", label: "The red one", default: true }],
      });
    });
  } finally {
    db.close();
  }
  const share = await shareService();
  share.standIn.previews = true;
  const voice = new VoiceStandIn();
  const env = {
    ...HOME,
    INFINITARY_SHARE_SERVICE_URL: share.address,
    INFINITARY_LIVE_VOICE_GROK_URL: await voice.start(),
  };
  const servicesClose = () => Promise.all([share.close(), voice.stop()]);
  const two = await distantHome(
    () => launchApp({ userDataDir, withMockProvider: true, scenarios: [taskBrowserJourneys], env }),
    link,
  ).catch(async (error: unknown) => {
    await servicesClose();
    throw error;
  });
  await resizeWindow(two.view.app, two.page, { width: 1600, height: 900 });
  const { close } = two;
  return Object.assign(two, {
    share,
    key: (leg: string) => keys.get(leg) as string,
    close: async () => {
      await close();
      await servicesClose();
    },
  });
}

/** The card on screen: one the stage chose and still holds unseen until its body draws is not. */
const shownId = (id: string) =>
  `[data-card-layer] [data-card-presentation][data-card-revealed] > [data-stage-entry="shown"][data-stage-entry-id="${id}"]`;
/** Under the time after which the stage shows a card that waits as it is (`HOLD_LIMIT_MS`). */
const BEFORE_THE_HOLD_ENDS = { timeout: 2_000 };
/**
 * Once the window has the cards it asks for each put-aside one's thread, which it draws the card
 * with. The link keeps the order of what it carries, so this later read is answered after those.
 */
async function threadsRead(page: Page): Promise<void> {
  await expect(shownCard(page, SHARED)).toBeVisible();
  await page.evaluate(() => window.infinitary.cards.thread("shared"));
}
/**
 * The shown card takes the keyboard from the Tasks panel as it arrives. A row's scripted press
 * counts only while that panel holds it, so the next one waits for this.
 */
const heldByCard = (page: Page, id: string) => expect(page.locator(shownId(id))).toBeFocused();
const asideAtHome = async (two: Two, id: string) =>
  (await two.home.page.evaluate(() => window.infinitary.cards.list())).find(
    (card) => card.id === id,
  )?.minimized === true;

const sharePanel = (page: Page) => page.locator("[data-share-panel]");
const switchNamed = (name: string, on: boolean) =>
  `[data-share-panel] [role="switch"][aria-label=${JSON.stringify(name)}][aria-checked="${on}"]`;
const decisionSwitch = (page: Page) =>
  sharePanel(page).getByRole("switch", { name: m.cardShareShowDecision() });
const postSwitch = (page: Page) =>
  sharePanel(page).getByRole("switch", { name: m.cardSharePosts() });
const homeLink = (two: Two) =>
  two.home.page.evaluate(
    async () => (await window.infinitary.cardLinks.card("shared")).link?.showDecision,
  );
const homeNotes = async (two: Two) =>
  (await two.home.page.evaluate(() => window.infinitary.cardLinks.input("shared")))?.now.length;

async function openShare(page: Page): Promise<void> {
  await showCard(page, SHARED);
  await stageAtRest(page);
  await shownEntry(page)
    .locator("[data-card-share]")
    .getByRole("button", { name: m.cardShareMenu() })
    .click();
  await page.getByRole("menuitem", { name: m.cardShareOpen() }).click();
  await expect(postSwitch(page)).toBeVisible();
}
const closeShare = (page: Page) =>
  sharePanel(page).getByRole("button", { name: m.cardShareClose(), exact: true }).click();

/** Shares the card from the controlling window, and gives the address a reader opens. */
async function share(page: Page): Promise<string> {
  await openShare(page);
  await sharePanel(page).locator("[data-share-create]").click();
  const url = sharePanel(page).locator("[data-share-link-url]");
  await expect(url).toHaveText(/#[A-Za-z0-9_-]{43}$/);
  return (await url.textContent()) ?? "";
}

const notesView = (page: Page) => page.locator('[data-link-input-panel="shared"]');
const notes = (page: Page) => notesView(page).locator("[data-link-note]");
const removeNote = (page: Page) =>
  notes(page).first().getByRole("button", { name: m.cardLinkNoteRemove() });
async function openNotes(page: Page, count: number): Promise<void> {
  await shownEntry(page).locator('[data-card-link-input="shared"]').click();
  await expect(notes(page)).toHaveCount(count);
}

/**
 * A page whose crewmate finishes with it at once, so its browser stands open and nobody drives. Its
 * link leads to a second page, and its form to an answer the browser never asks for twice.
 */
async function servePage() {
  const server = createServer((request, response) => {
    const plain = request.url === "/ready";
    response.writeHead(200, { "content-type": plain ? "text/plain" : "text/html; charset=utf-8" });
    response.end(
      plain
        ? "yes"
        : `<!doctype html><title>Sign up</title><label>Name <input id="name"></label>
           <button id="send">Send</button><p>${TASK_BROWSER_READY_WORDS}</p><p id="out"></p>
           <a id="next" href="/next">Next page</a>
           <form method="post" action="/kept"><button id="keep">Keep the draft</button></form>
           <script>document.getElementById("send").onclick = () => {
             document.getElementById("out").textContent = "Thanks, " + document.getElementById("name").value;
           };</script>`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Takes the page of a browser nobody drives. */
async function takeControl(view: Locator) {
  await expect(view).toHaveAttribute("data-browser-state", "nobody", { timeout: 30_000 });
  await view.getByRole("button", { name: TAKE_CONTROL_LABEL }).click();
  await expect(view).toHaveAttribute("data-browser-state", "captain");
}

/** Has a crewmate open `url`, then shows its browser here with the person holding the page. */
async function holdBrowser(two: Two, url: string) {
  const { home, page } = two;
  const title = `${TASK_BROWSER_WATCH_MARKER}${url} as Sam`;
  await promptInput(home.page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await promptInput(home.page).press("Enter");
  const task = () =>
    home.page.evaluate(async (wanted) => {
      const row = (await window.infinitary.tasks.board()).tasks.find((one) => one.title === wanted);
      return row ? window.infinitary.tasks.detail(row.id) : null;
    }, title);
  await expect.poll(async () => (await task())?.outcome ?? "", { timeout: 90_000 }).toMatch(/\S/);
  const made = await task();
  if (!made) throw new Error("The crewmate's task is not on the board.");
  await openRecord(page, made.key, made.id);
  await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
  const view = browserView(page, made.id);
  await takeControl(view);
  return { id: made.id, view };
}
type Browser = Awaited<ReturnType<typeof holdBrowser>>;
const moveButton = ({ view }: Browser, name: string) => view.getByRole("button", { name });
const reload = (browser: Browser) => moveButton(browser, m.cardBrowserReload());
/** The address of the browser's page, as the first mate's computer has it. */
const pageAtHome = (two: Two, { id }: Browser) =>
  two.home.page.evaluate(async (task) => {
    const fact = (await window.infinitary.tasks.detail(task))?.browser;
    return fact?.state === "open" ? fact.url : null;
  }, id);
const working = ({ view }: Browser) => view.locator("[data-working]");
const openAgain = ({ view }: Browser) => view.locator("[data-browser-open-again] button");
async function openStop(page: Page, { view }: Browser) {
  await view.locator('[aria-haspopup="menu"]').click();
  return page.locator('[role="menu"] [data-menu-item="stop"]');
}

const tally = (page: Page, words: string) =>
  panelBody(page, PANEL).getByRole("button", { name: words });
const PANEL_WORKING = `[data-side-panel="${PANEL}"] [data-side-panel-running]`;

const CALL = '[data-other-call="row"]';
/** Starts a call in the first mate's own window, which the controlling one then names. */
async function callAtHome({ home, page }: Two): Promise<void> {
  await pressKey(home.page.getByRole("button", { name: m.uiCallStart() }), "Enter");
  await expect(home.page.locator("[data-call-row]")).toHaveAttribute("data-call-row", "live", {
    timeout: 30_000,
  });
  await expect(page.locator(CALL)).toContainText(HOME_NAME);
}

test("a Tasks row whose card is put aside shows that card before the link carries the press", async () => {
  test.setTimeout(240_000);
  const two = await harbour(["leg-one", "leg-two"]);
  const { page, link, key } = two;
  try {
    await test.step("the card stands in front at the press, and the first mate then holds it brought back", async () => {
      await threadsRead(page);
      link.hold("to the home");
      await pressRow(page, key("leg-one"));
      await expect(page.locator(shownId("card-leg-one"))).toBeVisible(BEFORE_THE_HOLD_ENDS);
      await expect(recordCard(page)).toHaveCount(0);
      expect(await asideAtHome(two, "card-leg-one")).toBe(true);
      link.release();
      await expect.poll(() => asideAtHome(two, "card-leg-one")).toBe(false);
      await heldByCard(page, "card-leg-one");
    });

    await test.step("a press the drop took goes back aside with the reason, and is not made later", async () => {
      link.hold("to the home");
      await pressRow(page, key("leg-two"));
      await expect(page.locator(shownId("card-leg-two"))).toBeVisible(BEFORE_THE_HOLD_ENDS);
      link.cut();
      link.release();
      await expect(shownCard(page, legCard("leg-two"))).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText(m.phoneJoinUnconfirmed())).toBeVisible();
      await inReach(page);
      expect(await asideAtHome(two, "card-leg-two")).toBe(true);
    });
  } finally {
    await two.close();
  }
});

test("a share switch and a removed note are drawn before the link carries them, and one not made goes back", async () => {
  test.setTimeout(240_000);
  const two = await harbour([]);
  const { page, link } = two;
  try {
    const url = await share(page);
    await test.step("both switches stand at their new value with nothing changed at the first mate's", async () => {
      await expect(decisionSwitch(page)).not.toBeChecked();
      await expect(postSwitch(page)).toBeChecked();
      link.hold("to the home");
      await decisionSwitch(page).click();
      await expect(decisionSwitch(page)).toBeChecked();
      await focusOn(postSwitch(page));
      await page.keyboard.press("Space");
      await expect(postSwitch(page)).not.toBeChecked();
      expect(await homeLink(two)).toBe(false);
      link.release();
      await expect.poll(() => homeLink(two)).toBe(true);
      await expect(decisionSwitch(page)).toBeChecked();
      await expect(postSwitch(page)).not.toBeChecked();
      await closeShare(page);
    });

    const reader = await shareViewer(two.share.address, url, "Ana");
    await reader.note(NOTE);
    await reader.note(`${NOTE} again`);
    await test.step("a removed note is gone at the press", async () => {
      await openNotes(page, 2);
      link.hold("to the home");
      await removeNote(page).click();
      await expect(notes(page)).toHaveCount(1);
      expect(await homeNotes(two)).toBe(2);
      link.release();
      await expect.poll(() => homeNotes(two)).toBe(1);
      await expect(notes(page)).toHaveCount(1);
    });

    await test.step("a note the share service would not remove comes back with the reason", async () => {
      two.share.standIn.removeFails = 503;
      await pressKey(removeNote(page), "Enter");
      await expect(notes(page).getByRole("alert")).toHaveText(m.cardLinkNoteRemoveFailed(), {
        timeout: 30_000,
      });
      expect(await homeNotes(two)).toBe(1);
      reader.close();
      await page.keyboard.press("Escape");
      await expect(notesView(page)).toHaveCount(0);
    });

    await test.step("a switch the first mate's computer refuses goes back with the reason", async () => {
      await openShare(page);
      await expect(decisionSwitch(page)).toBeChecked();
      await two.home.page.evaluate(async () => {
        const { link: open } = await window.infinitary.cardLinks.card("shared");
        if (open) await window.infinitary.cardLinks.end(open.id);
      });
      link.hold("to the home");
      await decisionSwitch(page).click();
      await expect(decisionSwitch(page)).not.toBeChecked();
      link.release();
      await expect(
        sharePanel(page).getByRole("alert").filter({ hasText: m.cardShareRefusedGone() }),
      ).toBeVisible();
      // The panel reads the link again as it says why; the link keeps its order, so this read is answered after that.
      await page.evaluate(() => window.infinitary.cardLinks.card("shared"));
      await expect(decisionSwitch(page)).toBeChecked();
    });
  } finally {
    await two.close();
  }
});

test("a press only the first mate's computer can judge reads as working before the link carries it", async () => {
  test.setTimeout(240_000);
  const two = await harbour([], { voice: true });
  const { page, link } = two;
  try {
    await test.step("a button inside a panel marks its panel, and its count waits for the answer", async () => {
      await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(PANEL_WORKING)).toHaveCount(0);
      link.hold("to the home");
      await pressKey(tally(page, "Add one"), "Enter");
      await expect(page.locator(PANEL_WORKING)).toBeVisible();
      await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible();
      link.release();
      await expect(panelBody(page, PANEL).getByText("Tally 1")).toBeVisible();
      await expect(page.locator(PANEL_WORKING)).toHaveCount(0);
    });

    await test.step("Try again on a panel whose work stopped reads as working", async () => {
      await pressKey(tally(page, "End work"), "Enter");
      const details = await openPanelStatus(page, PANEL);
      const again = details.getByRole("button", { name: BACKGROUND_RETRY });
      link.hold("to the home");
      await pressKey(again, "Enter");
      await expect(details).toContainText(m.uiButtonPending());
      link.release();
      await expect(page.locator(`[data-panel-status-mark="${PANEL}"]`)).toHaveCount(0, {
        timeout: 30_000,
      });
    });

    await test.step("End on another device's call reads as working, with the call still on there", async () => {
      await callAtHome(two);
      link.hold("to the home");
      await pressKey(page.locator(`${CALL} [data-call-end]`), "Enter");
      await expect(page.locator(CALL)).toHaveText(m.uiButtonPending());
      await expect(two.home.page.locator("[data-call-row]")).toHaveCount(1);
      link.release();
      await expect(page.locator(CALL)).toHaveCount(0);
      await expect(two.home.page.locator("[data-call-row]")).toHaveCount(0);
    });
  } finally {
    await two.close();
  }
});

test("Reload, Back, Forward, Close page and Open again in a task's browser read as working before the link carries them", async () => {
  test.setTimeout(240_000);
  const two = await harbour([]);
  const { page, link } = two;
  const site = await servePage();
  try {
    const browser = await holdBrowser(two, site.url);
    link.hold("to the home");
    await reload(browser).click();
    await expect(working(browser)).toBeVisible();
    link.release();
    await expect(working(browser)).toHaveCount(0);

    const next = `${site.url}next`;
    await clickOnPage(two.home.app, page, browser.id, site.url, "next");
    await expect.poll(() => pageAtHome(two, browser)).toBe(next);
    for (const [name, from, to] of [
      [m.cardBrowserBack(), next, site.url],
      [m.cardBrowserForward(), site.url, next],
    ] as const) {
      link.hold("to the home");
      await moveButton(browser, name).click();
      await expect(working(browser)).toBeVisible();
      expect(await pageAtHome(two, browser)).toBe(from);
      link.release();
      await expect.poll(() => pageAtHome(two, browser)).toBe(to);
      await expect(working(browser)).toHaveCount(0);
    }

    await test.step("a move the browser there refuses says why, and stays where it was", async () => {
      await clickOnPage(two.home.app, page, browser.id, next, "keep");
      await expect.poll(() => pageAtHome(two, browser)).toBe(`${site.url}kept`);
      await reload(browser).click();
      await expect(browser.view.getByRole("status")).toContainText([FORM_RESEND_CAPTAIN_WORDS]);
      await expect(working(browser)).toHaveCount(0);
      expect(await pageAtHome(two, browser)).toBe(`${site.url}kept`);
    });

    const stop = await openStop(page, browser);
    link.hold("to the home");
    await stop.click();
    await expect(working(browser)).toBeVisible();
    await expect(browser.view).toHaveAttribute("data-browser-state", "captain");
    link.release();
    await expect(browser.view).toHaveAttribute("data-browser-state", "stopped");

    link.hold("to the home");
    await openAgain(browser).click();
    await expect(browser.view.locator("[data-browser-open-again]")).toContainText(
      m.uiButtonPending(),
    );
    await expect(browser.view).toHaveAttribute("data-browser-state", "stopped");
    link.release();
    await takeControl(browser.view);

    await two.without(async () => {
      await outOfReach(page);
      const off = reload(browser);
      await expect(off).toHaveAccessibleName(new RegExp(HOME_NAME));
      await expect(off).toHaveAttribute("aria-disabled", "true");
      await pressKey(off, "Enter", { whileOff: true });
      await expect(working(browser)).toHaveCount(0);
    });
  } finally {
    await two.close();
    site.close();
  }
});

test("out of reach, the last presses are refused where they are made and nothing lands afterwards", async () => {
  test.setTimeout(240_000);
  const two = await harbour(["leg-one"]);
  const { page, key } = two;
  try {
    await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible({ timeout: 30_000 });
    await share(page);
    await two.without(async () => {
      await outOfReach(page);
      const refused = sharePanel(page).getByRole("alert").filter({ hasText: HOME_NAME });
      await decisionSwitch(page).click();
      await expect(refused).toHaveCount(1);
      await expect(decisionSwitch(page)).not.toBeChecked();
      await closeShare(page);
      await pressRow(page, key("leg-one"));
      await expect(shownCard(page, legCard("leg-one"))).toHaveCount(0);
      await expect(
        page.getByRole("alert").and(page.locator('[data-composer-notice="press"]')),
      ).toContainText(HOME_NAME);
      await pressKey(tally(page, "Add one"), "Enter");
      await expect(page.locator(PANEL_WORKING)).toHaveCount(0);
    });
    await inReach(page);
    await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible({ timeout: 30_000 });
    expect(await homeLink(two)).toBe(false);
    expect(await asideAtHome(two, "card-leg-one")).toBe(true);
  } finally {
    await two.close();
  }
});

/** The approved plan's figure: each press drawn within 100 ms at 190 ms and 2% loss, by mouse and by keyboard. */
const PRESS_BUDGET_MS = 100;
const ROUNDS = 3;
const DISTANT: LinkSpeed = { roundTripMs: 190, loss: 0.02 };

/** Times one press into `times`, and leaves its own figure on the test under `name`. */
const timing =
  (page: Page) =>
  async (
    times: number[],
    name: string,
    drawn: Parameters<typeof drawnAfter>[1],
    press: () => Promise<void>,
    pressed?: Parameters<typeof drawnAfter>[0],
  ) => {
    const ms = await drawnAfter(page.locator(":root"), drawn, press, "press", pressed);
    times.push(ms);
    console.log(`[press] ${name}: ${ms.toFixed(1)} ms`);
  };

test("the last presses are drawn within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(600_000);
  const rounds = Array.from({ length: ROUNDS }, (_, index) => index);
  const two = await harbour(
    rounds.map((round) => `leg-${round}`),
    { link: DISTANT, voice: true },
  );
  const { page, key } = two;
  const atPress: number[] = [];
  const asWorking: number[] = [];
  const time = timing(page);
  try {
    await threadsRead(page);
    for (const round of rounds) {
      const leg = `leg-${round}`;
      await time(
        atPress,
        "Tasks row of a card put aside",
        { selector: shownId(`card-${leg}`) },
        () => pressRow(page, key(leg)),
        nowFrame(page).locator(":root"),
      );
      await heldByCard(page, `card-${leg}`);
    }

    const url = await share(page);
    for (const round of rounds) {
      const on = round % 2 === 0;
      await expect(decisionSwitch(page)).toBeChecked({ checked: !on });
      await time(
        atPress,
        "share decision switch",
        { selector: switchNamed(m.cardShareShowDecision(), on) },
        () =>
          round === 1 ? pressKey(decisionSwitch(page), "Enter") : decisionSwitch(page).click(),
      );
      await time(
        atPress,
        "share posts switch",
        { selector: switchNamed(m.cardSharePosts(), !on) },
        () => (round === 1 ? pressKey(postSwitch(page), "Enter") : postSwitch(page).click()),
      );
    }
    await expect.poll(() => homeLink(two)).toBe(true);
    await closeShare(page);

    const reader = await shareViewer(two.share.address, url, "Ana");
    for (const round of rounds) await reader.note(`${NOTE} ${round}`);
    await openNotes(page, ROUNDS);
    for (const round of rounds) {
      const id = await notes(page).first().getAttribute("data-link-note");
      await time(
        atPress,
        "remove a note",
        { selector: `[data-link-note="${id}"]`, gone: true },
        () => (round === 1 ? pressKey(removeNote(page), "Enter") : removeNote(page).click()),
      );
    }
    await expect.poll(() => homeNotes(two)).toBe(0);
    reader.close();
    await page.keyboard.press("Escape");

    await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible({ timeout: 30_000 });
    for (const round of rounds) {
      await time(
        asWorking,
        "panel button",
        { selector: PANEL_WORKING },
        () => pressKey(tally(page, "Add one"), "Enter"),
        panelBody(page, PANEL).locator(":root"),
      );
      await expect(panelBody(page, PANEL).getByText(`Tally ${round + 1}`)).toBeVisible();
      await expect(page.locator(PANEL_WORKING)).toHaveCount(0);
    }

    for (const round of rounds) {
      await callAtHome(two);
      const end = page.locator(`${CALL} [data-call-end]`);
      await time(
        asWorking,
        "end another device's call",
        { selector: `${CALL} [aria-busy="true"]` },
        () => (round === 1 ? end.click() : pressKey(end, "Enter")),
      );
      await expect(page.locator(CALL)).toHaveCount(0);
    }

    measured("last press shown at the press, at 190 ms and 2% loss", atPress, PRESS_BUDGET_MS);
    measured("last press reading as working, at 190 ms and 2% loss", asWorking, PRESS_BUDGET_MS);
  } finally {
    await two.close();
  }
});

test("a task browser's buttons read as working within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(400_000);
  const two = await harbour([], { link: DISTANT });
  const { page } = two;
  const site = await servePage();
  const asWorking: number[] = [];
  const time = timing(page);
  try {
    const browser = await holdBrowser(two, site.url);
    const mark = { selector: `${SHOWN_ENTRY} [data-task-browser] [data-working]` };
    for (const round of Array(ROUNDS).keys()) {
      await time(asWorking, "browser reload", mark, () =>
        round === 1 ? pressKey(reload(browser), "Enter") : reload(browser).click(),
      );
      await expect(working(browser)).toHaveCount(0);
    }
    const stop = await openStop(page, browser);
    await time(asWorking, "browser stop", mark, () => stop.click());
    await expect(browser.view).toHaveAttribute("data-browser-state", "stopped");
    await time(
      asWorking,
      "browser open again",
      { selector: `${SHOWN_ENTRY} [data-browser-open-again] [aria-busy="true"]` },
      () => pressKey(openAgain(browser), "Enter"),
    );
    await expect(browser.view).not.toHaveAttribute("data-browser-state", "stopped");

    measured("browser button reading as working, at 190 ms", asWorking, PRESS_BUDGET_MS);
  } finally {
    await two.close();
    site.close();
  }
});
