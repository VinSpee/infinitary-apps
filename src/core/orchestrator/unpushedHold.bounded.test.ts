import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { recordUnpushed } from "./checkedOutHead";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
// Real git, every case of the bound one after another.
vi.setConfig({ testTimeout: 60_000 });

/** What became of the task's folder since its unpushed commits were read. */
const FOLDERS = ["as it was", "gone", "without its checkout", "made again from the push"] as const;
/** What its crewmate did in a folder that still has a checkout. */
const SINCE = ["nothing", "one more commit", "went back to the pushed version"] as const;
/** The version the change is at where the project lives. */
const PUSHED = ["the same version", "the unpushed commits, pushed since"] as const;

type Case = {
  folder: (typeof FOLDERS)[number];
  since: (typeof SINCE)[number];
  pushed: (typeof PUSHED)[number];
};

function everyCase(): Case[] {
  return FOLDERS.flatMap((folder) =>
    (folder === "gone" || folder === "without its checkout" ? SINCE.slice(0, 1) : SINCE).flatMap(
      (since) => PUSHED.map((pushed) => ({ folder, since, pushed })),
    ),
  );
}

/**
 * The rule (#2613): Merge stays held for commits last read as never pushed
 * until they are pushed or the folder that holds them shows they were given
 * up. Worked out from the case alone: how many commits past the version the
 * reading must hold Merge for, none when nothing holds it.
 */
function held({ folder, since, pushed }: Case): number {
  if (pushed === "the unpushed commits, pushed since")
    return folder === "as it was" && since === "one more commit" ? 1 : 0;
  if (folder !== "as it was") return 2;
  return since === "nothing" ? 2 : since === "one more commit" ? 3 : 0;
}

async function commit(dir: string, name: string): Promise<string> {
  writeFileSync(join(dir, `${name}.ts`), `export const ${name} = true;\n`);
  await git(dir, ["add", "-A"]);
  await git(dir, [
    "-c",
    "user.name=Crewmate",
    "-c",
    "user.email=crew@localhost",
    "commit",
    "--quiet",
    "-m",
    `feat: ${name}`,
  ]);
  return git(dir, ["rev-parse", "HEAD"]);
}

describe("the hold on Merge for commits never pushed", () => {
  it("stands through every look at a folder that cannot say, and ends only on a push or a folder that gave them up", async () => {
    const root = scratchDir("infinitary-unpushed-hold-");
    const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
    const cases = everyCase();
    expect(cases).toHaveLength(16);
    for (const [index, c] of cases.entries()) {
      const label = JSON.stringify(c);
      const id = `case-${index}`;
      const dir = join(root, id);
      const lives = join(root, `${id}.git`);
      mkdirSync(dir);
      await git(dir, ["init", "--quiet", "-b", "inf/meter"]);
      const pushed = await commit(dir, "meter");
      await git(root, ["clone", "--quiet", "--bare", dir, lives]);
      await commit(dir, "night");
      const last = await commit(dir, "day");
      seedTask(tasks, {
        id,
        title: "Read the meter",
        status: "idle",
        repoDir: root,
        worktreeDir: dir,
        branch: "inf/meter",
      });
      tasks.delivery.recordChangeEvidence(id, { headSha: pushed });
      await recordUnpushed(tasks, id);
      expect(tasks.get(id)?.delivery?.unpushed?.commits, label).toHaveLength(2);

      if (c.folder === "gone" || c.folder === "made again from the push")
        rmSync(dir, { recursive: true });
      if (c.folder === "without its checkout") rmSync(join(dir, ".git"), { recursive: true });
      if (c.folder === "made again from the push")
        await git(root, ["clone", "--quiet", lives, dir]);
      if (c.since === "one more commit") await commit(dir, "evening");
      if (c.since === "went back to the pushed version")
        await git(dir, ["reset", "--quiet", "--hard", pushed]);
      if (c.pushed === "the unpushed commits, pushed since")
        tasks.delivery.recordChangeEvidence(id, { headSha: last });

      // Each look the check watch takes, minutes apart, reads the same.
      for (let look = 0; look < 2; look++) {
        await recordUnpushed(tasks, id);
        const { headSha, unpushed } = tasks.get(id)?.delivery ?? {};
        const holds = unpushed && unpushed.pushed === headSha ? unpushed.commits.length : 0;
        expect(holds, `${label}, look ${look + 1}`).toBe(held(c));
      }
    }
  });
});
