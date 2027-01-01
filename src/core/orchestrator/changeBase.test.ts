import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { DecisionState } from "@shared/decisions";
import { describe, expect, it, vi } from "vitest";
import { readingsNone } from "../../../tests/helpers/mergeReadings";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import { nativeServing } from "../decisions/decisionModel";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { MergeDirections } from "./mergeDirections";
import { SettleFacts } from "./settleCardFacts";

const HEAD = "5d41402abc4b2a76b9719d911017c592ae0b7d21";
const STAGING: MergeDirection = {
  id: "d-meter-staging",
  text: "In meter, merge a finished change into staging without asking me.",
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "repo-meter",
};

// The person's answer on outside issue #2427: every merge card names the branch
// its change goes into, so a wrong one shows before they press Merge.
// INF-24646: a direction that names a branch covers merges into that branch
// only, so the merge question is told the branch the card names.
describe("the branch a merge card names", () => {
  const git = (root: string, ...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });

  /**
   * A project whose clone was made while its host's default was main, which is
   * trunk now, with only the branch local checked out; and the card's branch as
   * its strip reads.
   */
  function card(at: {
    workingBranch?: string;
    into?: string;
    base?: string;
    delivery?: "direct-pr" | "queue-pr" | "local-only";
  }) {
    const delivery = at.delivery ?? "queue-pr";
    const root = scratchDir("infinitary-change-base-");
    execFileSync("git", ["init", "-q", "--initial-branch=local", root], { stdio: "pipe" });
    git(root, "config", "user.name", "Test");
    git(root, "config", "user.email", "test@localhost");
    git(root, "commit", "-q", "--allow-empty", "-m", "chore: start");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    const db = openInMemoryDatabase();
    const repos = new RepoRegistry(db, join(root, "fleet"));
    const tasks = new TaskService({ db, repos, strict: true });
    seedProject(db, {
      id: "repo-meter",
      name: "meter",
      path: root,
      delivery,
      origin: "https://github.com/acme/meter.git",
    });
    if (at.workingBranch) repos.configure("repo-meter", { workingBranch: at.workingBranch });
    seedTask(tasks, {
      id: "t1",
      title: "Read the meter",
      status: "idle",
      repoId: "repo-meter",
      ...(at.into ? { shape: { kind: "implement", into: at.into } } : {}),
    });
    seedDelivery(tasks, "t1", {
      mode: delivery,
      ...(at.base ? { prNumber: 42, prBase: at.base } : {}),
    });
    const redraw = vi.fn();
    let now = 1;
    const host = { branch: "trunk", down: false, reads: 0 };
    const hostDefaultBranch = async () => {
      host.reads += 1;
      if (host.down) throw new Error("the host did not answer");
      return host.branch;
    };
    const options = { tasks, repos, hostDefaultBranch } as unknown as CrewSupervisorOptions;
    const facts = new SettleFacts(options, {
      now: () => now,
      taskDelivery: () => delivery,
      reviewOpen: () => false,
      redraw,
    });
    const names = () =>
      (facts.strip("t1") ?? "")
        .match(/<span data-fact="into">.*?<\/span><\/span>/)?.[0]
        .replace(/<[^>]*>/g, "");
    const minuteOn = () => {
      now += 60_000;
    };
    /** What the merge question is told of where the change goes, as the task offers it. */
    const told = async () => {
      const states: DecisionState[] = [];
      const merge = new MergeDirections(
        {
          tasks,
          repos,
          hostDefaultBranch,
          copiesOf: () =>
            ({
              fileStats: async () => [{ path: "src/meter.ts", status: "M", added: 4, deleted: 1 }],
            }) as unknown as ComputerCopiesSide,
        },
        {
          ledger: new DecisionStore(db),
          words: () => "Read the meter.",
          directions: () => [STAGING],
          models: {
            allowsUse: () => true,
            switchMark: () => 0,
            decide: async (_caller, state, questions) => {
              const read = readingsNone(questions);
              if (read) return read;
              states.push(state);
              const version = nativeServing(questions, "meter-decision-model").versions.merge ?? "";
              return { merge: { value: "none", outcome: "answered", version } };
            },
          },
        },
      );
      tasks.delivery.recordChangeEvidence("t1", { headSha: HEAD });
      const record = tasks.get("t1");
      if (!record) throw new Error("No task t1");
      const offered = { title: "The meter is read", body: "<p>The meter is read.</p>" };
      await merge.offer(record, undefined, offered);
      expect(states).toHaveLength(1);
      return states[0]?.facts.merge_goes_into;
    };
    return { names, told, redraw, minuteOn, host };
  }

  it("is the pull request's own base, over the branch the work was given", () => {
    expect(card({ into: "release", base: "main" }).names()).toBe("into main");
  });

  it("is the branch the work goes into while no pull request's base was read", () => {
    expect(card({ into: "release", workingBranch: "staging" }).names()).toBe("into release");
    expect(card({ workingBranch: "staging" }).names()).toBe("into staging");
  });

  it.each(["direct-pr", "queue-pr"] as const)(
    "is the default branch the host names, not the one the folder was cloned with (%s)",
    async (delivery) => {
      const { names, redraw } = card({ delivery });
      names();
      await expect.poll(() => redraw.mock.calls.length).toBe(1);
      expect(names()).toBe("into trunk");
    },
  );

  it("is the checked-out branch for a local merge whose default is no local branch, over an earlier pull request's base", async () => {
    const { names, redraw, host } = card({ delivery: "local-only", base: "release" });
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    expect(names()).toBe("into local");
    expect(host.reads).toBe(0);
  });

  it.each([
    [
      "its pull request's own base",
      { delivery: "direct-pr", into: "staging", base: "main" },
      "main",
    ],
    ["a branch beside the main line", { delivery: "direct-pr", base: "staging" }, "staging"],
    ["the branch the work was given", { delivery: "direct-pr", into: "release" }, "release"],
    ["the project's working branch", { workingBranch: "develop" }, "develop"],
    ["the default branch the host names", {}, "trunk"],
    [
      "the branch a local merge lands in",
      { delivery: "local-only", into: "release", base: "main" },
      "release",
    ],
    [
      "the checked-out branch for a local merge, over an earlier pull request's base",
      { delivery: "local-only", base: "release" },
      "local",
    ],
  ] as const)("is the branch the merge question is told: %s", async (_name, at, branch) => {
    const { names, told } = card(at);
    expect(await told()).toBe(
      `This merge puts the change into the branch "${branch}", and into no other.`,
    );
    names();
    await expect.poll(names).toBe(`into ${branch}`);
  });

  it("is not guessed for the merge question while the host cannot be read", async () => {
    const { told, host } = card({});
    host.down = true;
    expect(await told()).toBe(
      "The app does not know which branch this merge puts the change into.",
    );
  });

  // Every record change draws the open cards again, and each read asks the host.
  it("reads a project's branch at most once a minute, and follows one that changed", async () => {
    const { names, redraw, minuteOn, host } = card({});
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    host.branch = "next";
    for (let draw = 0; draw < 20; draw += 1) expect(names()).toBe("into trunk");
    expect(host.reads).toBe(1);
    minuteOn();
    names();
    await expect.poll(() => redraw.mock.calls.length).toBe(2);
    expect(names()).toBe("into next");
  });

  it("keeps the last answer while the host cannot be read, and names none before the first", async () => {
    const { names, redraw, minuteOn, host } = card({});
    host.down = true;
    names();
    await expect.poll(() => host.reads).toBe(1);
    minuteOn();
    host.down = false;
    expect(names()).toBeUndefined();
    await expect.poll(() => redraw.mock.calls.length).toBe(1);
    minuteOn();
    host.down = true;
    names();
    await expect.poll(() => host.reads).toBe(3);
    expect(names()).toBe("into trunk");
  });
});
