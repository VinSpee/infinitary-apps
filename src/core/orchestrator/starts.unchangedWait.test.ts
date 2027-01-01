/**
 * A start that waits and looks again (`QueuedStarts`), on the real supervisor,
 * router, placed-work scores and Automatic placement: the other computer, its
 * sign-in, the resource readings and the crewmate are stand-ins.
 *
 * Intent, outside issue #2467: a task that waits must not grow the record with
 * a routing row at every look, and a slow read of that record must not make a
 * computer in reach read as unknown.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DeviceView } from "@shared/devices";
import {
  AUTOMATIC_COMPUTER,
  PLACEMENT_FACTS_ORDER,
  PLACEMENT_FACTS_SINCE,
} from "@shared/placement";
import type { ComputerSignIns } from "@shared/signIns";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { choiceOver, computerSelectors } from "../../../tests/helpers/accountSelectors";
import { facts, reading } from "../../../tests/helpers/automaticPlacementWorld";
import { fakeCrewmate, reboot } from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { AutomaticPlacement } from "../placed/automaticPlacement";
import type { ComputerResourceFeed } from "../placed/computerResourceFeed";
import type { CrewMachines } from "../placed/crewMachines";
import { memoryUsedBytes } from "../placed/memoryUsed";
import type { WorkDevices } from "../placed/workDevices";
import { buildModelsCatalog } from "../quota/catalog";
import { RECORD_READER_TIMEOUTS } from "../recordReads/recordReader";
import { actualComputerPool } from "../routing/computerPool";
import {
  type PlacedWorkAnswer,
  type PlacedWorkRead,
  PlacedWorkScores,
} from "../routing/placedWork";
import { Router } from "../routing/router";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import type { WorkspaceService } from "../workspace/workspaceService";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

vi.setConfig({ testTimeout: 20_000 });

const MINI = "875ece86-3e09-4c54-a108-15fafad9b31b";
const SOL = { provider: "openai-codex", id: "gpt-6-sol", name: "Codex" };
const NO_WORK: PlacedWorkAnswer = {
  data: { work: [], samples: [], charges: {} },
  prices: {},
  learning: { readings: [], cycles: [] },
};

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.parse("2026-12-29T09:00:00-08:00"),
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const allowance = (accountId: string) => ({
  fetchedAt: Date.now(),
  generatedAt: new Date().toISOString(),
  providers: [
    {
      provider: "codex",
      accountId,
      label: "Codex",
      status: "ok" as const,
      stale: false,
      windows: [
        {
          id: "weekly",
          label: "Weekly",
          percentRemaining: 60,
          windowSeconds: 604_800,
          resetsAtMs: Date.now() + 3 * 86_400_000,
        },
      ],
    },
  ],
});
const signInsThere = () =>
  ({
    providers: [],
    accounts: [
      {
        id: "seat-mini",
        providerId: SOL.provider,
        kind: "subscription_oauth",
        label: "Codex",
        enabled: true,
        connected: true,
        pinned: false,
        createdAt: 1,
      },
    ],
    quota: allowance("seat-mini"),
    served: [{ accountId: "seat-mini", models: [{ provider: SOL.provider, id: SOL.id }] }],
  }) as unknown as ComputerSignIns;

/** This computer and an idle Mac mini in reach, with one project on Automatic. */
async function home(read: (input: PlacedWorkRead) => Promise<PlacedWorkAnswer>) {
  const dir = scratchDir("infinitary-unchanged-wait-");
  const db = openInMemoryDatabase();
  const paths = appPathsFor(dir);
  const tasks = new TaskService({ db, strict: true });
  const settings = new SettingsStore(db);
  const decisions = new DecisionStore(db);
  const router = new Router({
    settings,
    decisions,
    placedWork: new PlacedWorkScores(db, settings, read),
    quota: {
      latestModels: () =>
        buildModelsCatalog(
          [SOL],
          allowance("seat-home").providers,
          new Date().toISOString(),
          Date.now(),
        ),
      latest: () => allowance("seat-home"),
    } as unknown as ConstructorParameters<typeof Router>[0]["quota"],
    availableModels: () => [SOL],
  });
  const observation = reading(1);
  if (observation.status !== "sampled") throw new Error("no captured reading");
  const room = {
    status: "fresh" as const,
    observation,
    ageMs: 0,
    memoryUsedBytes: memoryUsedBytes(observation.memory),
  };
  const repos = new RepoRegistry(db, paths.fleetDir);
  const mini = {
    id: MINI,
    kind: "work",
    name: "Mac mini",
    pairedAt: Date.parse("2026-11-19T18:00:00Z"),
  } as DeviceView;
  const automaticPlacement = new AutomaticPlacement({
    selectors: () => computerSelectors(signInsThere),
    tasks,
    resources: {
      onSample: () => () => {},
      readCurrent: async () => {},
      readNext: async () => {},
      snapshot: () => ({
        computers: [null, MINI].map((computerId) => ({ computerId, reading: room })),
      }),
      sampledAt: () => undefined,
    } as unknown as ComputerResourceFeed,
    work: {
      onWorkDevice: () => () => {},
      inReach: () => true,
      version: () => ({ contract: PLACEMENT_FACTS_SINCE }),
      ask: async (_id: string, order: string) => {
        if (order !== PLACEMENT_FACTS_ORDER) throw new Error(`no ${order} here`);
        return { ...facts, physicalComputerId: "b".repeat(64), signIns: signInsThere() };
      },
    } as unknown as WorkDevices,
    devices: () => [mini],
    router,
    repo: (id) => repos.get(id),
    catalog: () => [SOL] as never,
    running: () => false,
    localFacts: async () => facts,
    home: () => ({ system: "macos", chip: "arm64" }),
  });
  const cwd = join(dir, "work");
  mkdirSync(cwd, { recursive: true });
  const crewmate = () => fakeCrewmate({ model: { provider: SOL.provider, id: SOL.id } });
  const machines = {
    computers: () => [MINI],
    nameOf: () => "the Mac mini",
    placeOf: () => ({ who: "the Mac mini", where: "on the Mac mini" }),
    ready: () => true,
    signInsOf: async () => signInsThere(),
    served: async () =>
      actualComputerPool(
        "the Mac mini",
        signInsThere(),
        [SOL] as never,
        Date.now(),
        choiceOver(MINI, signInsThere()),
      ),
    signInWait: () => undefined,
    accountOf: () => undefined,
    cutOffOf: () => undefined,
    servingAccount: () => undefined,
    takesCheckDeclarations: () => true,
    folders: () => ({
      work: cwd,
      sessions: join(cwd, "sessions"),
      evidence: join(cwd, "evidence"),
      temp: join(cwd, "temp"),
    }),
    prepare: async (_machine: string, id: string) => ({ cwd, branch: `fm/task-${id}` }),
    bringBranchHome: async () => undefined,
    checkedOut: async () => null,
    factories: () => ({
      pi: { backend: "pi", controlProfile: PI_CONTROL_PROFILE, open: async () => crewmate() },
    }),
    sourceFile: async (_machine: string, _id: string, name: string) => join(cwd, name),
    sourceRef: async () => "refs/none",
    install: async () => ({ outcome: "skipped" }),
  } as unknown as CrewMachines;
  const supervisor = reboot(
    {
      paths,
      db,
      repos,
      tasks,
      workspace: {
        createTaskWorktree: async (id: string) => ({
          taskId: id,
          cwd,
          branch: `fm/task-${id}`,
          repoDir: dir,
        }),
        taskBranchName: async (id: string) => `fm/task-${id}`,
        removeTaskWorktree: async () => {},
        installDependencies: async () => ({ outcome: "skipped" }),
      } as unknown as WorkspaceService,
    },
    async () => crewmate(),
    { router, automaticPlacement, machines, now: Date.now },
  );
  const path = join(dir, "ledger");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "--initial-branch=main"], { stdio: "ignore" });
  execFileSync("git", ["-C", path, "remote", "add", "origin", "https://github.com/o/ledger.git"]);
  const { repo } = await repos.setup({ kind: "adopt", path, name: "ledger" });
  repos.setRunsOn(repo.id, AUTOMATIC_COMPUTER);
  repos.configure(repo.id, { placementRequirements: { systems: ["macos"], chips: ["arm64"] } });
  return {
    tasks,
    supervisor,
    queue: (id: string, shape: object = {}) =>
      seedTask(tasks, {
        id,
        title: `Fix the ledger footer ${id}`,
        repoId: repo.id,
        status: "queued",
        shape: { kind: "chore", ...shape },
      }),
    waitOf: (id: string) => tasks.get(id)?.shape?.placement_wait?.words,
    rows: (id: string) =>
      db
        .prepare(
          "SELECT model, bucket, served FROM decisions WHERE task_id = ? AND kind = 'routing' ORDER BY id",
        )
        .all(id),
  };
}

/** Moves the clock in steps, letting real git and promises settle at each. */
async function pass(steps: number, ms: number): Promise<void> {
  for (let step = 0; step < steps; step++) {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(ms);
  }
}

/** One look a minute at every task that waits, as the app's own sweep looks. */
async function look(at: Awaited<ReturnType<typeof home>>, minutes: number): Promise<void> {
  for (let minute = 0; minute < minutes; minute++) {
    void at.supervisor.watch.sweepGates(Date.now());
    await pass(3, 20_000);
  }
}

it("saves one routing row for an hour's wait on a named computer that does not serve the named model, and one more when the wait changes", async () => {
  const at = await home(async () => NO_WORK);
  at.queue("named", { override_model_id: "gpt-7-luna" });
  at.tasks.updateFields("named", { runsOn: { ask: MINI, words: "the Mac mini" } }, "firstmate");
  await look(at, 60);
  expect(at.waitOf("named")).toContain("gpt-7-luna");
  expect(at.rows("named")).toHaveLength(1);
  // The model it now names is served there: it starts, on a decision of its own.
  at.tasks.updateFields("named", { model: SOL.id }, "firstmate");
  await look(at, 1);
  expect(at.rows("named").at(-1)).toMatchObject({ model: SOL.id });
  expect(at.rows("named")).toHaveLength(2);
});

it("saves one routing row while an Automatic task given its computer is held there for an hour, and its start's own once it goes ahead", async () => {
  const at = await home(async () => NO_WORK);
  const updating = vi.spyOn(at.supervisor.updates, "updatingHere").mockReturnValue(true);
  at.queue("held");
  await look(at, 60);
  expect(at.tasks.get("held")).toMatchObject({ status: "open", placement: { snapshot: {} } });
  expect(at.rows("held")).toHaveLength(1);
  updating.mockReturnValue(false);
  await look(at, 1);
  expect(at.tasks.get("held")?.status).toBe("active");
  expect(at.rows("held")).toHaveLength(2);
});

it("leaves no computer unknown to eight Automatic tasks whose reads of placed work are each refused at their limit", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const at = await home((input) =>
    input.rows.length === 0
      ? Promise.resolve(NO_WORK)
      : new Promise((_resolve, reject) =>
          setTimeout(
            () => reject(new Error("the record reader did not answer in time")),
            RECORD_READER_TIMEOUTS.answerMs,
          ),
        ),
  );
  const ids = Array.from({ length: 8 }, (_, each) => `slow-${each}`);
  for (const id of ids) at.queue(id);
  for (const id of ids) void at.supervisor.starts.dispatchQueuedTask(id);
  await pass(480, 250);
  // Each was compared: it started, or it waits for the room the others took.
  const active = ids.filter((id) => at.tasks.get(id)?.status === "active");
  expect(active.length).toBeGreaterThan(1);
  for (const id of ids.filter((each) => !active.includes(each)))
    expect(at.tasks.get(id)?.shape?.placement_wait?.kind, at.waitOf(id)).toBe("room");
});
