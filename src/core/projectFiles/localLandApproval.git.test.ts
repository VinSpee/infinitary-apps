/**
 * In a project that lives only on the computer, a project file change the
 * app lands takes effect at the next read, whether the captain's merge
 * click or the app on its own sent the land (INF-14971; INF-14974, the
 * captain's words: "Autonomy merges should count the same as merges I
 * clicked myself"), and one that reached the default branch outside the
 * app waits for Apply (docs/project-files.md, "Which text runs").
 *
 * Real git, the real local land (`WorkspaceService.landTaskWork`), the
 * facts a settle records for it (`localLandFacts`), the task record's
 * change receipts and the real reader of a repository's settings file, as
 * the home wires them (`homeAutomation.ts`). Two bounded checks:
 *
 * - every branch of one or two commits, each changing the settings file
 *   or not, landed into a default branch left as it was, moved by an
 *   unrelated commit, moved by a commit changing the file, or already
 *   holding the branch merged by hand, with the folder on the default
 *   branch or on another, by the captain's click or not;
 * - every sequence of up to three lands of one change kept open between
 *   them, each by the captain's click or not.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RepoView } from "@shared/repos";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { localLandFacts } from "../orchestrator/localLandReceipt";
import { Scheduler } from "../orchestrator/scheduler";
import { appPathsFor } from "../paths";
import { ChangeStore } from "../storage/changeStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { cleanupsSettled } from "../workspace/git";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { WorkspaceService } from "../workspace/workspaceService";
import { captainMergeCommits } from "./captainMerges";
import { ProjectFileRules } from "./projectFileRules";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// A local merge leaves the app's cleanup of the project running, and the
// file's end removes the folders, so it waits for that cleanup first.
afterAll(cleanupsSettled);

const SETTINGS = ".infinitary/settings.json";
const BASE_SCOPE = "The harbour tide tables.";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
    { encoding: "utf8" },
  ).trim();
}

/**
 * The settings file with its scope two lines from its rigor, so a branch
 * that changes one and a default branch that changes the other merge
 * without a conflict.
 */
function settingsFile(scope: string, rigor: string): string {
  return `{\n  "scope": ${JSON.stringify(scope)},\n\n\n  "rigor": ${JSON.stringify(rigor)}\n}\n`;
}

let template: string | undefined;

/** A project folder on main whose first commit holds the settings file; one made per file, copied per case. */
function project(): string {
  if (!template) {
    template = scratchDir("infinitary-local-land-template-");
    git(template, "init", "--initial-branch=main");
    git(template, "config", "maintenance.auto", "false");
    // The land's merge commit is the app's own git call, with no identity
    // of its own: it takes the folder's, as on a person's computer, since a
    // CI runner has none to lend it.
    git(template, "config", "user.name", "Test");
    git(template, "config", "user.email", "test@localhost");
    mkdirSync(join(template, ".infinitary"));
    writeFileSync(join(template, SETTINGS), settingsFile(BASE_SCOPE, "quick"));
    git(template, "add", "-A");
    git(template, "commit", "-m", "init");
  }
  const dir = scratchDir("infinitary-local-land-");
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(template, dir, { recursive: true });
  return dir;
}

const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-local-land-data-")));

/**
 * The registry, task record and reader over one project folder, its first
 * read's waiting settings applied, as the captain's Apply leaves them.
 */
async function world(dir: string) {
  const db = freshDatabase();
  cleanups.push(() => db.close());
  const registry = new RepoRegistry(db, scratchDir("infinitary-fleet-"));
  seedProject(db, { id: "harbour", name: "harbour", path: dir, setupKind: "adopt", key: "HAR" });
  const tasks = new TaskService({ db, strict: true, now: () => NOW });
  // A reader over the change records, whose one writer is the task records.
  const changes = new ChangeStore(db);
  const reader = new ProjectFileRules({
    scheduler: new Scheduler({
      store: new ScheduleStore(db),
      notify: () => null,
      broadcastEvent: () => {},
      now: () => NOW,
    }),
    repositories: () => [{ id: "harbour", name: "harbour", path: dir }],
    projectOf: (repoId) => registry.projectOf(repoId),
    head: async (folder) => git(folder, "rev-parse", "main"),
    captainMerges: (repoId) => captainMergeCommits(changes.list(), repoId),
    notify: () => {},
    now: () => NOW,
    zone: () => "America/Los_Angeles",
    settings: {
      applied: (repoId) => registry.fileSettings(repoId),
      apply: (repoId, commit, settings) => {
        registry.applyFileSettings(repoId, commit, settings);
      },
      wait: (repoId, pending) => registry.waitFileSettings(repoId, pending),
    },
  });
  await reader.read("harbour", { fetch: false });
  await reader.applySettings("harbour", git(dir, "rev-parse", "main"));
  const view = () => registry.get("harbour") as RepoView;
  expect(view().scope).toBe(BASE_SCOPE);
  expect(view().fileSettings?.pending).toBeUndefined();
  const read = () => reader.read("harbour", { fetch: false });
  return { tasks, view, read };
}

/** A local-only task on `branch`, as a started task's record names it. */
function startTask(tasks: TaskService, id: string, branch: string) {
  seedTask(tasks, { id, title: "Chart the tides", status: "idle", repoId: "harbour", branch });
  seedDelivery(tasks, id, { mode: "local-only" });
}

/** A commit on the checked-out branch: a new scope in the settings file, or another file (notes.txt unless named). */
function commit(
  dir: string,
  change: { scope: string; rigor?: string } | { other: string; file?: string },
) {
  if ("other" in change) writeFileSync(join(dir, change.file ?? "notes.txt"), `${change.other}\n`);
  else writeFileSync(join(dir, SETTINGS), settingsFile(change.scope, change.rigor ?? "quick"));
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "other" in change ? "notes" : "settings");
}

/** Lands the branch as a settle does, recording its facts on the task as the settle's close or its kept-open evidence. */
async function land(
  tasks: TaskService,
  taskId: string,
  dir: string,
  branch: string,
  byCaptain: boolean,
  close: boolean,
) {
  const head = git(dir, "rev-parse", branch);
  const { mode, landed } = await workspace.landTaskWork({ taskId, cwd: dir, branch, repoDir: dir });
  const facts = { landedMode: mode, landedHead: head, ...localLandFacts(landed, byCaptain) };
  if (close)
    tasks.close(taskId, {
      status: "done",
      reason: "landed",
      actor: byCaptain ? "captain" : "firstmate",
      delivery: facts,
    });
  else tasks.delivery.recordChangeEvidence(taskId, { ...facts, ciAt: NOW });
}

const STATES = ["unmoved", "moved", "moved-settings", "by-hand"] as const;
type State = (typeof STATES)[number];

/**
 * Every branch of one or two commits, each changing the settings file (true)
 * or not, with at least one that does. Two is enough to hold a commit that
 * changes the file before the one a fast-forward leaves the branch at.
 */
function branchShapes(): boolean[][] {
  const shapes: boolean[][] = [];
  for (let length = 1; length <= 2; length++)
    for (let bits = 1; bits < 1 << length; bits++)
      shapes.push(Array.from({ length }, (_, i) => Boolean(bits & (1 << i))));
  return shapes;
}

describe("a local land's project file changes", () => {
  it("take effect at the next read only when the app landed every commit that changed the file, whoever sent the land, over every case up to two commits", {
    timeout: 120_000,
  }, async () => {
    const shapes = branchShapes();
    expect(shapes).toHaveLength(1 + 3);
    // Every case runs, and each wrong one is named, so a failure shows the whole pattern.
    const wrong: string[] = [];
    let cases = 0;
    for (const shape of shapes)
      for (const state of STATES)
        for (const folder of ["on main", "elsewhere"] as const)
          for (const byCaptain of [true, false]) {
            const name = `${shape.map((touches) => (touches ? "S" : "o")).join("")} ${state} folder ${folder} ${byCaptain ? "captain" : "not captain"}`;
            const dir = project();
            const { tasks, view, read } = await world(dir);
            startTask(tasks, "tides", "inf/tides");
            git(dir, "checkout", "-q", "-b", "inf/tides");
            let scope = BASE_SCOPE;
            for (const [i, touches] of shape.entries()) {
              if (touches) scope = `The harbour tide tables, revision ${i}.`;
              commit(dir, touches ? { scope } : { other: `note ${i}` });
            }
            git(dir, "checkout", "-q", "main");
            const moved: Record<State, () => void> = {
              unmoved: () => {},
              moved: () => commit(dir, { other: "a teammate's note", file: "teammate.txt" }),
              "moved-settings": () => commit(dir, { scope: BASE_SCOPE, rigor: "reviewed" }),
              "by-hand": () => git(dir, "merge", "-q", "--ff-only", "inf/tides"),
            };
            moved[state]();
            if (folder === "elsewhere") git(dir, "checkout", "-q", "-b", "chapter-1");
            await land(tasks, "tides", dir, "inf/tides", byCaptain, true);
            await read();

            // The land's sender changes nothing: only a commit that reached
            // the default branch outside the app holds the change back.
            const applies = state === "unmoved" || state === "moved";
            const expected = `${applies ? scope : BASE_SCOPE} / ${applies ? "nothing waits" : `waits at ${git(dir, "rev-parse", "main")}`}`;
            const pending = view().fileSettings?.pending?.commit;
            const seen = `${view().scope} / ${pending ? `waits at ${pending}` : "nothing waits"}`;
            if (seen !== expected) wrong.push(`${name}: ${seen}, not ${expected}`);
            for (const cleanup of cleanups.splice(0)) cleanup();
            cases++;
          }
    expect(wrong).toEqual([]);
    expect(cases).toBe(4 * 4 * 2 * 2);
  });

  it("take effect after each land of a change kept open, whoever sent each land, over every sequence of up to three lands", {
    timeout: 45_000,
  }, async () => {
    let cases = 0;
    for (let length = 1; length <= 3; length++)
      for (let bits = 0; bits < 1 << length; bits++) {
        const clicks = Array.from({ length }, (_, i) => Boolean(bits & (1 << i)));
        const dir = project();
        const { tasks, view, read } = await world(dir);
        startTask(tasks, "tides", "inf/tides");
        const scopes = clicks.map((_, i) => `The harbour tide tables, land ${i}.`);
        for (const [i, byCaptain] of clicks.entries()) {
          git(dir, "checkout", "-q", ...(i === 0 ? ["-b"] : []), "inf/tides");
          commit(dir, { scope: scopes[i] as string });
          git(dir, "checkout", "-q", "main");
          await land(tasks, "tides", dir, "inf/tides", byCaptain, i === clicks.length - 1);
          await read();
          // Each land takes effect at once, so a later land never inherits
          // an earlier one's waiting change.
          const name = `${clicks.map((click) => (click ? "captain" : "not")).join(", ")}, after land ${i}`;
          expect(view().scope, name).toBe(scopes[i]);
          expect(view().fileSettings?.pending?.commit, name).toBeUndefined();
        }
        for (const cleanup of cleanups.splice(0)) cleanup();
        cases++;
      }
    expect(cases).toBe(2 + 4 + 8);
  });
});
