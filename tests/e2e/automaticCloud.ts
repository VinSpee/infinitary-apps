import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { KnowledgeStore } from "../../src/core/storage/knowledgeStore";
import { AUTOMATIC_COMPUTER } from "../../src/shared/placement";
import { scratchDir } from "../helpers/scratchDirs";
import { seedRepo } from "./githubStub";
import { placeModels, xaiWorld } from "./grokWorld";
import type { LaunchedApp } from "./launch";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID } from "./mockModels";
import type { Scenario } from "./mockProvider";
import { holdCpuBusy, homeReading, replayedCpu } from "./placementCpu";
import { replayedMemory, replayMemoryWithRoom } from "./placementMemory";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { launchSecrets } from "./secretsHarness";

export const AUTOMATIC_PROJECT = "meterlab";
// e2e-typed-words: the person's own direction, in their words
export const TO_CLOUD = "Run docs work in a cloud sandbox.";
// e2e-typed-words: the same direction as a quote gives it, without its closing full stop
export const TO_CLOUD_QUOTED = "Run docs work in a cloud sandbox";

/**
 * The app with one project on Automatic, one standing direction that sends
 * work to a cloud sandbox, and the person's own model answering decisions.
 */
export async function launchAutomaticCloud({
  provider,
  scenarios,
}: {
  /** Where the provider's stand-in listens. */
  provider: string;
  /** With one that answers the computer question. */
  scenarios: Scenario[];
}): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-automatic-cloud-");
  const { repoDir: path } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  const repoId = "repo-meterlab";
  seedProject(db, {
    id: repoId,
    path,
    name: AUTOMATIC_PROJECT,
    setupKind: "clone",
    // No sign-in is needed there, so a task may come back to this computer.
    origin: `https://git.example.test/o/${AUTOMATIC_PROJECT}.git`,
    runsOn: AUTOMATIC_COMPUTER,
    delivery: "local-only",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  const now = Date.now();
  const knowledge = KnowledgeStore.open(join(userDataDir, "knowledge"));
  knowledge.saveDirection(
    {
      id: "d:docs-in-the-cloud",
      scope: repoId,
      text: TO_CLOUD,
      origin: "captain-turn",
      revision: 1,
      retired: false,
      createdAt: now,
      updatedAt: now,
    },
    "publish",
    "The captain's words.",
  );
  knowledge.close();
  // A sandbox is a place only for work whose model is known before it starts,
  // which a computer's own default never is: a placed model serves these.
  const world = xaiWorld(userDataDir);
  const launched = await launchSecrets({
    scenarios,
    userDataDir,
    modelsJson: world.modelsJson,
    env: { INFINITARY_CLOUD_SANDBOX_URL: provider, INFINITARY_QUOTA_FIXTURE_DIR: world.quotaDir },
  });
  // The runner's own load is not this journey's: with no room here the first task waits, the
  // person's yes then rightly sends it to a sandbox too, and a later step counts its machine.
  await (await holdCpuBusy(launched))();
  await replayMemoryWithRoom(launched);
  await expect
    .poll(() => homeReading(launched), { timeout: 90_000 })
    .toMatchObject({
      status: "fresh",
      observation: { cpu: replayedCpu("available"), memory: replayedMemory() },
    });
  await placeModels(launched.page);
  await launched.page.evaluate(
    (offering) =>
      window.infinitary.models.setDecisions({
        version: 1,
        answerer: { kind: "adapted", offering },
        egress: {},
      }),
    `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
  );
  return launched;
}

/** The task with this title, as its record has it: where it runs and why, and its timeline. */
export const placedTask = (page: Page, title: string) =>
  page.evaluate(async (title) => {
    const { tasks } = await window.infinitary.tasks.board();
    const task = tasks.find((one) => one.title.includes(title));
    if (!task) return undefined;
    const { events, runsOn, startedAt } = await window.infinitary.tasks.detail(task.id);
    return {
      id: task.id,
      key: task.key,
      started: startedAt !== null,
      runsOn: runsOn?.label,
      reason: runsOn?.reason,
      lines: events.map((event) => event.text),
    };
  }, title);
