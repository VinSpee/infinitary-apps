import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeMoveManifestHeadSchema } from "@shared/homeMove";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { folderGone } from "../orchestrator/missingFolder";
import { appPathsFor } from "../paths";
import { openDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { taskOfBranch } from "../workspace/taskBranches";
import { bringBackStartedWork } from "./startedWork";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
// Real git, every case of the bound one after another.
vi.setConfig({ testTimeout: 120_000 });

/** Where the task's branch was pushed. */
const PUSHED = [
  "where the project lives",
  "the project's fork",
  "its own remote",
  "nowhere",
] as const;
/** What the old home last read as never pushed. */
const UNPUSHED = ["nothing", "commits pushed since", "commits only there"] as const;
/** What stands at the task's own folder path on the new home. */
const PATH = ["free", "taken", "the task's folder", "the task's folder, behind"] as const;
/** What became of the task's project on the new home. */
const PROJECT = ["cloned", "not cloned"] as const;

type Case = {
  pushed: (typeof PUSHED)[number];
  unpushed: (typeof UNPUSHED)[number];
  path: (typeof PATH)[number];
  project: (typeof PROJECT)[number];
};

function everyCase(): Case[] {
  return PROJECT.flatMap((project) =>
    PUSHED.flatMap((pushed) =>
      UNPUSHED.filter((each) => pushed !== "nowhere" || each !== "commits pushed since").flatMap(
        (unpushed) => PATH.map((path) => ({ pushed, unpushed, path, project })),
      ),
    ),
  );
}

/**
 * The rule (#2613), from the need alone: every started task the old home ran
 * goes on in its own folder when that stands here with all its work, is at
 * its pushed commit in a folder of its own again, or is named with
 * why it is not and refused at once, never opened in files an earlier stay
 * left; and one whose commits did not all arrive is named with how
 * many, brought back or not.
 */
const kept = (c: Case) => c.path === "the task's folder";
const back = (c: Case) => kept(c) || (c.project === "cloned" && c.pushed !== "nowhere");
const lost = (c: Case) =>
  !kept(c) &&
  (c.unpushed === "commits only there" || (c.unpushed === "commits pushed since" && !back(c)))
    ? 2
    : 0;

const AS_CREW = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
async function commit(dir: string, message: string): Promise<string> {
  await git(dir, [...AS_CREW, "commit", "--quiet", "--allow-empty", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

describe("the work a takeover brings back", () => {
  it("leaves every started task at its pushed commit in its own folder, or named with why and how much is only on the old home", async () => {
    const root = scratchDir("infinitary-started-work-");
    const lives = join(root, "lives.git");
    const fork = join(root, "fork.git");
    const own = join(root, "own.git");
    const old = join(root, "old-website");
    const homeData = join(root, "data");
    mkdirSync(old);
    await git(old, ["init", "--quiet", "-b", "main"]);
    const first = await commit(old, "first");
    for (const bare of [lives, fork, own])
      await git(root, ["clone", "--quiet", "--bare", old, bare]);

    const website = join(root, "website");
    const ledger = join(root, "ledger");
    const db = openDatabase(homeData);
    const tasks = new TaskService({ db, now: () => 5_000 });
    const paths = appPathsFor(homeData);
    const cases = everyCase();
    expect(cases).toHaveLength(88);
    const heads: string[] = [];
    for (const [index, c] of cases.entries()) {
      const id = `case${String(index).padStart(4, "0")}`;
      const branch = `inf/work-${index}`;
      await git(old, ["checkout", "--quiet", "-B", branch, first]);
      const shown = await commit(old, `shown ${index}`);
      const later = [await commit(old, `later ${index}`), await commit(old, `last ${index}`)];
      const at = c.unpushed === "commits pushed since" ? (later[1] as string) : shown;
      const all = c.unpushed === "nothing" ? shown : (later[1] as string);
      heads.push(kept(c) ? all : at);
      const to = {
        "where the project lives": lives,
        "the project's fork": fork,
        "its own remote": own,
      };
      if (c.pushed !== "nowhere")
        await git(old, ["push", "--quiet", to[c.pushed], `${at}:refs/heads/${branch}`]);
      seedTask(tasks, {
        id,
        title: `Work ${index}`,
        status: "idle",
        repoDir: c.project === "cloned" ? website : ledger,
        worktreeDir: join(paths.worktreesDir, id),
        branch,
      });
      tasks.delivery.recordChangeEvidence(id, {
        headSha: shown,
        ...(c.unpushed === "nothing"
          ? {}
          : { unpushed: { pushed: shown, head: later[1] as string, commits: later } }),
      });
      if (c.pushed === "its own remote")
        seedDelivery(tasks, id, { publicationOrigin: lives, publicationPushOrigin: own });
      if (c.path.startsWith("the task's folder")) {
        const stands = kept(c) ? all : c.unpushed === "nothing" ? first : shown;
        await git(old, ["checkout", "--quiet", "main"]);
        await git(old, ["branch", "--quiet", "-f", branch, stands]);
        await git(old, ["worktree", "add", "--quiet", join(paths.worktreesDir, id), branch]);
      }
      if (c.path === "taken") {
        mkdirSync(join(paths.worktreesDir, id), { recursive: true });
        writeFileSync(join(paths.worktreesDir, id, "earlier.txt"), "an earlier stay's own\n");
      }
    }
    // Work this home never ran a folder for is not the takeover's to bring back or name.
    seedTask(tasks, { id: "waits", title: "Not started", status: "queued", repoDir: website });
    seedTask(tasks, {
      id: "elsewhere",
      title: "On a paired computer",
      status: "idle",
      deviceId: "studio",
      repoDir: website,
      worktreeDir: "/work/elsewhere",
      branch: "inf/elsewhere",
    });
    db.close();
    await git(root, ["clone", "--quiet", lives, website]);
    mkdirSync(ledger);
    await git(ledger, ["init", "--quiet", "-b", "main"]);

    const remotes = [{ name: "origin", url: lives, pushUrls: [fork] }];
    const made: string[] = [];
    const left = await bringBackStartedWork({
      homeData,
      move: "7b0f3c1e-5a52-4d0b-9a61-0d1f2e3a4b5c",
      manifest: homeMoveManifestHeadSchema.parse({
        version: 1,
        move: "7b0f3c1e-5a52-4d0b-9a61-0d1f2e3a4b5c",
        name: "MacBook Pro",
        from: { userData: "/Users/sam/infinitary", homeDir: "/Users/sam" },
        projects: [],
      }),
      projects: [
        { path: website, name: "website", cloned: true, remotes },
        { path: ledger, name: "ledger", cloned: false, remotes },
      ],
      made: (dir) => made.push(dir),
      copying: () => {},
      log: () => {},
    });

    expect(new Set(left.tasks.map((each) => each.computer))).toEqual(new Set(["MacBook Pro"]));
    expect(left.projects).toEqual(["ledger"]);
    const after = openDatabase(homeData);
    const records = new TaskService({ db: after });
    const inbox = new InboxStore(after);
    const named = new Map(left.tasks.map((each) => [each.task.split('"')[1], each.why]));
    for (const [index, c] of cases.entries()) {
      const label = JSON.stringify(c);
      const id = `case${String(index).padStart(4, "0")}`;
      const record = records.get(id);
      const own = join(paths.worktreesDir, id);
      if (back(c)) {
        const dir = record?.worktreeDir ?? "";
        expect(dir, label).toBe(c.path === "free" || kept(c) ? own : `${own}-2`);
        // An undo removes what the takeover made, and never the task's own folder.
        expect(made.includes(dir), label).toBe(!kept(c));
        expect(await git(dir, ["rev-parse", "HEAD"]), label).toBe(heads[index]);
        expect(await git(dir, ["symbolic-ref", "--short", "HEAD"]), label).toBe(
          `inf/work-${index}`,
        );
        if (!kept(c)) expect(await taskOfBranch(website, `inf/work-${index}`), label).toBe(id);
      } else {
        expect(record && folderGone(record, records), label).toBe(true);
        expect(existsSync(join(own, ".git")), label).toBe(c.path === "the task's folder, behind");
      }
      expect(existsSync(join(own, "earlier.txt")), label).toBe(c.path === "taken");
      const why = named.get(`Work ${index}`) ?? [];
      const reason = why.filter((each) => each.m.startsWith("recordTakeoverWhy"));
      expect(
        reason.map((each) => each.m),
        label,
      ).toEqual(
        back(c)
          ? []
          : [
              c.project === "not cloned"
                ? "recordTakeoverWhyNotCloned"
                : "recordTakeoverWhyNotFound",
            ],
      );
      const commits = why.filter((each) => each.m === "recordTakeoverCommits");
      expect(
        commits.map((each) => each.a?.count),
        label,
      ).toEqual(lost(c) ? [lost(c)] : []);
      expect(
        records.timeline(id).filter((event) => event.text?.includes("MacBook Pro")),
        label,
      ).toHaveLength(1);
      expect(
        inbox.allFor(id).filter((row) => row.facts?.kind === "work-brought-back"),
        label,
      ).toHaveLength(back(c) ? 1 : 0);
    }
    expect([...named.keys()].filter((title) => !title?.startsWith("Work "))).toEqual([]);
    expect(await git(website, ["for-each-ref", "refs/infinitary/brought-back"])).toBe("");
    after.close();
  });
});
