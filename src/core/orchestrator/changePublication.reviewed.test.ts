import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeChange } from "../forge";
import type { MergeAuthorization } from "../storage/taskRecords";
import { readChangeReading } from "../workspace/changeReading";
import { git } from "../workspace/git";
import { reviewCoversHead } from "./reviewCarry";

// Integration cohort (docs/test-cohorts/reviewed-publication.md): real git at the run's own
// priority, the slowest test (a pure update, then an edited line) 0.68 s at its
// fastest of five Mac runs, so five times fits vitest's 5 s default and the
// file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

describe("ChangePublication", () => {
  it.each([
    { kind: "github", readiness: "applied", carried: false },
    { kind: "github", readiness: "not-applied", carried: false },
    { kind: "github", readiness: "manual-hold", carried: false },
    { kind: "gitlab", readiness: "applied", carried: false },
    { kind: "git", readiness: "applied", carried: false },
    { kind: "github", readiness: "applied", carried: true },
    { kind: "gitlab", readiness: "applied", carried: true },
  ] as const)(
    "INF-125 / INF-203 N1–N2: $kind prerequisite publication survives a newer head and $readiness readiness (carried code review: $carried)",
    async ({ kind, readiness, carried }) => {
      const { tasks, repos, service, forge } = setup({ forge: new FakeForge({ kind }) });
      const publication = kind === "git" ? "branch" : "draft";
      forge.change = null;
      await insertDirectPrTask(tasks, repos, {
        shape: { kind: "fix", rigor: "reviewed", rigor_ask: "reviewed" },
      });
      const task = tasks.get("ab12cd34")!;
      await git(task.repoDir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "--allow-empty",
        "-m",
        "chore: initialize validation fixture",
      ]);
      await git(task.repoDir, ["branch", task.branch!]);
      const head = await git(task.repoDir, ["rev-parse", task.branch!]);
      forge.opened =
        kind === "git" ? { headSha: head, url: null } : { ...forge.opened, headSha: head };
      seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
      const input = {
        title: "fix: validate the isolated fixture",
        body: "The branch has no running product.",
      };
      // Since INF-1876 the host holds no pull request on live proof: whether
      // to open one before the proof is the care guidance's. The prerequisite
      // publication below is still the way a draft opens for the proof.
      expect(forge.drafts).toEqual([]);
      const scenario = {
        id: "draft",
        source: `Validate the isolated environment obtained by a ${publication}.`,
        importance: "required" as const,
        action: `Publish the prerequisite ${publication}`,
        expected: "The isolated validation environment becomes available.",
        adverse: "A lost response is not sent twice.",
        environment: "Disposable project",
        signal: `The host confirms the ${publication}.`,
        boundary: "Actual forge publication",
      };
      tasks.delivery.recordLiveValidation(
        task.id,
        {
          kind: "plan",
          previousRevision: 0,
          reason: `This scenario needs an approved ${publication}.`,
          scenarios: [scenario],
        },
        { head },
      );
      tasks.delivery.recordLiveValidation(
        task.id,
        {
          kind: "request",
          request: {
            kind: "effect",
            id: "draft-once",
            head,
            scenario: scenario.id,
            action: scenario.action,
            destination: "Disposable project",
            audience: "Project collaborators",
            visibility: "others",
            persistent: true,
            purpose: "Obtain the isolated environment",
            lastingEffects: `One ${publication} and its history`,
            cleanup: `Remove the ${publication}; history remains`,
            access: "Disposable account",
            preChange: false,
            prerequisitePublication: true,
            publication: { repoId: task.repoId!, branch: task.branch! },
          },
        },
        { head },
      );
      tasks.delivery.recordLiveValidation(
        task.id,
        {
          kind: "review",
          head,
          revision: 0,
          code: "clear",
          coverage: "complete",
          coverageReason: "The requested publication is the necessary boundary.",
          effects: ["draft-once"],
          omitted: [],
          verdict: "inconclusive",
          reason: "Code cleared; the live environment is still unavailable.",
        },
        {
          head,
          reviewer: "reviewer",
          assignment: { head, revision: 0, scenarioRevision: 1, effects: ["draft-once"] },
        },
      );
      tasks.delivery.recordLiveValidation(
        task.id,
        { kind: "decision", request: "draft-once", card: "approve-draft", action: "approve" },
        { head, decision: { offer: "shown" } },
      );
      tasks.delivery.decideLiveValidation(task.id, {
        card: "approve-draft",
        offer: "shown",
        action: "approve",
        label: `Approve the ${publication}`,
        head,
      });
      forge.fail.openChange = new Error("The connection ended before the host's answer.");
      expect(await service.publication.open(task.id, input)).toContain("connection ended");
      expect(forge.drafts).toEqual([kind !== "git"]);
      const uncertain = tasks.get(task.id)?.delivery?.liveValidation?.permissions ?? [];
      expect(uncertain[0]?.state).toBe("unknown");
      // Even complete final proof cannot convert that unknown attempt into permission to repeat it.
      const proof = noSurfaceProof(head);
      seedDelivery(tasks, task.id, {
        reviewVerdict: "blocked",
        liveValidation: { ...proof, permissions: uncertain },
      });
      delete forge.fail.openChange;
      expect(await service.publication.open(task.id, input)).toContain("unknown outcome");
      expect(forge.drafts).toEqual([kind !== "git"]);
      forge.change = {
        ...forge.opened,
        branch: task.branch!,
        draft: kind !== "git",
        title: kind === "gitlab" ? `Draft: ${input.title}` : input.title,
      };
      expect(await service.publication.open(task.id, input)).toContain("already open");
      expect(forge.drafts).toEqual([kind !== "git"]);
      expect(tasks.get(task.id)?.delivery?.liveValidation?.permissions[0]?.state).toBe("succeeded");
      expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(0);
      // N1: publication authority identifies the draft, not every later commit on its branch.
      await git(task.repoDir, ["checkout", task.branch!]);
      await git(task.repoDir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "--allow-empty",
        "-m",
        "fix: update the prerequisite candidate",
      ]);
      const currentHead = await git(task.repoDir, ["rev-parse", task.branch!]);
      expect(currentHead).not.toBe(head);
      forge.change = { ...forge.change!, headSha: currentHead };
      seedDelivery(tasks, task.id, { reviewVerdict: "pass", reviewSha: head });
      expect(await service.checks.readWatched(task.id)).toMatchObject({
        kind: "finished",
        head: currentHead,
      });
      expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(0);
      seedDelivery(tasks, task.id, { reviewSha: currentHead });
      expect(await service.checks.readWatched(task.id)).toMatchObject({
        kind: "finished",
        head: currentHead,
      });
      expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(0);
      const published = tasks.get(task.id)!.delivery!.liveValidation!.permissions;
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({ state: "succeeded", request: { head } });
      seedDelivery(tasks, task.id, {
        liveValidation: { ...noSurfaceProof(currentHead), permissions: published },
      });
      if (carried) {
        // INF-148's code clearance carries across this actual empty commit;
        // INF-125 still requires the new version's proof and its own judgment.
        const reading = await readChangeReading(task.repoDir, head);
        const currentReading = await readChangeReading(task.repoDir, currentHead);
        if (!reading || currentReading !== reading)
          throw new Error("The fixture's unchanged patch must have the same real change reading.");
        seedDelivery(tasks, task.id, {
          reviewSha: head,
          reviewChange: reading,
          versionReadings: { [currentHead]: currentReading },
        });
      }
      if (kind !== "git") {
        const markReady = forge.markReady.bind(forge);
        forge.markReady = async (change, beforeSend) => {
          seedDelivery(tasks, task.id, { reviewVerdict: "blocked" });
          return markReady(change, beforeSend);
        };
        expect(await service.checkTool.checkForCrew(task.id)).toContain("Validation changed");
        expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(0);
        expect(tasks.get(task.id)?.delivery?.validationReadiness?.state).toBe("not-applied");
        forge.markReady = markReady;
        seedDelivery(tasks, task.id, {
          reviewVerdict: "pass",
          reviewSha: carried ? head : currentHead,
        });
      }
      if (kind === "gitlab") {
        // A watch still reads checks while another readiness request is in flight.
        const markReady = forge.markReady.bind(forge);
        let start!: () => void;
        let finish!: () => void;
        const started = new Promise<void>((resolve) => {
          start = resolve;
        });
        const release = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const pendingReady = vi.fn(async (change: ForgeChange, beforeSend: () => void) => {
          beforeSend();
          start();
          await release;
          return markReady(change, () => {});
        });
        forge.markReady = pendingReady;
        const active = service.checkTool.checkForCrew(task.id);
        await started;
        try {
          expect(await service.checks.readWatched(task.id)).toMatchObject({
            kind: "finished",
          });
          expect(pendingReady).toHaveBeenCalledTimes(1);
        } finally {
          finish();
          await active;
          forge.markReady = markReady;
        }
      }
      if (kind === "github") {
        forge.failReady = new Error("Readiness response lost");
        const reading = await service.checkTool.checkForCrew(task.id);
        expect(reading).toContain("Readiness response lost");
        expect(reading).toContain("facts: ");
        expect(reading).not.toContain("crew verdict:");
        expect(tasks.get(task.id)?.delivery?.validationReadiness?.state).toBe("unknown");
        if (readiness === "not-applied") {
          // N2: failed readiness never wedges any of the three ordinary entry points.
          expect(await service.checks.readWatched(task.id)).toMatchObject({
            kind: "finished",
          });
          const reopened = await service.publication.open(task.id, input);
          expect(reopened).toContain("already open");
          expect(reopened).toContain("Readiness response lost");
          expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(3);
          expect(tasks.timeline(task.id)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                data: expect.objectContaining({
                  validationReadiness: expect.objectContaining({ state: "not-applied" }),
                }),
              }),
            ]),
          );
          // Only the later still-draft reading permits another idempotent readiness request.
        } else {
          // A later ready reading reconciles success without another write.
          forge.change = { ...forge.change!, draft: false };
        }
        forge.failReady = undefined;
      }
      await service.checkTool.checkForCrew(task.id);
      expect(service.checks.reading(task.id)?.overall).toBe("green");
      expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(
        kind === "git" ? 0 : readiness === "not-applied" ? 4 : 1,
      );
      if (kind !== "git")
        expect(tasks.get(task.id)?.delivery?.validationReadiness).toMatchObject({
          head: currentHead,
          state: "ready",
        });
      expect(forge.change?.draft).toBe(false);
      if (readiness === "manual-hold") {
        // INF-203 P2: the captain chose to preserve a person's restored draft at this head.
        forge.change = { ...forge.change!, draft: true };
        expect(await service.checks.readWatched(task.id)).toMatchObject({
          kind: "finished",
        });
        await service.checkTool.checkForCrew(task.id);
        expect(service.checks.reading(task.id)?.overall).toBe("green");
        expect(await service.publication.open(task.id, input)).toContain("already open");
        expect(forge.change.draft).toBe(true);
        expect(forge.calls.filter((call) => call.startsWith("markReady"))).toEqual([
          `markReady ${currentHead}`,
        ]);
        expect(tasks.get(task.id)?.delivery?.validationReadiness).toMatchObject({
          head: currentHead,
          number: forge.change.number,
          state: "ready",
        });
        // N1 still permits a newer commit, but not on the older commit's proof or review.
        await git(task.repoDir, [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@localhost",
          "commit",
          "--allow-empty",
          "-m",
          "fix: revise the held candidate",
        ]);
        const nextHead = await git(task.repoDir, ["rev-parse", task.branch!]);
        expect(nextHead).not.toBe(currentHead);
        forge.change = { ...forge.change, headSha: nextHead };
        await service.checkTool.checkForCrew(task.id);
        expect(service.checks.reading(task.id)?.overall).toBe("green");
        expect(forge.change.draft).toBe(true);
        expect(forge.calls.filter((call) => call.startsWith("markReady"))).toHaveLength(1);
        seedDelivery(tasks, task.id, {
          reviewSha: nextHead,
          liveValidation: { ...noSurfaceProof(nextHead), permissions: published },
        });
        await service.checkTool.checkForCrew(task.id);
        expect(service.checks.reading(task.id)?.overall).toBe("green");
        expect(forge.change.draft).toBe(false);
        expect(forge.calls.filter((call) => call.startsWith("markReady"))).toEqual([
          `markReady ${currentHead}`,
          `markReady ${nextHead}`,
        ]);
        console.log(
          "INF-203 P2 restored draft",
          JSON.stringify({ heldHead: currentHead, nextHead, calls: forge.calls }),
        );
      }
      expect((await service.merges.merge(task.id)).ok).toBe(true);
      expect(forge.calls.some((call) => call.startsWith("putIn"))).toBe(true);
      console.log(
        "INF-203 prerequisite through merge",
        JSON.stringify({ kind, readiness, publishedHead: head, currentHead, calls: forge.calls }),
      );
    },
  );
});

/**
 * INF-148, the captain's words: a passed review should not start over only
 * because main moved. The three gates read a typed carry; these cover
 * infinitary-change-axi open and the merge that runs before its boundary.
 */
describe("a passed review covers the same change", () => {
  it("opens at the exact reviewed head without reading git", async () => {
    const { tasks, repos, service } = setup();
    await insertDirectPrTask(tasks, repos);
    repos.configure(tasks.get("ab12cd34")?.repoId as string, { rigor: "reviewed" });
    seedDelivery(tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: "feedbeef",
      liveValidation: noSurfaceProof("feedbeef"),
    });
    const opened = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      body: "Why",
    });
    expect(opened).toContain("already open");
    expect(opened).not.toContain("needs an independent review");
  });

  it("opens a different head the app cannot read, carrying no review to it (INF-1876)", async () => {
    const { tasks, repos, service } = setup();
    await insertDirectPrTask(tasks, repos);
    repos.configure(tasks.get("ab12cd34")?.repoId as string, { rigor: "reviewed" });
    seedDelivery(tasks, "ab12cd34", { reviewVerdict: "pass", reviewSha: "older" });
    // The host holds no pull request on a review; the care guidance does.
    const opened = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      body: "Why",
    });
    expect(opened).not.toContain("needs an independent review");
    expect(tasks.get("ab12cd34")?.delivery?.reviewCarrySha).toBeUndefined();
  });

  it("opens and merges a pure update, and refuses an edited line", async () => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge, realRange: true });
    await insertDirectPrTask(tasks, repos);
    const repoId = tasks.get("ab12cd34")?.repoId as string;
    repos.configure(repoId, { rigor: "reviewed" });
    const dir = tasks.get("ab12cd34")?.repoDir as string;
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@l", ...args])
        .toString()
        .trim();
    const commit = (file: string, body: string, subject: string) => {
      writeFileSync(join(dir, file), body);
      run("add", file);
      run("commit", "-m", subject);
      return run("rev-parse", "HEAD");
    };
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const base = `${lines.join("\n")}\n`;
    commit("a.txt", base, "chore: base lines");
    run("checkout", "-b", "fm/task-ab12cd34");
    const reviewed = commit(
      "a.txt",
      `${lines.map((line) => (line === "line 20" ? "line 20 changed" : line)).join("\n")}\n`,
      "feat: change line 20",
    );
    const reading = await readChangeReading(dir, reviewed);
    if (!reading) throw new Error("the reviewed commit has no change reading");
    seedDelivery(tasks, "ab12cd34", {
      reviewVerdict: "pass",
      reviewSha: reviewed,
      reviewChange: reading,
    });
    run("checkout", "main");
    commit("a.txt", base.replace("line 1\n", "line 1 main\n"), "chore: main edits a nearby line");
    run("checkout", "fm/task-ab12cd34");
    run("rebase", "main");
    const updated = run("rev-parse", "HEAD");
    // INF-125: proof still names this version; the code-review assertion below
    // independently proves that an unchanged patch keeps its earlier review.
    seedDelivery(tasks, "ab12cd34", {
      liveValidation: noSurfaceProof(
        updated,
        "fixture-reviewer",
        "This fixture changes only the lines of a plain text file.",
      ),
    });
    expect(
      await service.publication.open("ab12cd34", { title: "feat: change line 20", body: "Why" }),
    ).toContain("Opened pull request #42");
    const openedDelivery = tasks.get("ab12cd34")?.delivery;
    expect(openedDelivery?.reviewSha).toBe(reviewed);
    expect(openedDelivery?.reviewCarrySha).toBeUndefined();
    expect(openedDelivery?.versionReadings?.[updated]).toBe(reading);
    expect(reviewCoversHead(openedDelivery, updated)).toBe(true);
    expect(tasks.timeline("ab12cd34").some((event) => event.text.includes("the same change"))).toBe(
      true,
    );

    forge.change = {
      ...forge.opened,
      branch: "fm/task-ab12cd34",
      headSha: updated,
      title: "feat: change line 20",
    };
    const merged = await service.merges.merge("ab12cd34", undefined, {
      unattended: false,
      beforeDispatch: (head) => {
        expect(reviewCoversHead(tasks.get("ab12cd34")?.delivery, head)).toBe(true);
        expect(tasks.get("ab12cd34")?.delivery?.reviewCarrySha).toBeUndefined();
        return undefined;
      },
    });
    expect(merged.ok).toBe(true);

    const edited = commit(
      "a.txt",
      base.replace("line 1\n", "line 1 main\n").replace("line 20\n", "  line 20 changed\n"),
      "fix: indent the changed line",
    );
    forge.change = {
      ...forge.opened,
      branch: "fm/task-ab12cd34",
      headSha: edited,
      title: "feat: change line 20",
    };
    seedDelivery(tasks, "ab12cd34", {
      liveValidation: noSurfaceProof(
        edited,
        "fixture-reviewer",
        "The edited fixture still contains only a plain text file, not a running product.",
      ),
    });
    const refused = await service.merges.merge("ab12cd34", undefined, {
      unattended: false,
      beforeDispatch: () => {
        expect(reviewCoversHead(tasks.get("ab12cd34")?.delivery, edited)).toBe(false);
        expect(tasks.get("ab12cd34")?.delivery?.reviewCarrySha).toBeUndefined();
        return "the current version needs an independent review";
      },
    });
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain("needs an independent review");
    expect(forge.calls.filter((call) => call.startsWith("putIn"))).toHaveLength(1);
  });

  // INF-493: a version that moved past the approved one may be any repair,
  // such as a reworded commit title, so only a conflict asks for an update.
  it("asks for an update only when the kept merge waits on a conflict, and for the repair's declaration on a moved version", async () => {
    const { tasks, repos, service } = setup();
    await insertDirectPrTask(tasks, repos);
    const authorization: MergeAuthorization = {
      version: 1,
      id: "auth-1",
      generation: 1,
      issuer: "captain",
      at: 1,
      card: { id: "card-1", offerId: "offer-1", actionId: "merge" },
      target: {
        repoId: tasks.get("ab12cd34")?.repoId as string,
        host: "github.com",
        owner: "x",
        name: "y",
        prNumber: 23,
        branch: "fm/task-ab12cd34",
        delivery: "direct-pr",
        method: "squash",
      },
      approvedHead: "feedbeef",
      lineage: [],
      proceedWithOpen: false,
      status: "standing",
    };
    const reading = async (on?: "checks" | "conflict" | "repair") => {
      seedDelivery(tasks, "ab12cd34", {
        mergeAuthorization: {
          ...authorization,
          ...(on ? { waiting: { on, head: "feedbeef", at: 1 } } : { waiting: undefined }),
        },
      });
      return service.checkTool.checkForCrew("ab12cd34");
    };
    expect(await reading("checks")).not.toContain("Declare a repair");
    expect(await reading()).not.toContain("Declare a repair");
    expect(await reading("conflict")).toContain(
      "Declare a repair that brings the change up to date with conflictRepair from that head.",
    );
    const moved = await reading("repair");
    expect(moved).toContain("Declare the repair with conflictRepair from that head.");
    expect(moved).not.toContain("brings the change up to date");
  });
});
