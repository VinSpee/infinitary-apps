import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { type KeyedService, keyedService } from "../helpers/keyedServices";
import {
  AUTOMATIC_PROJECT,
  launchAutomaticCloud,
  placedTask,
  TO_CLOUD_QUOTED,
} from "./automaticCloud";
import { cloudRow, openE2bForm, typeE2bKey } from "./cloudAccounts";
import type { LaunchedApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { toCloudSandbox } from "./scenarios/automaticCloud";
import { expectNoCard, shownCard, shownCardFrame, stageAtRest } from "./stack";

/**
 * A standing direction sends work to a cloud sandbox and the project is on
 * Automatic (docs/helper/runs-on-a-cloud-sandbox.md, "When Automatic picks
 * it"). INF-24121's approved plan: "If the limit is used up or the yes is
 * missing, Automatic picks a computer", "A task that Automatic picked for the
 * cloud starts on a computer, so only a task you named waits for you", and
 * "Automatic stops asking about that project until you bring it up".
 *
 * Real: the app, the direction, the question as sent, the start, the card and
 * the records. E2B is a local server that takes one key and makes no machine,
 * and the models are the mock provider's; a task Automatic does start in a
 * machine is `tests/containers/automatic-cloud.spec.ts`'s.
 */

const KEY = "e2b_invented-key-for-the-journey";
const ASK = m.cardCloudAskTitle({ project: AUTOMATIC_PROJECT, provider: "E2B" });

let stand: KeyedService;
let launched: LaunchedApp;
const asked: string[] = [];
test.beforeEach(async () => {
  asked.length = 0;
  stand = await keyedService("e2b", KEY);
  launched = await launchAutomaticCloud({
    provider: stand.url,
    scenarios: [toCloudSandbox(asked)],
  });
});
test.afterEach(async () => {
  await launched.close();
  await stand.close();
});

const startsHere = async (page: Page, title: string) => {
  const input = promptInput(page);
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await input.press("Enter");
  await expect
    .poll(async () => (await placedTask(page, title))?.started, { timeout: 60_000 })
    .toBe(true);
  expect((await placedTask(page, title))?.runsOn ?? "").not.toContain(m.recordRunsOnCloud());
};

test("a task a direction sends to a cloud sandbox starts on a computer while none is connected or allowed, and one card asks until it is told to stop", async () => {
  test.setTimeout(180_000);
  const { app, page } = launched;

  await test.step("with no provider connected, the model is told of no sandbox and nothing asks", async () => {
    await startsHere(page, `Repair links in the ${AUTOMATIC_PROJECT} docs`);
    expect(asked.length).toBeGreaterThan(0);
    for (const question of asked) expect(question).not.toContain("cansandbox");
    await expectNoCard(page, ASK);
  });

  await typeE2bKey(await openE2bForm(app, page), KEY);
  await expect(cloudRow(page, "e2b")).toBeVisible();
  await page.keyboard.press("Escape");

  const title = `Reword the ${AUTOMATIC_PROJECT} install page`;
  await test.step("once one is, the task still starts here, and a card quotes the direction that would send it there", async () => {
    await startsHere(page, title);
    expect(asked.at(-1)).toContain("cansandbox");
    await expect(shownCard(page, ASK)).toBeVisible({ timeout: 30_000 });
    const body = shownCardFrame(page).locator("body");
    await expect(body).toContainText(
      m.cardCloudAskAutomatic({ direction: TO_CLOUD_QUOTED, task: title }),
    );
    await expect(body).toContainText(m.cardCloudAskStops());
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) {
      await stageAtRest(page);
      await regionShot(shownCard(page, ASK), join(evidence, "after-ask-card.png"));
      await heroShot(app, page, { region: shownCard(page, ASK), name: "automatic-cloud-sandbox" });
    }
  });

  await test.step("Run on a computer ends it: the project's next task starts here and nothing asks", async () => {
    await shownCard(page, ASK)
      .getByRole("button", { name: m.cardCloudAskComputer(), exact: true })
      .click();
    await expectNoCard(page, ASK);
    await startsHere(page, `Sort the ${AUTOMATIC_PROJECT} glossary`);
    await expectNoCard(page, ASK);
    expect(stand.asked.filter(({ method }) => method !== "GET")).toEqual([]);
  });
});
