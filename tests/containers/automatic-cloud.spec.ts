import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  AUTOMATIC_PROJECT,
  launchAutomaticCloud,
  placedTask,
  TO_CLOUD_QUOTED,
} from "../e2e/automaticCloud";
import * as accounts from "../e2e/cloudAccounts";
import { SPAWN_PROMPT_MARKER } from "../e2e/mockProvider";
import { regionShot } from "../e2e/pictures";
import { promptInput } from "../e2e/prompt";
import { openRecord, openRecordMore, recordCard, recordFact } from "../e2e/rails";
import { toCloudSandbox } from "../e2e/scenarios/automaticCloud";
import { expectNoCard, shownCard, stageAtRest } from "../e2e/stack";
import { scratchDir } from "../helpers/scratchDirs";
import { CloudStandIn, KEY } from "../worker-environments/cloudStandIn";
import {
  LEAVING_BY_CARD_TITLE,
  LEAVING_REPORT,
  LEAVING_TITLE,
  LEFT_REPORT,
  leavingCrew,
} from "./containerCrew";
import { awaitReport } from "./crewTask";
import { containers, RUNTIME } from "./runtime";

/**
 * Automatic starts a task in a cloud sandbox on a standing direction's word
 * (docs/helper/runs-on-a-cloud-sandbox.md, "When Automatic picks it").
 * INF-24121's approved plan: a sandbox is one more place Automatic compares,
 * "only where a direction of yours says so"; the Runs on row says Cloud
 * sandbox and quotes the direction; and a task Automatic sent there whose
 * sandbox lacks something moves back by itself, with no card; an account that
 * is paused takes none, and the task starts on a computer. The app,
 * Secrets' own code and git are real; the provider is its published requests
 * answered on this computer, each machine a container, and the models are
 * scripted.
 */
test("Automatic starts a task in a cloud sandbox where a direction sends it, and brings it back by itself when the sandbox lacks something", async () => {
  test.setTimeout(8 * 60_000);
  const before = containers();
  const standIn = new CloudStandIn(RUNTIME);
  const provider = await standIn.open(scratchDir("infinitary-cloud-ssh-"));
  const launched = await launchAutomaticCloud({
    provider,
    scenarios: [toCloudSandbox([]), leavingCrew(new Map())],
  });
  const { app, page } = launched;
  /** The mock first mate reads the project from the message, whose words become the task's title. */
  const titled = (words: string) => `${words}, in ${AUTOMATIC_PROJECT}`;
  const staying = titled(LEAVING_TITLE);
  const leaving = titled(LEAVING_BY_CARD_TITLE);
  const start = async (title: string) => {
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await input.press("Enter");
  };
  const chose = m.placeDirectedChose({
    computer: m.placeCloudSandbox(),
    direction: TO_CLOUD_QUOTED,
  });
  try {
    await accounts.typeE2bKey(await accounts.openE2bForm(app, page), KEY);
    await expect(accounts.cloudRow(page, "e2b")).toBeVisible();
    await page.keyboard.press("Escape");

    await test.step("the first task starts here, and its card's Allow lets the next ones go there", async () => {
      const first = titled("sort the glossary");
      await start(first);
      const ask = shownCard(
        page,
        m.cardCloudAskTitle({ project: AUTOMATIC_PROJECT, provider: "E2B" }),
      );
      await expect(ask).toBeVisible({ timeout: 60_000 });
      // Before the yes, which a task that still waits for room here would follow to the sandbox.
      await expect.poll(async () => (await placedTask(page, first))?.started).toBe(true);
      expect(standIn.machines.size).toBe(0);
      await ask.getByRole("button", { name: m.cardCloudAskAllow(), exact: true }).click();
      // The press is sent once its time for Undo is over, and the next task needs the yes saved.
      await expectNoCard(
        page,
        m.cardCloudAskTitle({ project: AUTOMATIC_PROJECT, provider: "E2B" }),
      );
    });

    await test.step("the next starts there, lacks something, and goes on here with no card", async () => {
      // First, since `leavingCrew` reads a later task's prompt, which names the tasks before it.
      await start(leaving);
      await awaitReport(page, leaving, LEFT_REPORT);
      const task = await placedTask(page, leaving);
      expect(task?.lines).toContainEqual(expect.stringContaining(chose));
      expect(task?.runsOn ?? "").not.toContain(m.recordRunsOnCloud());
      await expectNoCard(page, m.cardSandboxLacksTitle({ task: leaving }));
      await expect.poll(() => standIn.machines.size, { timeout: 60_000 }).toBe(0);
    });

    await test.step("one that lacks nothing stays there, and its record quotes the direction", async () => {
      await start(staying);
      const key = await awaitReport(page, staying, LEAVING_REPORT);
      expect(standIn.machines.size).toBe(1);
      const task = await placedTask(page, staying);
      expect(task?.lines).toContainEqual(expect.stringContaining(chose));
      await openRecord(page, key, task?.id ?? "");
      await openRecordMore(page);
      await expect(recordFact(page, "runs-on")).toContainText(m.recordRunsOnCloud());
      await expect(recordFact(page, "computer-choice")).toContainText(chose);
      const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
      if (evidence) {
        await recordFact(page, "computer-choice").evaluate((row) => row.scrollIntoView());
        await stageAtRest(page);
        await regionShot(recordCard(page), join(evidence, "after-record-runs-on.png"));
      }
    });

    await test.step("while the account is paused, a task the direction covers starts here and nothing asks", async () => {
      await accounts.pauseCloud(app, page, "E2B");
      const title = titled("reword the intro");
      await start(title);
      await expect
        .poll(async () => (await placedTask(page, title))?.started, { timeout: 60_000 })
        .toBe(true);
      expect((await placedTask(page, title))?.runsOn ?? "").not.toContain(m.recordRunsOnCloud());
      expect(standIn.machines.size).toBe(1);
    });
  } finally {
    await launched.close();
    await standIn.close();
  }
  await expect.poll(containers, { timeout: 30_000 }).toEqual(before);
});
