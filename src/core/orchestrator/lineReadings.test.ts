import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { appPathsFor } from "../paths";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { seedProject } from "../workspace/seedProject";
import { WorkspaceService } from "../workspace/workspaceService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const started = vi.hoisted(() => ({ gits: [] as string[], now: 0, most: 0 }));
vi.mock("../workspace/gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("../workspace/gitProcess")>();
  return {
    ...real,
    runGitProcess: async (...asked: Parameters<typeof real.runGitProcess>) => {
      started.gits.push(JSON.stringify(asked[1]));
      started.now += 1;
      started.most = Math.max(started.most, started.now);
      try {
        return await real.runGitProcess(...asked);
      } finally {
        started.now -= 1;
      }
    },
  };
});

const CHANGES = 12;
/** One git for each of three readings, and the one that reads the name of the branch the cards show. */
const FEW = 4;

/**
 * INF-25658: every minute the app drew its open cards and counted each one's lines again, 54
 * changes together: 102 gits at once, 201 of 370 exact repeats, and a batch waited 19 minutes.
 */
it("counts many cards' lines a few gits at a time, asks nothing twice, and asks almost nothing while nothing moved", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-line-readings-")));
  const repoDir = await workspace.ensureDefaultRepo();
  const main = await git(repoDir, ["rev-parse", "HEAD"]);
  const commit = (title: string, on: string, tree = `${main}^{tree}`) =>
    git(repoDir, ["commit-tree", tree, "-p", on, "-m", title]);
  const versions: string[] = [];
  for (const version of ["first", "second", "third"]) versions.push(await commit(version, main));

  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  seedProject(db, {
    id: "meter",
    name: "meter",
    path: repoDir,
    origin: "https://github.com/acme/meter.git",
    delivery: "queue-pr",
  });
  const batch = {
    line: [],
    endedVersions: versions.map((head) => ({ head, tasks: [] })),
  };
  const facts = new SettleFacts(
    {
      tasks,
      workspace,
      repos: { get: () => ({ id: "meter", name: "meter", path: repoDir, batch }) },
    } as unknown as CrewSupervisorOptions,
    { now: () => 3_000, taskDelivery: () => "queue-pr", reviewOpen: () => false },
  );
  const ids = Array.from({ length: CHANGES }, (_, place) => `change-${place}`);
  for (const id of ids) {
    const worktreeDir = join(scratchDir("infinitary-line-readings-copy-"), id);
    mkdirSync(worktreeDir);
    const branch = `inf/${id}`;
    seedTask(tasks, {
      id,
      title: id,
      status: "idle",
      repoId: "meter",
      repoDir,
      branch,
      worktreeDir,
    });
    seedDelivery(tasks, id, {
      mode: "queue-pr",
      headSha: await commit(id, versions[1] as string),
    });
  }
  const counts = vi.spyOn(workspace, "changeLines");
  /** Draws every card, as the minute's pass does, and answers the gits its readings ran. */
  const pass = async () => {
    Object.assign(started, { gits: [], most: 0 });
    counts.mockClear();
    for (const id of ids) facts.strip(id);
    const counted = { type: "fulfilled", value: { base: versions[1], added: 0, deleted: 0 } };
    await expect
      .poll(() => counts.mock.settledResults, { timeout: 8_000 })
      .toEqual(ids.map(() => counted));
    return { gits: started.gits, most: started.most };
  };

  const first = await pass();
  expect(first.most).toBeLessThanOrEqual(FEW);
  for (const id of ids)
    await expect.poll(() => tasks.get(id)?.delivery?.changeLines?.base).toBe(versions[1]);

  await git(repoDir, ["update-ref", "refs/heads/main", await commit("main moved on", main)]);
  const moved = await pass();
  expect(moved.most).toBeLessThanOrEqual(FEW);
  expect(moved.gits.filter((asked, place) => moved.gits.indexOf(asked) !== place)).toEqual([]);

  const still = await pass();
  expect(still.gits.length).toBeLessThanOrEqual(CHANGES / 2);
}, 15_000);
