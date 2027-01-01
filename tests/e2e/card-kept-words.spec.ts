import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { startMockProvider } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { captainWords } from "./scenarios/agentsReach";
import { showCard, shownCard } from "./stack";

/**
 * Intent: outside request #3711. A card's author revised it while the person was typing, the
 * question they typed in was renamed or gone, and their words went with it. The words now show on
 * the revised card, to read and copy, and stay across the next revision and a restart; the author is
 * told which field dropped them, never the words; a press sends none of them and no log holds them;
 * and a card with a text field that has no name is refused, since its words would reach nobody. A
 * question that stays gets its Something else words back whole, and a preview's words show only once it is gone.
 *
 * The first mate revises on a message typed in the main message box, so the words on the card are
 * unsent as the new version arrives. The card already up holds a field with no name, as one written
 * before the check refused it does. Input events are sent inside the frame: Chromium drops native
 * ones into a hidden window's sandboxed frames. What Copy puts on the clipboard is
 * `tests/browser/card-kept-words.test.ts`'s.
 */

const ID = "card-fm-newsletter";
const TITLE = "How should the harbour newsletter go out?";
const REVISED = "One question left on the newsletter";
const AGAIN = "The newsletter is ready to send";
const SEND = "Send it";

const NOTES = "Lead with the pier repairs.\nThank Rosa for the photos.";
const TONE = "Warm, like a letter to neighbours";
const LOOSE = "Skip the tide table this month";
const WORDS = [NOTES, TONE, LOOSE];

const BODY = [
  "<p>I drafted the August newsletter. Two answers settle it.</p>",
  "<fieldset><legend>How should it read?</legend>",
  '<label><input type="radio" name="tone" value="short" required data-inf-recommended> A short list</label>',
  '<label><input type="radio" name="tone" value="other" required data-inf-write-in> Something else</label>',
  "</fieldset>",
  '<p><label>What should it lead with? <textarea name="notes"></textarea></label></p>',
  '<p><label>Anything to leave out? <textarea id="loose"></textarea></label></p>',
].join("");
const REVISED_BODY = [
  "<p>The tone is settled: a short list. The question about its opening is worded anew.</p>",
  '<p><label>Which story comes first? <textarea name="first-story"></textarea></label></p>',
].join("");
const UNNAMED_BODY =
  "<p>Say anything.</p><p><label>Your thoughts <textarea></textarea></label></p>";
const ACTIONS = [
  { id: "later", label: "Not now" },
  { id: "send", label: SEND, default: true },
];

function seedHome(dir: string, body = BODY) {
  const db = openDatabase(dir);
  try {
    new CardStore(db).upsert({
      id: ID,
      author: "firstmate",
      meta: "firstmate",
      title: TITLE,
      priority: 20,
      status: "ready",
      createdAt: Date.now(),
      body,
      actions: ACTIONS,
    });
  } finally {
    db.close();
  }
}

async function type(frame: FrameLocator, selector: string, text: string) {
  await frame.locator(selector).evaluate((field: HTMLTextAreaElement, value) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
}

/** Every kept text the card shows, in order, as a person reads it. */
const keptOn = (page: Page, title: string) =>
  cardBody(page, title)
    .locator("[data-inf-kept-words] [data-inf-copy]")
    .evaluateAll((blocks) => blocks.map((block) => (block as HTMLElement).innerText));

const say = async (page: Page, words: string) => {
  const prompt = promptInput(page);
  await prompt.fill(words);
  await prompt.press("Enter");
};

/** Every file under `dir` that holds one of `words`, by name. */
function filesHolding(dir: string, words: string[]): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .filter((path) => {
      const text = readFileSync(path, "utf8");
      return words.some((one) => text.includes(one) || text.includes(JSON.stringify(one)));
    });
}

test("words typed on a card stay on it when its next version has no field for them", async () => {
  const userDataDir = scratchDir("infinitary-kept-words-");
  seedHome(userDataDir);
  const provider = await startMockProvider();
  const served = () => provider.requestBodies().join("\n");
  let app = await launchApp({ userDataDir, reuseMockProvider: provider });
  const shot = (name: string) => test.info().outputPath(`${name}.png`);
  try {
    await showCard(app.page, TITLE);
    const first = cardBody(app.page, TITLE);
    await type(first, 'textarea[name="notes"]', NOTES);
    await first
      .locator("input[data-inf-write-in]")
      .evaluate((row: HTMLInputElement) => row.click());
    await type(first, "textarea[data-inf-write-in-field]", TONE);
    await type(first, "#loose", LOOSE);
    await regionShot(shownCard(app.page, TITLE), shot("1-typed"));
    // The home names the fields to the author from the draft it holds, which a window sends once
    // typing pauses (`DRAFT_QUIET_MS`).
    await expect
      .poll(() =>
        app.page.evaluate(async () => JSON.stringify(await window.infinitary.cards.drafts?.())),
      )
      .toContain(TONE);

    await test.step("the revised card shows every word, and its new field starts empty", async () => {
      const ask = "The tone is settled, ask me only what comes first";
      provider.scriptFirstmateTurn(captainWords(ask), [
        {
          name: "emit_card",
          args: { id: "loose-field", title: "Tell me more", body: UNNAMED_BODY, actions: [] },
        },
        {
          name: "emit_card",
          args: { id: "newsletter", title: REVISED, body: REVISED_BODY, actions: ACTIONS },
        },
      ]);
      await say(app.page, ask);
      await showCard(app.page, REVISED);
      const revised = cardBody(app.page, REVISED);
      await expect(revised.locator('textarea[name="first-story"]')).toHaveValue("");
      await regionShot(shownCard(app.page, REVISED), shot("2-revised"));
      await expect
        .poll(async () => (await keptOn(app.page, REVISED)).toSorted())
        .toEqual(WORDS.toSorted());
      await expect(revised.getByText(m.cardKeptWords(), { exact: true })).toBeVisible();
    });

    await test.step("the author reads which fields dropped words, never the words, and the unnamed field is refused", async () => {
      await expect.poll(served).toContain("typed words they have not sent in");
      expect(served()).toContain("is a text field with no name");
      expect(served()).toContain('\\"notes\\"');
      expect(served()).toContain('\\"tone\\"');
      expect(
        await app.page.evaluate(async () =>
          (await window.infinitary.cards.list()).map((card) => card.title),
        ),
      ).not.toContain("Tell me more");
      for (const words of WORDS) expect(served()).not.toContain(JSON.stringify(words).slice(1, -1));
    });

    await test.step("the next revision and a restart keep them, once each", async () => {
      const ask = "Tell me when it is ready";
      provider.scriptFirstmateTurn(captainWords(ask), [
        {
          name: "emit_card",
          args: { id: "newsletter", title: AGAIN, body: REVISED_BODY, actions: ACTIONS },
        },
      ]);
      await say(app.page, ask);
      await showCard(app.page, AGAIN);
      await expect
        .poll(async () => (await keptOn(app.page, AGAIN)).toSorted())
        .toEqual(WORDS.toSorted());
      await app.close();
      app = await launchApp({ userDataDir, reuseMockProvider: provider });
      await showCard(app.page, AGAIN);
      await expect
        .poll(async () => (await keptOn(app.page, AGAIN)).toSorted())
        .toEqual(WORDS.toSorted());
    });

    await test.step("a press sends the card's own answer and none of the kept words", async () => {
      await type(cardBody(app.page, AGAIN), 'textarea[name="first-story"]', "The regatta");
      await shownCard(app.page, AGAIN).getByRole("button", { name: SEND, exact: true }).click();
      await expect.poll(served).toContain("The regatta");
      for (const words of WORDS) expect(served()).not.toContain(JSON.stringify(words).slice(1, -1));
    });
  } finally {
    await app.close();
    await provider.close();
  }

  const db = openDatabase(userDataDir);
  try {
    const answers = new CardStore(db).resolutionOf(ID)?.answers ?? [];
    expect(answers.map(({ name, values }) => ({ name, values }))).toEqual([
      { name: "first-story", values: ["The regatta"] },
    ]);
  } finally {
    db.close();
  }
  expect(filesHolding(join(userDataDir, "logs"), WORDS)).toEqual([]);
});

test("a preview's words are its setting while a revision keeps it, and show as kept once one drops it", async () => {
  const userDataDir = scratchDir("infinitary-kept-row-");
  const long = `${"Keep it short and warm. ".repeat(30)}End.`;
  const setting = "Harbour news in June";
  const row = (name: string) =>
    `<fieldset><legend>How should the ${name} read?</legend><label><input type="checkbox" name="${name}" value="short"> A short list</label><label><input type="checkbox" name="${name}" value="other" data-inf-write-in> Something else</label></fieldset>`;
  const body = (lead: string) =>
    `<p>${lead}</p>${row("opening")}${row("ending")}<p><label>What should it lead with? <textarea name="notes"></textarea></label></p><label>Title <input id="title"></label><input type="hidden" name="look" value="{}"><script>var title = document.getElementById("title"); title.addEventListener("input", function () { document.querySelector("[name=look]").value = JSON.stringify({ title: title.value }); });</script>`;
  seedHome(userDataDir, body("A few choices are left."));
  const provider = await startMockProvider();
  const app = await launchApp({ userDataDir, reuseMockProvider: provider });
  try {
    await showCard(app.page, TITLE);
    const first = cardBody(app.page, TITLE);
    const press = (name: string) =>
      first
        .locator(`input[name="${name}"][data-inf-write-in]`)
        .evaluate((input: HTMLInputElement) => input.click());
    const field = (name: string) =>
      `fieldset:has([name="${name}"]) textarea[data-inf-write-in-field]`;
    await press("opening");
    await type(first, field("opening"), long);
    await press("ending");
    await type(first, field("ending"), TONE);
    await press("ending");
    await type(first, 'textarea[name="notes"]', NOTES);
    await type(first, "#title", setting);
    await expect
      .poll(() =>
        app.page.evaluate(async () => JSON.stringify(await window.infinitary.cards.drafts?.())),
      )
      .toContain(setting);

    const ask = "Word the first line anew";
    provider.scriptFirstmateTurn(captainWords(ask), [
      {
        name: "emit_card",
        args: {
          id: "newsletter",
          title: REVISED,
          body: body("The same ones, worded anew."),
          actions: ACTIONS,
        },
      },
    ]);
    await say(app.page, ask);
    await showCard(app.page, REVISED);
    const revised = cardBody(app.page, REVISED);
    await expect(revised.locator('textarea[name="notes"]')).toHaveValue(NOTES);
    await expect(revised.locator(field("opening"))).toHaveValue(long);
    await expect(revised.locator(field("ending"))).toHaveValue(TONE);
    await expect(revised.locator(field("ending"))).toBeHidden();
    expect(await keptOn(app.page, REVISED)).toEqual([]);
    await expect
      .poll(() => provider.requestBodies().join("\n"))
      .toContain(`Card shown: ${REVISED}`);
    expect(provider.requestBodies().join("\n")).not.toContain("typed words they have not sent in");
    await regionShot(shownCard(app.page, REVISED), test.info().outputPath("row-kept.png"));

    const drop = "Leave the title out";
    const kept = [
      row("opening"),
      row("ending"),
      '<p><label>What should it lead with? <textarea name="notes"></textarea></label></p>',
    ].join("");
    provider.scriptFirstmateTurn(captainWords(drop), [
      {
        name: "emit_card",
        args: { id: "newsletter", title: AGAIN, body: kept, actions: ACTIONS },
      },
    ]);
    await say(app.page, drop);
    await showCard(app.page, AGAIN);
    await expect.poll(() => keptOn(app.page, AGAIN)).toEqual([setting]);
    await expect
      .poll(() => provider.requestBodies().join("\n"))
      .toContain("typed words they have not sent in a text field with no name");
    expect(provider.requestBodies().join("\n")).not.toContain(setting);
    await regionShot(shownCard(app.page, AGAIN), test.info().outputPath("preview-dropped.png"));
  } finally {
    await app.close();
    await provider.close();
  }
});
