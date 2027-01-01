import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CloudConnectionStore } from "../../src/core/storage/cloudConnectionStore";
import { CloudSpendingStore } from "../../src/core/storage/cloudSpendingStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { seedProject } from "../../src/core/workspace/seedProject";
import type { CloudProvider } from "../../src/shared/cloudSandboxes";
import type { DeviceGrant } from "../../src/shared/devices";
import { CLOUD } from "../../src/shared/runsIn";
import { clusterFixture } from "./clusterFixture";

const HOUR_MS = 3_600_000;

/** A second account at E2B, so that two accounts of one provider are there to share its group. */
const ACCOUNTS = [
  { id: "e2b", provider: "e2b", ref: "key-e2b" },
  { id: "e2b-2", provider: "e2b", name: "E2B for the shop", ref: "key-e2b-2" },
  { id: "boat", provider: "boat", ref: "key-boat" },
] as const satisfies { id: string; provider: CloudProvider; name?: string; ref: string }[];

/**
 * Where each crewmate works: a computer's place in the fixture's counts, an
 * account's id, or null for one set to the cloud whose provider is not picked yet.
 */
export const CLOUD_CREW = [
  { id: "web-home", repo: "repo-web", at: 0 },
  { id: "shop-home", repo: "repo-shop", at: 0 },
  { id: "web-studio", repo: "repo-web", at: 1 },
  { id: "web-e2b", repo: "repo-web", at: "e2b" },
  { id: "shop-e2b", repo: "repo-shop", at: "e2b-2" },
  { id: "shop-boat", repo: "repo-shop", at: "boat" },
  { id: "web-boat", repo: "repo-web", at: "boat" },
  { id: "web-unpicked", repo: "repo-web", at: null },
] as const;

type CloudCrewId = (typeof CLOUD_CREW)[number]["id"];

/**
 * Two projects' crew on this computer, on a work computer and in sandboxes of
 * three accounts at two cloud providers. The sandboxes are the records a start
 * at a provider leaves, so no provider is asked for anything; `stopsIn` is how
 * long after now each named one's lease ends, an hour for the rest, and `crew`
 * keeps only some, with a work computer and a project only where one needs it.
 */
export function cloudCrewFixture(
  peers?: DeviceGrant[],
  stopsIn: Partial<Record<CloudCrewId, number>> = {},
  crew: readonly CloudCrewId[] = CLOUD_CREW.map(({ id }) => id),
): string {
  let ids: (string | undefined)[] = [];
  const seated = CLOUD_CREW.filter(({ id }) => crew.includes(id));
  const dir = clusterFixture(
    seated.some(({ at }) => at === 1) ? [0, 0] : [0],
    peers,
    (_tasks, deviceIds) => {
      ids = deviceIds;
    },
  );
  const db = openDatabase(dir);
  const repos = new Map(
    [
      { id: "repo-web", name: "website", path: join(dir, "website"), addedAt: 1 },
      { id: "repo-shop", name: "shop", path: join(dir, "shop"), addedAt: 2 },
    ]
      .filter(({ id }) => seated.some(({ repo }) => repo === id))
      .map((project) => [project.id, seedProject(db, project)]),
  );
  const accounts = new CloudConnectionStore(db);
  for (const account of ACCOUNTS) accounts.add(account);
  const spending = new CloudSpendingStore(db);
  const tasks = new TaskService({ db, strict: true, repos: { get: (id) => repos.get(id) } });
  for (const { id, repo, at } of seated) {
    const worktreeDir = join(dir, "crew", id);
    mkdirSync(worktreeDir, { recursive: true });
    const seed = { id, title: `Work ${id}`, repoId: repo };
    const outcome = "Waiting for the captain.";
    if (typeof at === "number") {
      const deviceId = ids[at];
      const sessionFile = deviceId ? `placed-${id}.jsonl` : undefined;
      seedTask(tasks, { ...seed, status: "idle", worktreeDir, deviceId, sessionFile, outcome });
      continue;
    }
    // Its claim is what settles that it runs in the cloud, as a queued task's start does.
    seedTask(tasks, {
      ...seed,
      status: "queued",
      shape: { kind: "implement", runs_on_ask: CLOUD },
    });
    tasks.starts.claimForDispatch(id);
    tasks.starts.dispatch(id, {
      workspace: { repoDir: "", worktreeDir, branch: "" },
      accountId: null,
      assignee: "crewmate",
    });
    tasks.turns.recordReport(id, { text: outcome });
    tasks.turns.setActivity(id, "idle");
    if (tasks.get(id)?.runsIn !== CLOUD) throw new Error(`${id} does not run in the cloud`);
    if (at === null) continue;
    const price = { hour: 0.1, afterLease: 0 };
    if (!spending.reserve(at, `${id}-0a1b2c3d`, price, stopsIn[id] ?? HOUR_MS).ok)
      throw new Error(`${at} has no room left for ${id}`);
  }
  db.close();
  return dir;
}
