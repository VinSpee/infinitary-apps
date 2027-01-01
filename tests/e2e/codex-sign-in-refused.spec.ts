import { expect, type Page, test } from "@playwright/test";
import { crewSignInCardId } from "../../src/core/orchestrator/crewServing";
import { firstmatePauseTitle, PROVIDER_SIGN_IN_TITLE } from "../../src/core/orchestrator/hostCards";
import { INBOX_BACKOFF_MS } from "../../src/core/storage/laneHolds";
import {
  CODEX_SEAT_ACCOUNT,
  claudeSeatRequests,
  launchClaudeSeat,
  otherSeatRequests,
  say,
} from "./claudeSeat";
import { type LaunchedApp, SHORT_TICK } from "./launch";
import {
  type MockProviderServer,
  type Scenario,
  SPAWN_PROMPT_MARKER,
  startMockProvider,
} from "./mockProvider";
import { windowShot } from "./pictures";
import { failureLines } from "./rails";
import {
  CREW_TITLE,
  FIRST_MATE_WORDS,
  isCrewTurn,
  refuseCrewSignIn,
  refuseFirstMateSignIn,
} from "./scenarios/codexSignInRefused";
import { shownCard, shownCardFrame } from "./stack";
import { starterFor } from "./starters";

/**
 * ChatGPT refuses a Codex sign-in with a 401 whose words name no status. The
 * real client keeps the status, so the first mate and a crewmate stop on a
 * card that asks for the sign-in or a move to another subscription, instead
 * of trying the refused sign-in again (docs/quota.md, "Typed cut-offs").
 */

let mock: MockProviderServer;
let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await mock.close();
});

/** Codex beside Claude, both with allowance left; the first mate on Claude. */
async function launch(scenario: Scenario): Promise<Page> {
  mock = await startMockProvider({ scenarios: [scenario] });
  launched = await launchClaudeSeat({
    mockProvider: mock,
    withCodex: true,
    env: SHORT_TICK,
  });
  return launched.page;
}

/**
 * Codex is held as signed out, and nothing of `asked` goes to it again past
 * the moment an outage's first retry would have gone (`INBOX_BACKOFF_MS`).
 */
async function staysStopped(page: Page, asked: () => number): Promise<void> {
  const held = await page.evaluate(
    async (id) =>
      (await window.infinitary.accounts.list()).find((account) => account.id === id)?.cutOff,
    CODEX_SEAT_ACCOUNT,
  );
  expect(held).toMatchObject({ class: "signed_out" });
  const before = asked();
  expect(before).toBeGreaterThan(0);
  await page.waitForTimeout((INBOX_BACKOFF_MS[0] ?? 0) + 15_000);
  expect(asked()).toBe(before);
}

test("a first mate whose Codex sign-in is refused asks to sign in again or move, and the move answers the kept message", async () => {
  test.setTimeout(5 * 60_000);
  const page = await launch(refuseFirstMateSignIn);
  await page.evaluate(
    (id) => window.infinitary.settings.setFirstmateModel({ provider: "openai-codex", id }),
    starterFor("openai-codex", "high"),
  );
  await say(page, FIRST_MATE_WORDS);
  const title = firstmatePauseTitle("signed_out", "Codex");
  await expect(shownCard(page, title)).toBeVisible({ timeout: 45_000 });
  await expect(shownCardFrame(page).getByText(/Your messages are kept/)).toBeVisible();
  const move = page.getByRole("button", { name: "Move to Claude" });
  await expect(move).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign in/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(failureLines(page)).toHaveCount(0);
  await windowShot(page, test.info().outputPath("first-mate-signed-out.png"));
  await staysStopped(
    page,
    () => otherSeatRequests(mock).filter((body) => body.includes(FIRST_MATE_WORDS)).length,
  );
  await move.click();
  await expect
    .poll(() => claudeSeatRequests(mock).some((body) => body.includes(FIRST_MATE_WORDS)), {
      timeout: 45_000,
    })
    .toBe(true);
});

test("a crewmate whose Codex sign-in is refused stops on a card that offers the sign-in or a move", async () => {
  test.setTimeout(5 * 60_000);
  const page = await launch(refuseCrewSignIn);
  await say(page, `${SPAWN_PROMPT_MARKER} ${CREW_TITLE}`);
  const signIn = () =>
    page.evaluate(
      async (title) =>
        (await window.infinitary.cards.list()).filter((card) => card.title === title),
      PROVIDER_SIGN_IN_TITLE,
    );
  await expect.poll(async () => (await signIn()).length, { timeout: 60_000 }).toBe(1);
  const [card] = await signIn();
  expect(card?.id).toBe(crewSignInCardId(card?.taskId ?? ""));
  const shown = shownCard(page, PROVIDER_SIGN_IN_TITLE);
  await expect(shown).toBeVisible({ timeout: 30_000 });
  await expect(shownCardFrame(page).getByText(/Codex, which needs you to sign in/)).toBeVisible();
  await expect(shown.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(shown.getByRole("button", { name: /^Move to / })).toBeVisible();
  await windowShot(page, test.info().outputPath("crewmate-signed-out.png"));
  await staysStopped(page, () => mock.requestBodies().filter(isCrewTurn).length);
});
