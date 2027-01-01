import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import type { CardAction } from "../../src/shared/cards";
import * as m from "../../src/shared/i18n/messages.generated";
import { chromiumLaunchOptions } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { dropDoorConnections, pairTab } from "./pairedBrowser";
import { dropFiles, pastePictures, promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  CREW,
  HARBOUR,
  REVISE_PROMPT,
  REVISED_BODY,
  WITHDRAW_PROMPT,
  waitingChoice,
} from "./scenarios/waitingChoice";
import { settingsSection } from "./settings";
import {
  cardLeave,
  cardReply,
  clickInBody,
  expectCardSeen,
  expectEndedCard,
  noteDone,
  showCard,
  shownCard,
  shownEntry,
} from "./stack";
import { focusOn, pressKey, pressWindowKey, runFromSearch, untilFocused } from "./windowKeys";

/**
 * Undo for 4 seconds after a press on a card (outside issue #2904, "take
 * back a press made by mistake on a card", and its approved plan;
 * primitives/predicted-changes.md, "The wait before a send").
 *
 * Real: the window, its keys, the card's page, the change door, the quit and
 * the first mate's record. The stand-in supplies only the first mate's words
 * that revise or withdraw a card. What was sent is read from the record
 * alone, never from the window's own drawing. When the wait ends in every
 * order is src/renderer/src/app/pressLedger.bounded.test.ts's.
 */

const GO = "Take the east harbour";
const NOTE = "The tide tables are in";
const FUEL = "The survey boat is fuelled";
const SETTINGS = "Connect the harbour calendar";
const OPEN = "Open Settings";
const DROP = "Drop the winter survey";
const DISCARD = "Drop it";
const WORDS = "Only if the crane is free";

/** A page that counts from its first drawing, so one drawn again starts over. */
const COUNTING_BODY = `<p>The east harbour has room on Friday; the west one is full.</p>
  <fieldset><legend>Which crane?</legend><label><input type="radio" name="crane" value="big"> Big</label>
  <label><input type="radio" name="crane" value="small"> Small</label></fieldset>
  <button id="tick" type="button">Count</button><output>0</output>
  <script>
    var count = 0;
    document.getElementById("tick").onclick = function () {
      document.querySelector("output").textContent = String(++count);
    };
  </script>`;
/** A card's own button, which answers the card from inside its page. */
const OWN_BUTTON = "Answer from the page";
const PRESSING_BODY = `<p>The harbour office takes answers here.</p><button id="own">${OWN_BUTTON}</button>
  <script>document.getElementById("own").onclick = function () { inf.action("go"); };</script>`;

type Seed = { id: string; title: string; body?: string; actions: CardAction[] };
const choice = (label: string, extra: Partial<CardAction> = {}): CardAction[] => [
  { id: "go", label, default: true, ...extra },
  { id: "wait", label: "Wait a week" },
];

function seeded(cards: readonly Seed[]): string {
  const userDataDir = scratchDir("infinitary-card-undo-");
  const db = openDatabase(userDataDir);
  try {
    const store = new CardStore(db);
    cards.forEach((card, index) => {
      store.upsert({
        author: "firstmate",
        meta: "firstmate",
        priority: 20,
        status: "ready",
        createdAt: Date.now() + index,
        body: "<p>The survey boat leaves on the morning tide.</p>",
        ...card,
      });
    });
  } finally {
    db.close();
  }
  return userDataDir;
}

/** What the first mate's own record says was chosen on each card that was answered or closed. */
const recorded = (userDataDir: string): Record<string, string | null> =>
  readSavedData(userDataDir, (db) =>
    Object.fromEntries(
      (
        db
          .prepare("SELECT id, chosen_action FROM cards WHERE resolved_at IS NOT NULL ORDER BY id")
          .all() as { id: string; chosen_action: string | null }[]
      ).map((row) => [row.id, row.chosen_action]),
    ),
  );

const undo = (page: Page) => page.locator("[data-card-undo]");
const nextCard = (page: Page) => page.getByRole("button", { name: "Next card", exact: true });
const undoes = (choice: string) => m.phoneCardsSwipeUndoChoice({ choice });
const press = (page: Page, name: string) =>
  shownEntry(page).getByRole("button", { name, exact: true }).click();
const undoKey = (app: ElectronApplication) => pressWindowKey(app, "z", ["meta"]);

/** Lets a wait that was ended run past its 4 seconds, by the window's own clock. */
const pastTheWait = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 4_500)));

test("a choice waits 4 seconds with Undo in the count's place, and Undo brings its card back whole", async () => {
  test.setTimeout(180_000);
  const userDataDir = seeded([
    { ...HARBOUR, body: COUNTING_BODY, actions: choice(GO) },
    { ...CREW, actions: choice(GO) },
    { id: "note", title: NOTE, actions: [] },
  ]);
  const pdf = join(scratchDir("infinitary-card-undo-files-"), "crane plan.pdf");
  // The bytes past the header keep it from reading as text, which would make it pasted words.
  writeFileSync(pdf, Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\0", "latin1"));
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { app, page } = launched;
  try {
    await showCard(page, HARBOUR.title);
    const reply = cardReply(page);

    await test.step("the card leaves at the press, and one choice is recorded when the wait is over", async () => {
      await showCard(page, CREW.title);
      const before = Date.now();
      await press(page, GO);
      await expect(undo(page)).toHaveAccessibleName(undoes(GO));
      await expect(shownCard(page, CREW.title)).toHaveCount(0);
      expect(recorded(userDataDir)).toEqual({});
      await expect.poll(() => recorded(userDataDir)).toEqual({ [CREW.id]: "go" });
      expect(Date.now() - before).toBeGreaterThanOrEqual(4_000);
      await expect(undo(page)).toHaveCount(0);
      await expect(nextCard(page)).toBeVisible();
    });

    await test.step("Undo shows the same page with its pick, note, file, picture and caret, and nothing is sent", async () => {
      await showCard(page, HARBOUR.title);
      const body = cardBody(page, HARBOUR.title);
      await clickInBody(body.getByRole("button", { name: "Count" }));
      await clickInBody(body.getByRole("radio", { name: "Small" }));
      await reply.field.fill(WORDS);
      await pastePictures(reply.field, [{ name: "crane.png" }]);
      await dropFiles(page, reply.row, [pdf]);
      await expect(reply.pictures).toHaveCount(1);
      await expect(reply.row.locator("[data-voice-input-file]")).toContainText("crane plan.pdf");
      const caret = "Only if".length;
      await reply.field.evaluate(
        (field, at) => (field as HTMLTextAreaElement).setSelectionRange(at, at),
        caret,
      );
      await press(page, GO);
      await expect(shownCard(page, HARBOUR.title)).toHaveCount(0);
      await undo(page).click();
      await expect(shownCard(page, HARBOUR.title)).toBeVisible();
      await expect(body.locator("output")).toHaveText("1");
      await expect(body.getByRole("radio", { name: "Small" })).toBeChecked();
      await expect(reply.field).toHaveValue(WORDS);
      await expect(reply.pictures).toHaveCount(1);
      await expect(reply.row.locator("[data-voice-input-file]")).toContainText("crane plan.pdf");
      await untilFocused(reply.field);
      expect(
        await reply.field.evaluate((field) => (field as HTMLTextAreaElement).selectionStart),
      ).toBe(caret);
      await pastTheWait(page);
      expect(recorded(userDataDir)).toEqual({ [CREW.id]: "go" });
    });

    await test.step("time stands still while the pointer is on Undo", async () => {
      await press(page, GO);
      await undo(page).hover();
      await pastTheWait(page);
      await expect(undo(page)).toBeVisible();
      expect(recorded(userDataDir)).toEqual({ [CREW.id]: "go" });
    });

    await test.step("the undo key takes it back, and in a field typed in since undoes the typing", async () => {
      await undoKey(app);
      await expect(shownCard(page, HARBOUR.title)).toBeVisible();
      await press(page, GO);
      await expect(shownCard(page, NOTE)).toBeVisible();
      const field = cardReply(page).field;
      await focusOn(field);
      await field.pressSequentially("and");
      await undoKey(app);
      await expect(field).toHaveValue("");
      await expect(undo(page)).toBeVisible();
      await runFromSearch(app, page, "cards.undo");
      await expect(shownCard(page, HARBOUR.title)).toBeVisible();
      await expect(undo(page)).toHaveCount(0);
      expect(recorded(userDataDir)).toEqual({ [CREW.id]: "go" });
    });

    await test.step("the next press sends the waiting one at once, and Undo stands alone after the last card", async () => {
      await press(page, GO);
      await noteDone(page).click();
      // Well inside the 4 seconds, the first one alone is recorded.
      await expect
        .poll(() => recorded(userDataDir), { timeout: 3_000 })
        .toEqual({ [CREW.id]: "go", [HARBOUR.id]: "go" });
      await expect(undo(page)).toHaveAccessibleName(undoes(m.cardGotIt()));
      await expect(page.locator("[data-card-undo-alone] [data-card-undo]")).toBeVisible();
      await undo(page).click();
      await expect(shownCard(page, NOTE)).toBeVisible();
      await expect(shownCard(page, HARBOUR.title)).toHaveCount(0);
    });

    await test.step("Undo that comes up under a pointer left still does not hold the choice back", async () => {
      // The pointer is where it pressed Undo, so the key's press brings Undo up right under it.
      await pressKey(noteDone(page), "Enter");
      await expect(page.locator("[data-card-undo]:hover")).toBeVisible();
      await expect.poll(() => Object.keys(recorded(userDataDir))).toContain("note");
    });
  } finally {
    await launched.close();
  }
});

/**
 * The maintainer's ruling on this change: "it's very possible the next thing
 * people want to do after dismissing a card is to move to other cards. it
 * would be annoying if the controls are gone". An arrow holds still under the
 * pointer that pages with it (design skill CardStack, "Undo").
 */
test("the arrows stay beside Undo, page without ending the wait, and hold still under the pointer", async () => {
  const userDataDir = seeded([
    { ...HARBOUR, actions: choice(GO) },
    { id: "note", title: NOTE, actions: [] },
    { id: "fuel", title: FUEL, actions: [] },
  ]);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = launched;
  const arrowAt = async () => Math.round((await nextCard(page).boundingBox())?.x ?? Number.NaN);
  const pageOn = async () => {
    await expect(shownCard(page, NOTE).or(shownCard(page, FUEL))).toBeVisible();
    const noteShown = await shownCard(page, NOTE).isVisible();
    await nextCard(page).click();
    await expect(shownCard(page, noteShown ? FUEL : NOTE)).toBeVisible();
  };
  try {
    await showCard(page, HARBOUR.title);
    await press(page, GO);
    await expect(shownCard(page, HARBOUR.title)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Previous card", exact: true })).toBeVisible();
    await pageOn();
    await expect(undo(page)).toHaveAccessibleName(undoes(GO));
    expect(recorded(userDataDir)).toEqual({});
    await undo(page).click();
    await expect(shownCard(page, HARBOUR.title)).toBeVisible();

    await press(page, GO);
    await expect(shownCard(page, HARBOUR.title)).toHaveCount(0);
    await pageOn();
    const besideUndo = await arrowAt();
    await expect.poll(() => recorded(userDataDir)).toEqual({ [HARBOUR.id]: "go" });
    await expect(undo(page)).toHaveCount(0);
    expect(await arrowAt()).toBe(besideUndo);
    await pageOn();
    await page.mouse.move(5, 5);
    await expect.poll(arrowAt).toBeLessThan(besideUndo);
  } finally {
    await launched.close();
  }
});

test("a press that opens something, asks first, puts aside or is the card's own goes at once", async () => {
  test.setTimeout(120_000);
  const userDataDir = seeded([
    { ...HARBOUR, actions: choice(GO) },
    {
      id: "settings",
      title: SETTINGS,
      actions: choice(OPEN, { effect: { kind: "open", target: "settings" } }),
    },
    { id: "drop", title: DROP, actions: choice(DISCARD, { confirmDiscard: true }) },
    { ...CREW, body: PRESSING_BODY, actions: choice(GO) },
  ]);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { app, page } = launched;
  /** Recorded well inside the 4 seconds a waiting press takes, with no Undo offered. */
  const atOnce = async (id: string) => {
    await expect.poll(() => Object.keys(recorded(userDataDir)), { timeout: 3_000 }).toContain(id);
    await expect(undo(page)).toHaveCount(0);
  };
  try {
    await showCard(page, HARBOUR.title);
    await cardLeave(page).click();
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) =>
              (await window.infinitary.cards.list()).find((card) => card.id === id)?.minimized,
            HARBOUR.id,
          ),
        { timeout: 3_000 },
      )
      .toBe(true);
    await expect(undo(page)).toHaveCount(0);

    await showCard(page, DROP);
    await press(page, m.cardMergeDiscard());
    await expect(shownEntry(page).getByText(m.cardMergeDiscardConfirm())).toBeVisible();
    await press(page, m.cardMergeDiscard());
    await atOnce("drop");

    await showCard(page, CREW.title);
    await clickInBody(cardBody(page, CREW.title).getByRole("button", { name: OWN_BUTTON }));
    await atOnce(CREW.id);

    await showCard(page, SETTINGS);
    await press(page, OPEN);
    await atOnce("settings");
    await expect(settingsSection(page, "general")).toBeVisible();
    // Nothing waits, so the key is not Undo's: no card comes back.
    await undoKey(app);
    expect(Object.keys(recorded(userDataDir)).sort()).toEqual([CREW.id, "drop", "settings"]);
  } finally {
    await launched.close();
  }
});

test("a waiting choice is dropped when its card changes or is withdrawn, and Close on an ended card waits", async () => {
  test.setTimeout(180_000);
  const userDataDir = seeded([
    { ...HARBOUR, body: COUNTING_BODY, actions: choice(GO) },
    { ...CREW, body: COUNTING_BODY, actions: choice(GO) },
  ]);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [waitingChoice],
  });
  const { page } = launched;
  const provider = launched.mockProvider;
  if (!provider) throw new Error("the scripted model is not running");
  const tell = async (words: string) => {
    await promptInput(page).fill(words);
    await promptInput(page).press("Enter");
  };
  // The pointer on Undo stops the time, so only the change can end the wait. The sent
  // message's line lifts the stage, so the pointer comes to Undo again once the turn is held.
  const changeWhileResting = async () => {
    await undo(page).hover();
    await expect.poll(() => provider.heldThreadAnswers()).toBe(1);
    await undo(page).hover();
    provider.releaseThreadAnswer();
  };
  const reason = shownEntry(page).getByRole("alert");
  try {
    await test.step("a revised card comes back with the reason, and the old choice is never sent", async () => {
      await showCard(page, HARBOUR.title);
      await expectCardSeen(page, HARBOUR.title);
      await press(page, GO);
      await tell(`${REVISE_PROMPT} ${HARBOUR.subject}`);
      await changeWhileResting();
      await expect(undo(page)).toHaveCount(0, { timeout: 30_000 });
      await showCard(page, HARBOUR.title);
      await expect(cardBody(page, HARBOUR.title).getByText(REVISED_BODY)).toBeVisible();
      await expect(reason).toContainText(m.phoneCardsSwipeNotSentChanged());
      await pastTheWait(page);
      expect(recorded(userDataDir)).toEqual({});
    });

    await test.step("a withdrawn card comes back ended, with its pick and words", async () => {
      await showCard(page, CREW.title);
      await expectCardSeen(page, CREW.title);
      await clickInBody(cardBody(page, CREW.title).getByRole("radio", { name: "Big" }));
      await cardReply(page).field.fill(WORDS);
      await press(page, GO);
      await tell(`${WITHDRAW_PROMPT} ${CREW.subject}`);
      await changeWhileResting();
      await expectEndedCard(page, CREW.title, { timeout: 30_000 });
      await expect(reason).toContainText(m.phoneCardsSwipeNotSentClosed());
      await expect(cardBody(page, CREW.title).getByRole("radio", { name: "Big" })).toBeChecked();
      await expect(cardReply(page).field).toHaveValue(WORDS);
    });

    await test.step("Close on it waits, and Undo keeps what was entered", async () => {
      await noteDone(page).click();
      await expect(undo(page)).toHaveAccessibleName(undoes(m.cardEndedClose()));
      await undo(page).click();
      await expect(shownCard(page, CREW.title)).toBeVisible();
      await expect(cardBody(page, CREW.title).getByRole("radio", { name: "Big" })).toBeChecked();
      await expect(cardReply(page).field).toHaveValue(WORDS);
    });
  } finally {
    await launched.close();
  }
});

/** Ways the window goes while a choice waits; each leaves the app's process ended. */
const goings: { name: string; go: (launched: LaunchedApp) => Promise<void> }[] = [
  {
    name: "closing the window",
    go: async ({ app }) => {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.close();
      });
    },
  },
  {
    name: "quitting the app",
    go: async ({ app }) => {
      // The quit ends the process the call runs in, so its answer may never come.
      void app.evaluate(({ app: electron }) => electron.quit()).catch(() => {});
    },
  },
];
for (const { name, go } of goings) {
  test(`${name} sends the waiting choice at once, and only once`, async () => {
    const userDataDir = seeded([{ ...HARBOUR, actions: choice(GO) }]);
    const launched = await launchApp({ userDataDir, withMockProvider: true });
    try {
      await showCard(launched.page, HARBOUR.title);
      await press(launched.page, GO);
      await expect(undo(launched.page)).toBeVisible();
      expect(recorded(userDataDir)).toEqual({});
      await go(launched);
      await expect
        .poll(() => recorded(userDataDir), { timeout: 3_000 })
        .toEqual({ [HARBOUR.id]: "go" });
    } finally {
      await launched.close();
    }
    const again = await launchApp({ userDataDir, withMockProvider: true });
    try {
      await expect(promptInput(again.page)).toBeEnabled();
      await expect(shownCard(again.page, HARBOUR.title)).toHaveCount(0);
    } finally {
      await again.close();
    }
  });
}

test("in a browser tab, a lost link brings the card back unsent, and closing the tab sends the choice every time", async () => {
  test.setTimeout(240_000);
  const TABS = 10;
  const leg = (index: number) => `Leg ${index} of the survey`;
  const userDataDir = seeded([
    { ...HARBOUR, actions: choice(GO) },
    ...Array.from({ length: TABS }, (_, index) => ({
      id: `leg-${index}`,
      title: leg(index),
      actions: choice(GO),
    })),
  ]);
  const port = await claimedPort();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(port) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch(chromiumLaunchOptions({}));
    const context = await browser.newContext();
    const tab = await context.newPage();
    await pairTab(launched.app, launched.page, tab);

    await test.step("the link goes while the choice waits: the card says so and nothing is sent later", async () => {
      await showCard(tab, HARBOUR.title);
      await press(tab, GO);
      await expect(undo(tab)).toBeVisible();
      await undo(tab).hover();
      await dropDoorConnections(launched.app, port, tab);
      await expect(undo(tab)).toHaveCount(0);
      await showCard(tab, HARBOUR.title);
      const [reason = ""] = m.phoneCardsSwipeNotSentOutOfReach({ computer: "|" }).split("|");
      await expect(shownEntry(tab).getByRole("alert")).toContainText(reason);
      await pastTheWait(tab);
      expect(recorded(userDataDir)).toEqual({});
    });

    await test.step("a tab closed during the wait sends its choice, ten times of ten", async () => {
      const address = tab.url();
      const sent: Record<string, string> = {};
      for (let index = 0; index < TABS; index++) {
        const next = await context.newPage();
        await next.goto(address);
        await expect(promptInput(next)).toBeEnabled({ timeout: 30_000 });
        await showCard(next, leg(index));
        await press(next, GO);
        await expect(undo(next)).toBeVisible();
        await next.close();
        sent[`leg-${index}`] = "go";
        await expect.poll(() => recorded(userDataDir), { timeout: 3_000 }).toEqual(sent);
      }
    });
  } finally {
    await browser?.close();
    await launched.close();
  }
});

test("a row handled in the list waits with Undo in the count's place, and Undo lights it again", async () => {
  const userDataDir = seeded([
    { ...HARBOUR, actions: choice(GO) },
    { id: "note", title: NOTE, actions: [] },
    { id: "fuel", title: FUEL, actions: [] },
  ]);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = launched;
  try {
    await page.locator('[data-card-view-switch] [data-card-view="list"] button').click();
    const list = page.locator("[data-card-list-resting]");
    const count = page.locator("[data-card-list-count]");
    const rowOf = (title: string) => list.getByRole("option").filter({ hasText: title });
    const done = async (title: string) => {
      const row = rowOf(title);
      await row.hover();
      await expect(row.locator("[data-list-row-quick]")).toHaveCSS("opacity", "1");
      await row.locator("[data-answer-done-control]").click();
      await expect(row).toHaveCount(0);
      await expect(undo(page)).toHaveAccessibleName(undoes(m.cardGotIt()));
    };
    await expect(count).toBeVisible();
    await done(FUEL);
    await expect(list).toBeVisible();
    await expect(count).toBeHidden();
    // One card left: the list gives way to it, and Undo brings the list back.
    await done(NOTE);
    await undo(page).click();
    await expect(rowOf(NOTE)).toHaveAttribute("aria-selected", "true");
    await expect(count).toBeVisible();
    await pastTheWait(page);
    expect(recorded(userDataDir)).toEqual({ fuel: "close" });
  } finally {
    await launched.close();
  }
});
