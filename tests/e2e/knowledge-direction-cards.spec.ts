import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { KnowledgeService } from "../../src/core/knowledge/knowledgeService";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import * as panelWords from "../../src/panels/knowledge/messages.generated";
import * as m from "../../src/shared/i18n/messages.generated";
import { CONFIRMED } from "../helpers/confirmedDirections";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedArgs, ScriptedCall } from "../helpers/scriptedCalls";
import { waitForFirstmateIdle } from "./crew";
import { cardBody, frameIn } from "./frames";
import {
  browserCard,
  focusInBrowser,
  inspector,
  OPEN_KNOWLEDGE,
  row,
  section,
  tab,
} from "./knowledgeBrowser";
import { HARBOR, seedKnowledge } from "./knowledgeSeed";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { minimumWindowSize, overflows, resizeWindow } from "./layout";
import { served } from "./providerRequest";
import { activityFrame } from "./rails";
import { expectNoCard, focusFrameAfterStage, showCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

const DOCS = {
  id: "docs-merge",
  first: "Merge documentation fixes on your own once checks pass.",
  widened: "Merge documentation and test fixes on your own once checks pass.",
} as const;
const CHECKS = {
  id: "nightly-checks",
  text: "Run HARBOR_NIGHTLY_CHECKS_ON_EVERY_SUPPORTED_PLATFORM_AND_THE_REPORT_AFTER_THEM_WITH_A_SUMMARY_OF_WHAT_CHANGED_SINCE_THE_LAST_ONE without asking me.",
  /** Activity cuts a rule longer than 120 characters to its first 119. */
  inActivity:
    "Run HARBOR_NIGHTLY_CHECKS_ON_EVERY_SUPPORTED_PLATFORM_AND_THE_REPORT_AFTER_THEM_WITH_A_SUMMARY_OF_WHAT_CHANGED_SINCE_TH…",
} as const;
const CARDS = { id: "short-cards", text: "Keep cards to one screen." } as const;

type DirectionChange = Extract<ScriptedArgs<"app_change">, { action: "direction" }>["value"];

/** Runs one first mate turn on the captain's message that makes these calls. */
async function firstmateTurn(app: LaunchedApp, words: string, calls: ScriptedCall[]) {
  if (!app.mockProvider) throw new Error("This journey needs its scripted provider");
  const turn = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    calls,
  );
  await askFirstmate(app.page, words);
  await expect.poll(() => turn.outcome().state).toBe("closed");
  await waitForFirstmateIdle(app.page);
}

/** One first mate turn that makes these direction changes, each citing the captain's message unless it names another place. */
const changeDirections = (app: LaunchedApp, words: string, changes: DirectionChange[]) =>
  firstmateTurn(app, words, [
    ...changes.map(
      (value): ScriptedCall => ({
        name: "app_change",
        args: {
          action: "direction",
          // A pause and a resume take no citation: one is always the first mate's to make, the other never.
          value: value.op === "pause" || value.op === "resume" ? value : { from: "turn", ...value },
          evidence: words,
        },
      }),
    ),
    { name: "emit_card", args: { title: words, body: "<p>Noted.</p>" } },
  ]);

const direction = async (page: Page, id: string) => {
  const read = await page.evaluate(
    (id) => window.infinitary.plugins.read("knowledge.direction", { id }),
    id,
  );
  return read.state === "ready" ? read.direction : undefined;
};

const press = (page: Page, label: string) =>
  pressKey(shownEntry(page).getByRole("button", { name: label, exact: true }), "Enter");

const activity = (page: Page, line: string) =>
  expect(activityFrame(page).locator("[data-feed-row]").getByText(line).first()).toBeVisible();

/** Opens a direction in Knowledge from the keyboard. */
async function openDirection({ app, page }: LaunchedApp, id: string): Promise<void> {
  await runFromSearch(app, page, OPEN_KNOWLEDGE);
  // The graph takes the keyboard a frame after it draws, back from a key pressed before that.
  await expect.poll(() => focusInBrowser(page)).toBe("graph");
  // The stage prepares another card's page once Knowledge is up, and the next key can be lost to it.
  await focusFrameAfterStage(page, frameIn(browserCard(page)));
  await pressKey(tab(page, "directions"), "Enter");
  await pressKey(row(page, id), "Enter");
  // The opened direction takes the keyboard on its section, or on Back where the card is narrow.
  await expect
    .poll(() => inspector(page).evaluate((root) => root.contains(root.ownerDocument.activeElement)))
    .toBe(true);
}

/** Knowledge's own line on whose yes the opened direction is. */
const confirmedLine = (page: Page) =>
  inspector(page).locator("[data-knowledge-section-body] [data-knowledge-direction-confirmed]");

/**
 * Even in the smallest window the card shows a long name whole: it never
 * scrolls sideways, so what ran past its edge would be out of sight. The docks
 * fold there to leave the card its usual 800px, so a name proves this only
 * when it is wider than that.
 */
async function showsWhole({ app, page }: LaunchedApp, title: string): Promise<void> {
  const before = await resizeWindow(app, page, await minimumWindowSize(app));
  await showCard(page, title);
  await expect.poll(() => overflows(cardBody(page, title).locator(":root"))).toBe(0);
  await resizeWindow(app, page, before);
  await showCard(page, title);
}

/**
 * The captain's answers to the plan for standing directions: "Only your click
 * on a card showing its exact words" makes one their yes, and "Changes to a
 * direction you confirmed: its words, reach or end" wait for a click.
 */
test("a standing direction is confirmed, changed and retired only by the captain's press, from the keyboard", async () => {
  const userDataDir = scratchDir("infinitary-direction-cards-");
  await seedKnowledge(userDataDir);
  const knowledge = new KnowledgeService({
    dir: join(userDataDir, "knowledge"),
    projects: {
      list: () => [{ ...HARBOR, path: userDataDir }],
      get: (id) => (id === HARBOR.id ? { ...HARBOR, path: userDataDir } : undefined),
    },
  });
  try {
    knowledge.directions.change(
      { op: "add", id: DOCS.id, scope: HARBOR.id, text: DOCS.first, reason: "Kept on a card." },
      CONFIRMED,
    );
  } finally {
    knowledge.close();
  }
  const app = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = app;
  try {
    await waitForFirstmateIdle(page);

    await test.step("two rules from one message share a card, none ticked, and only the ticked one becomes a yes", async () => {
      await changeDirections(app, "Two rules for Harbor.", [
        { op: "add", id: CHECKS.id, scope: HARBOR.id, text: CHECKS.text },
        { op: "add", id: CARDS.id, scope: HARBOR.id, text: CARDS.text },
      ]);
      for (const { id } of [CHECKS, CARDS])
        expect(await direction(page, id)).toMatchObject({ waiting: { kind: "confirm" } });
      const title = m.knowledgeDirectionCardConfirmTitleMany();
      await showCard(page, title);
      const ticks = cardBody(page, title).getByRole("checkbox");
      await expect(ticks).toHaveCount(2);
      for (const rule of [CHECKS, CARDS])
        await expect(ticks.and(cardBody(page, title).getByLabel(rule.text))).not.toBeChecked();
      await showsWhole(app, title);
      const checks = cardBody(page, title).getByLabel(CHECKS.text);
      await pressKey(checks, "Space");
      await expect(checks).toBeChecked();
      await press(page, m.knowledgeDirectionCardConfirmYesMany());
      await expect
        .poll(async () => (await direction(page, CHECKS.id))?.confirmed)
        .toMatchObject({ from: "card" });
      await expect.poll(async () => (await direction(page, CARDS.id))?.waiting ?? null).toBeNull();
      expect((await direction(page, CARDS.id))?.confirmed).toBeUndefined();
      await activity(page, m.knowledgeDirectionConfirmed({ text: CHECKS.inActivity }));
    });

    await test.step("a rule left as guidance is not asked about again for the same words", async () => {
      await changeDirections(app, "Same rule about cards.", [
        { op: "revise", id: `d:${CARDS.id}`, text: CARDS.text },
      ]);
      const left = await direction(page, CARDS.id);
      expect(left?.confirmed).toBeUndefined();
      expect(left?.waiting).toBeUndefined();
      await expectNoCard(page, m.knowledgeDirectionCardConfirmTitle());
    });

    const title = m.knowledgeDirectionCardChangeTitle();
    await test.step("new words wait beside the old ones, and Keep as it is leaves the old ones in force", async () => {
      await changeDirections(app, "Widen the documentation rule.", [
        { op: "revise", id: `d:${DOCS.id}`, text: DOCS.widened },
      ]);
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.first,
        revision: 1,
        waiting: { kind: "change", text: DOCS.widened },
      });
      await activity(
        page,
        m.knowledgeDirectionAskedChange({ from: DOCS.first, text: DOCS.widened }),
      );
      await showCard(page, title);
      await expect(cardBody(page, title).locator("[data-inf-before]")).toHaveText(DOCS.first);
      await expect(cardBody(page, title).locator("[data-inf-after]")).toHaveText(DOCS.widened);
      await press(page, m.knowledgeDirectionCardKeep());
      await expect.poll(async () => (await direction(page, DOCS.id))?.waiting ?? null).toBeNull();
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.first,
        revision: 1,
        confirmed: { from: "card" },
      });
    });

    await test.step("Change it saves exactly the new words, and Knowledge shows both", async () => {
      await changeDirections(app, "Widen it to tests after all.", [
        { op: "revise", id: `d:${DOCS.id}`, text: DOCS.widened },
      ]);
      await showCard(page, title);
      await press(page, m.knowledgeDirectionCardChangeYes());
      await expect
        .poll(() => direction(page, DOCS.id))
        .toMatchObject({
          text: DOCS.widened,
          revision: 2,
          confirmed: { from: "card" },
        });
      await activity(
        page,
        m.knowledgeDirectionChangedYes({ from: DOCS.first, text: DOCS.widened }),
      );
      await openDirection(app, DOCS.id);
      await expect(confirmedLine(page)).toHaveText(
        panelWords.knowledgePanelConfirmedCard({ title }),
      );
      await pressKey(section(page, "history"), "Enter");
      const revised = inspector(page).locator('[data-knowledge-direction-revision="2"]');
      await expect(revised.locator('[data-knowledge-direction-words="old"]')).toHaveText(
        DOCS.first,
      );
      await expect(revised.locator('[data-knowledge-direction-words="new"]')).toHaveText(
        DOCS.widened,
      );
    });

    await test.step("a retirement waits too, and Retire it ends the direction", async () => {
      await changeDirections(app, "Drop the documentation rule.", [
        { op: "retire", id: `d:${DOCS.id}` },
      ]);
      expect(await direction(page, DOCS.id)).toMatchObject({
        text: DOCS.widened,
        waiting: { kind: "retire" },
      });
      await showCard(page, m.knowledgeDirectionCardRetireTitle());
      await press(page, m.knowledgeDirectionCardRetireYes());
      await activity(page, m.knowledgeDirectionRetiredYes({ text: DOCS.widened }));
      const listed = await page.evaluate(
        (scope) => window.infinitary.plugins.read("knowledge.directions", { scope }),
        HARBOR.id,
      );
      expect(listed.state === "ready" && listed.rows.map((each) => each.id).sort()).toEqual([
        CHECKS.id,
        CARDS.id,
      ]);
    });
  } finally {
    await app.close();
  }
});

/**
 * The same answer on a card the first mate writes: "Only your click on a card
 * showing its exact words". The app's own line says which choice accepts the
 * words and where they apply; that choice alone, taken as it stands and cited
 * while it is the newest word on them, makes them the captain's yes.
 */
test("a card the first mate wrote makes its words a yes only by the choice the app's line names", async () => {
  const userDataDir = scratchDir("infinitary-direction-offers-");
  await seedKnowledge(userDataDir);
  const app = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = app;
  const keep = "Keep this rule";
  const once = "Just the one release";
  /** The first mate offers a rule on its own card, the captain takes `choice`, and the first mate cites that click. */
  const offered = async (id: string, text: string, choice: string, note?: string) => {
    const title = `Keep the ${id} rule?`;
    await firstmateTurn(app, `Offer me the ${id} rule.`, [
      {
        name: "emit_card",
        args: {
          id: `offer-${id}`,
          title,
          body: `<p>This is the rule as I would keep it.</p><figure data-inf-wording data-inf-reach="${HARBOR.name}" data-inf-accept="keep"><blockquote data-inf-after>${text}</blockquote></figure><label>Anything to add? <textarea name="note"></textarea></label>`,
          actions: [
            { id: "keep", label: keep, default: true },
            { id: "once", label: once },
          ],
        },
      },
    ]);
    await showCard(page, title);
    const card = cardBody(page, title);
    await expect(card.locator('figure + [data-inf-call="direction"]')).toHaveText(
      m.cardDirectionStrip({
        choice: keep,
        reach: m.knowledgeDirectionReachProject({ project: HARBOR.name }),
      }),
    );
    await showsWhole(app, title);
    if (note) await card.getByRole("textbox").fill(note);
    await press(page, choice);
    // The choice is sent once its time for Undo is over, and only then can a turn cite it.
    await expectNoCard(page, title);
    await waitForFirstmateIdle(page);
    await changeDirections(app, `Save the ${id} rule.`, [
      { op: "add", id, scope: HARBOR.id, text, from: `card-fm-offer-${id}` },
    ]);
    return { title, saved: await direction(page, id) };
  };
  try {
    await waitForFirstmateIdle(page);
    const tags =
      "Tag harbor releases with RELEASED_FOR_EVERY_SUPPORTED_PLATFORM_IN_THE_YEAR_AND_MONTH_IT_SHIPPED_WITH_A_SUMMARY_OF_WHAT_CHANGED_SINCE_THE_LAST_ONE.";

    await test.step("the choice the line names makes the words a yes, and Knowledge says so", async () => {
      const { title, saved } = await offered("tags", tags, keep);
      expect(saved).toMatchObject({
        text: tags,
        heard: { from: "card", card: "card-fm-offer-tags" },
        confirmed: { from: "card", card: "card-fm-offer-tags" },
      });
      await openDirection(app, "tags");
      await expect(confirmedLine(page)).toHaveText(
        panelWords.knowledgePanelConfirmedCard({ title }),
      );
      // One card that both heard and confirmed a rule is named once.
      await expect(inspector(page).locator("[data-knowledge-direction-heard]")).toHaveCount(0);
      await pressKey(section(page, "history"), "Enter");
      const first = inspector(page).locator('[data-knowledge-direction-revision="1"]');
      await expect(first.locator("[data-knowledge-direction-confirmed]")).toHaveText(
        panelWords.knowledgePanelConfirmedCard({ title }),
      );
      await expect(first.locator("[data-knowledge-direction-heard]")).toHaveCount(0);
    });

    await test.step("another choice, or words written in beside it, leaves the rule as guidance", async () => {
      const other = await offered("names", "Name harbor branches after the change.", once);
      expect(other.saved).toMatchObject({ waiting: { kind: "confirm" } });
      expect(other.saved?.confirmed).toBeUndefined();
      const written = await offered(
        "notes",
        "Write harbor's release notes in one paragraph.",
        keep,
        "Two paragraphs are fine too.",
      );
      expect(written.saved).toMatchObject({ waiting: { kind: "confirm" } });
      expect(written.saved?.confirmed).toBeUndefined();
    });

    await test.step("a click cited again after a pause gives nothing back", async () => {
      await changeDirections(app, "Pause the tags rule.", [{ op: "pause", id: "d:tags" }]);
      await changeDirections(app, "Save the tags rule again.", [
        { op: "revise", id: "d:tags", text: tags, from: "card-fm-offer-tags" },
        { op: "add", id: "tags-again", scope: HARBOR.id, text: tags, from: "card-fm-offer-tags" },
      ]);
      expect((await direction(page, "tags"))?.paused).toBeDefined();
      expect((await direction(page, "tags-again"))?.confirmed).toBeUndefined();
    });
  } finally {
    await app.close();
  }
});
