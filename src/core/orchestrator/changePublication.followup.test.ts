import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentation } from "@shared/changePresentation";
import type { LiveValidation } from "@shared/liveValidation";
import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { insertDirectPrTask, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import {
  original,
  publishedStory,
  repaired,
  saved,
  storyFixture,
} from "../../../tests/helpers/savedStory";
import {
  planDetails,
  plannerFor,
  planStatement,
  unexplainedWalks,
} from "../../../tests/helpers/statementPlans";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { appTool } from "../axi/appToolWords";
import {
  type ForgeApi,
  type ForgeChange,
  type ForgePull,
  ForgeWriteError,
  pipelineAttestationSection,
  presentationMarkdown,
} from "../forge";

// Integration cohort (docs/test-cohorts.md): real git at the run's own priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const UPSTREAM_ROUTE = {
  upstream: { id: 1, fullName: "x/y", origin: "https://github.com/x/y.git" },
  fork: { id: 99, fullName: "contributor/y", origin: "https://github.com/contributor/y.git" },
  destination: "upstream" as const,
};

const reviewOf = (overrides: Partial<MergeReview> = {}): MergeReview => ({
  id: "mr23",
  kind: "github",
  host: "github.com",
  owner: "x",
  name: "y",
  number: 23,
  headSha: repaired,
  base: "main",
  branch: "fm/task-ab12cd34",
  method: "squash",
  title: "feat: share the story",
  at: 2,
  ...overrides,
});

function livePassedProof(head: string): LiveValidation {
  const specs = [
    ["main-flow", "Drive updated path.", "Updated PR body and Careful record read back."],
    ["guard-flow", "Drive adverse case.", "Adverse case refused without writing."],
  ] as const;
  const scenarios: LiveValidation["scenarios"] = specs.map(([id, action]) => ({
    id,
    source: "Task goal",
    importance: "required",
    action,
    expected: "Expected behavior holds.",
    adverse: "Invalid input refused.",
    environment: "Local harness",
    signal: "Read-back matches.",
    boundary: "ChangePublication",
  }));
  const observations = specs.map(([scenario, , actual]) => ({
    scenario,
    result: "pass" as const,
    live: true,
    actual,
    evidence: ["proof"],
    standIns: [],
    unproven: [],
    attempted: [],
  }));
  return {
    scenarioRevision: 1,
    scenarios,
    plans: [{ revision: 1, reason: "Follow-up plan.", scenarios, at: 1 }],
    runs: [
      {
        kind: "run",
        id: "run-1",
        head,
        scenarioRevision: 1,
        revision: 1,
        deviceId: null,
        at: 2,
        completion: "complete",
        verdict: "go",
        reason: "Both required scenarios passed live.",
        observations,
        evidence: [
          {
            id: "proof",
            file: "proof.txt",
            description: "Transcript",
            digest: "a".repeat(64),
            bytes: 42,
          },
        ],
      },
    ],
    reviews: [
      {
        kind: "review",
        head,
        revision: 1,
        code: "clear",
        coverage: "complete",
        coverageReason: "All scenarios covered.",
        effects: [],
        omitted: [],
        verdict: "go",
        reason: "Proof accepted.",
        reviewer: "fixture-reviewer",
        scenarioRevision: 1,
        at: 3,
      },
    ],
    permissions: [],
  };
}

const v2Story = (
  base: ChangePresentation,
  overrides: Partial<ChangePresentation> = {},
): ChangePresentation => ({
  ...base,
  version: 2,
  checked: [{ check: "Follow-up checks", result: "All checks passed." }],
  validationRows: [
    { id: "main-flow", scenario: "Main follow-up flow.", evidence: "Verified live." },
    { id: "guard-flow", scenario: "Adverse guard flow.", evidence: "Verified live." },
  ],
  ...overrides,
});

function publishClosedLedger(
  tasks: ReturnType<typeof setup>["tasks"],
  taskId: string,
  branch: string,
  story: ChangePresentation,
  number: number,
  region: string,
  closedStatus: "done" | "dropped" = "done",
): void {
  const pub = { ...publishedStory(story, number), head: story.head, region, title: story.title };
  tasks.delivery.updateChangePresentation(taskId, () => ({
    branch,
    revisions: [story],
    receipts: [],
    publication: pub,
    published: pub,
  }));
  tasks.close(taskId, {
    status: closedStatus,
    reason: closedStatus === "dropped" ? "superseded" : "finished",
    actor: "firstmate",
  });
}

async function closedTaskWithOpenPr(options?: {
  above?: string;
  below?: string;
  withOldAttestation?: boolean;
  closedStatus?: "done" | "dropped";
  checkedOutBranch?: string;
  checkedOutHead?: string;
  prTitle?: string;
}) {
  const closedBranch = "fm/task-ab12cd34";
  const followupId = "ff7f9938";
  const followupBranch = "fm/task-ff7f9938";
  const prTitle = options?.prTitle ?? "feat: share the story";
  const checkout = {
    branch: options?.checkedOutBranch ?? closedBranch,
    head: options?.checkedOutHead ?? repaired,
  };
  const at = await saved("github", async () => ({ ...checkout }));
  const { repoId, repoDir, worktreeDir } = at.tasks.get("ab12cd34") ?? {};
  if (!repoId || !repoDir || !worktreeDir) throw new Error("Fixture closed task has no project.");
  at.repos.configure(repoId, { origin: "https://github.com/x/y.git" });

  const oldStory = v2Story(at.story, {
    taskId: "ab12cd34",
    title: prTitle,
    validationRows: undefined,
  });
  const baseRegion = presentationMarkdown(oldStory, new Map(), "passed");
  const oldRegion = options?.withOldAttestation
    ? `${baseRegion}\n\n${pipelineAttestationSection(original, { label: "Demonstrated", reason: "Passed live.", revision: 1, verdict: "go", live: 1, total: 1, rows: [] })}`
    : baseRegion;
  publishClosedLedger(
    at.tasks,
    "ab12cd34",
    closedBranch,
    oldStory,
    23,
    oldRegion,
    options?.closedStatus,
  );
  at.forge.change = {
    ...(at.forge.change as ForgeChange),
    number: 23,
    branch: closedBranch,
    title: prTitle,
    headSha: repaired,
    body: [options?.above, oldRegion, options?.below].filter(Boolean).join("\n\n"),
  };
  at.forge.changeFor = async (branch: string) => {
    at.forge.calls.push(`changeFor ${branch}`);
    return at.forge.change?.branch === branch ? { ...at.forge.change } : null;
  };
  at.forge.checksReadRecord = async () => false;

  const addTask = (id: string) =>
    insertTask(at.tasks, {
      id,
      branch: `fm/task-${id}`,
      repoId,
      repoDir,
      worktreeDir,
      deviceId: "sleeping-work-computer",
    });
  addTask(followupId);
  at.bringBranchHome.mockResolvedValue("");
  at.readHead.mockResolvedValue(repaired);
  at.update.mockClear();

  const prepare = async (
    why: string,
    overrides: Partial<ChangePresentation> = {},
    taskId = followupId,
  ) => {
    const out = await at.service.publication.preparePresentation(
      taskId,
      v2Story(at.story, {
        taskId,
        head: repaired,
        title: prTitle,
        why: [why],
        validationRows: undefined,
        ...overrides,
      }),
    );
    expect(out).toContain("Prepared presentation 1 ");
    return out;
  };

  type OpenArg = Parameters<typeof at.service.publication.open>[1];
  const open = (overrides: Partial<OpenArg> = {}, taskId = followupId) =>
    at.service.publication.open(taskId, { title: prTitle, presentation: 1, ...overrides });

  const closeDone = (id: string) =>
    at.tasks.close(id, { status: "done", reason: "finished", actor: "firstmate" });

  return {
    ...at,
    repoId,
    closedId: "ab12cd34",
    closedBranch,
    followupId,
    followupBranch,
    oldRegion,
    prTitle,
    checkout,
    addTask,
    closeDone,
    prepare,
    open,
  };
}

const byBase =
  (change: () => ForgeChange | null) => async (branch: string, which?: { base?: string }) => {
    const cur = change();
    return cur?.branch === branch && (!which?.base || which.base === (cur.base ?? "main"))
      ? { ...cur }
      : null;
  };

async function prunedClosedBranchRepo(options: {
  name: string;
  number?: number;
  title?: string;
  closedId?: string;
  followupId?: string;
  closedBranch?: string;
  followupBranch?: string;
  commitClosedFirst?: boolean;
  keepStaleClosedBranch?: boolean;
  contribution?: typeof UPSTREAM_ROUTE;
  placedDeviceId?: string;
}) {
  const number = options.number ?? 77;
  const closedId = options.closedId ?? "c105ed01";
  const followupId = options.followupId ?? "f0110002";
  const closedBranch = options.closedBranch ?? "inf/closed-pr-branch";
  const followupBranch = options.followupBranch ?? "inf/followup-branch";
  const title = options.title ?? "fix: follow-up change";
  const checkout = { branch: followupBranch, head: "" };
  const bringBranchHome = options.placedDeviceId
    ? vi.fn(async (_taskId: string, _strict?: boolean, branch?: string): Promise<string> => {
        if (branch === closedBranch)
          throw new Error(`Branch ${closedBranch} does not exist on ${options.placedDeviceId}.`);
        return "";
      })
    : undefined;
  const at = setup({
    realRange: true,
    ...(bringBranchHome ? { bringBranchHome, checkedOut: async () => ({ ...checkout }) } : {}),
  });
  const { repo } = await at.repos.setup({ kind: "init", name: options.name });
  at.repos.configure(repo.id, { delivery: "direct-pr" });
  const dir = repo.path;
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args])
      .toString()
      .trim();
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  run("config", "commit.gpgsign", "false");
  const baseHead = run("rev-parse", "HEAD");
  const defaultBranch = run("rev-parse", "--abbrev-ref", "HEAD");
  let closedHead = baseHead;
  if (options.commitClosedFirst) {
    run("checkout", "-b", closedBranch);
    writeFileSync(join(dir, "a.txt"), "closed task work\n");
    run("add", "a.txt");
    run("commit", "-m", "feat: closed task commit");
    closedHead = run("rev-parse", "HEAD");
  }
  run("checkout", "-b", followupBranch);
  writeFileSync(join(dir, "change.txt"), `${options.name} follow-up\n`);
  run("add", "change.txt");
  run("commit", "-m", title);
  const newHead = run("rev-parse", "HEAD");
  if (options.commitClosedFirst && !options.keepStaleClosedBranch)
    run("branch", "-D", closedBranch);
  if (!options.keepStaleClosedBranch)
    expect(() => run("rev-parse", "--verify", closedBranch)).toThrow();
  checkout.head = newHead;

  await insertDirectPrTask(at.tasks, at.repos, {
    id: closedId,
    branch: closedBranch,
    repoId: repo.id,
    repoDir: dir,
    worktreeDir: dir,
  });
  const baseStory = v2Story(storyFixture(), {
    taskId: closedId,
    base: baseHead,
    head: closedHead,
    title,
    validationRows: undefined,
  });
  const oldRegion = presentationMarkdown(baseStory, new Map(), "passed");
  publishClosedLedger(at.tasks, closedId, closedBranch, baseStory, number, oldRegion);

  insertTask(at.tasks, {
    id: followupId,
    branch: followupBranch,
    repoId: repo.id,
    repoDir: dir,
    worktreeDir: dir,
    ...(options.placedDeviceId ? { deviceId: options.placedDeviceId } : {}),
  });
  if (options.contribution)
    seedDelivery(at.tasks, followupId, { contribution: options.contribution });

  const update = vi.fn(async (change: ForgeChange, body: string, nextTitle?: string) => {
    at.forge.change = { ...change, body, ...(nextTitle === undefined ? {} : { title: nextTitle }) };
  });
  at.forge.change = {
    number,
    url: `https://github.com/x/y/pull/${number}`,
    branch: closedBranch,
    base: defaultBranch,
    title,
    headSha: newHead,
    body: oldRegion,
  };
  Object.assign(at.forge, {
    defaultBranch: async () => defaultBranch,
    branchHead: async () => newHead,
    attachments: {
      destination: async () => baseStory.destination,
      upload: async () => {
        throw new Error("No upload expected");
      },
    },
    changeFor: async (branch: string) =>
      at.forge.change?.branch === branch ? { ...at.forge.change } : null,
    updateChangeBody: update,
  });
  at.readHead.mockResolvedValue(newHead);

  const prepareAndOpen = async (why: string) => {
    const prep = await at.service.publication.preparePresentation(
      followupId,
      v2Story(baseStory, {
        taskId: followupId,
        head: newHead,
        why: [why],
        validationRows: undefined,
      }),
    );
    expect(prep).toContain("Prepared presentation 1 ");
    return at.service.publication.open(followupId, {
      branch: closedBranch,
      title,
      presentation: 1,
    });
  };
  return { at, followupId, newHead, update, bringBranchHome, prepareAndOpen };
}

async function legacyOpenPr(extraDelivery?: Parameters<typeof seedDelivery>[2]) {
  const legacy = await saved("github", async () => ({
    branch: "fm/task-ab12cd34",
    head: repaired,
  }));
  const repoId = legacy.tasks.get("ab12cd34")?.repoId;
  if (!repoId) throw new Error("Legacy fixture has no project.");
  legacy.repos.configure(repoId, { origin: "https://github.com/x/y.git" });
  seedDelivery(legacy.tasks, "ab12cd34", {
    presentation: undefined,
    presentations: undefined,
    ...extraDelivery,
  });
  legacy.forge.change = {
    ...(legacy.forge.change as ForgeChange),
    number: 23,
    branch: "fm/task-ab12cd34",
    base: "main",
    headSha: repaired,
  };
  legacy.bringBranchHome.mockResolvedValue("");
  legacy.readHead.mockResolvedValue(repaired);
  return legacy;
}

describe("follow-up task publishing onto an existing PR opened by a closed task", () => {
  it("prepares and publishes a story with Careful review record from a direct checkout of the closed task's branch", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Closes #101\n\nData script: none",
      below: "Human footnote kept below.",
      withOldAttestation: true,
    });
    seedDelivery(at.tasks, at.followupId, {
      reviewVerdict: "pass",
      reviewSha: repaired,
      liveValidation: livePassedProof(repaired),
    });

    const prepared = await at.prepare("Address maintainer review feedback.", {
      base: original,
      whatChanged: ["Updated batch description formatting."],
      validationRows: v2Story(at.story).validationRows,
    });
    expect(prepared).not.toContain("predates saved stories");
    const opened = await at.open({ record: true });
    expect(opened).toContain("pull request #23");
    expect(opened).not.toContain("does not use saved change stories");
    expect(at.update).toHaveBeenCalledOnce();
    const body = at.forge.change?.body ?? "";
    expect(body.startsWith("Closes #101\n\nData script: none\n\n## Why\n")).toBe(true);
    expect(body).toContain("Address maintainer review feedback");
    expect(body).not.toContain("Keep the approved explanation");
    expect(body.endsWith("\n\nHuman footnote kept below.")).toBe(true);
    expect(body).not.toContain(`"head_sha":"${original}"`);
    expect(readRecord(body, repaired)).toEqual({
      ok: true,
      live: { verdict: "go", live: 2, total: 2 },
    });
    const ledger = at.tasks.delivery.changePresentation(at.followupId, at.closedBranch);
    expect(ledger?.published).toMatchObject({ number: 23, head: repaired });
    expect(ledger?.pipelineRecord).toBe(true);
    expect(at.tasks.get(at.followupId)?.delivery?.checkTarget).toMatchObject({
      branch: at.closedBranch,
      number: 23,
    });
  });

  it("carries a never-sent story prepared on the follow-up task's own branch onto the closed task's open PR with --record true", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Closes #1463",
      withOldAttestation: true,
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
      closedStatus: "dropped",
    });
    seedDelivery(at.tasks, at.followupId, {
      reviewVerdict: "pass",
      reviewSha: repaired,
      liveValidation: livePassedProof(repaired),
    });

    await at.prepare("Carry prepared story from own branch.", {
      base: original,
      whatChanged: ["Refreshed PR description and Careful attestation."],
      validationRows: v2Story(at.story).validationRows,
    });
    expect(at.tasks.delivery.changePresentation(at.followupId, at.followupBranch)).toBeDefined();

    // Adverse: remote PR head differs from prepared story.head -> refuses and keeps ledger on own branch.
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: original };
    const mismatched = await at.open({ branch: at.closedBranch, record: true });
    expect(mismatched).toContain(`was prepared for ${at.followupBranch}`);
    expect(mismatched).toContain(`is at ${original}`);
    expect(at.update).not.toHaveBeenCalled();
    expect(at.tasks.delivery.changePresentation(at.followupId, at.closedBranch)).toBeUndefined();

    // Push catches up to repaired -> carryStory moves ledger and publishes with Careful record.
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: repaired };
    const opened = await at.open({ branch: at.closedBranch, record: true });
    expect(opened).toContain(
      `Story revision 1, prepared for ${at.followupBranch} at this version, now belongs to ${at.closedBranch}.`,
    );
    expect(at.update).toHaveBeenCalledOnce();
    expect(at.tasks.delivery.changePresentation(at.followupId, at.followupBranch)).toBeUndefined();
    expect(
      at.tasks.delivery.changePresentation(at.followupId, at.closedBranch)?.published?.number,
    ).toBe(23);

    const body = at.forge.change?.body ?? "";
    expect(body.startsWith("Closes #1463\n\n## Why\n")).toBe(true);
    expect(body).toContain("Carry prepared story from own branch");
    expect(body).not.toContain("Keep the approved explanation");
    expect(readRecord(body, repaired)).toEqual({
      ok: true,
      live: { verdict: "go", live: 2, total: 2 },
    });
  });

  it("validates the commit range in a real git repo when the closed task's local branch was pruned", async () => {
    const { at, update, prepareAndOpen } = await prunedClosedBranchRepo({
      name: "pruned-branch-range",
    });
    expect(await prepareAndOpen("Update after closed task branch was pruned.")).toContain(
      "pull request #77",
    );
    expect(update).toHaveBeenCalledOnce();
    expect(at.forge.change?.body).toContain("Update after closed task branch was pruned");
  });

  it("reads contribution credit from the PR commit on pruned or stale closed branches", async () => {
    const pruned = await prunedClosedBranchRepo({
      name: "pruned-branch-contribution",
      number: 78,
      contribution: UPSTREAM_ROUTE,
    });
    expect(
      await pruned.prepareAndOpen("Upstream contribution update after closed branch was pruned."),
    ).toContain("pull request #78");
    expect(pruned.update).toHaveBeenCalledOnce();
    expect(pruned.at.forge.change?.body).toContain(
      "Upstream contribution update after closed branch was pruned",
    );
    expect(pruned.at.tasks.get(pruned.followupId)?.delivery?.contributionCredit).toMatchObject({
      head: pruned.newHead,
    });

    const stale = await prunedClosedBranchRepo({
      name: "stale-branch-contribution",
      number: 79,
      commitClosedFirst: true,
      keepStaleClosedBranch: true,
      contribution: UPSTREAM_ROUTE,
    });
    expect(await stale.prepareAndOpen("Prefer PR commit over stale closed branch.")).toContain(
      "pull request #79",
    );
    expect(stale.at.tasks.get(stale.followupId)?.delivery?.contributionCredit).toMatchObject({
      head: stale.newHead,
    });
  });

  it("protects human edits inside the closed task's story region until exact recovery.replaceRegion is passed", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    const editedRegion = at.oldRegion.replace(
      "Keep the approved explanation",
      "Maintainer edited this explanation",
    );
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: `Closes #101\n\n${editedRegion}`,
    };
    await at.prepare("Replacement explanation.");
    const refused = await at.open();
    expect(refused).toContain("Someone edited the generated story");
    expect(refused).toContain("Maintainer edited this explanation");
    expect(at.update).not.toHaveBeenCalled();
    expect(await at.open({ recovery: { replaceRegion: editedRegion } })).toContain(
      "pull request #23",
    );
    expect(at.update).toHaveBeenCalledOnce();
    expect(at.forge.change?.body?.startsWith("Closes #101\n\n## Why\n")).toBe(true);
    expect(at.forge.change?.body).toContain("Replacement explanation");
  });

  it("protects a human PR rename and allows renaming when the closed task's title is still on the PR", async () => {
    const at = await closedTaskWithOpenPr({ prTitle: "feat: original title" });
    at.forge.change = { ...(at.forge.change as ForgeChange), title: "feat: renamed by maintainer" };
    const nextTitle = "feat: new follow-up title";
    await at.prepare("Rename test.", { title: nextTitle });
    expect(await at.open({ title: nextTitle })).toContain(
      'The app last left "feat: original title" there, so someone renamed it.',
    );
    expect(at.update).not.toHaveBeenCalled();
    at.forge.change = { ...(at.forge.change as ForgeChange), title: "feat: original title" };
    expect(await at.open({ title: nextTitle })).toContain(
      `Its title now reads "${nextTitle}", the story's.`,
    );
    expect(at.forge.change?.title).toBe(nextTitle);
  });

  it("refuses adoption while another open or active task still owns the pull request's saved story", async () => {
    const at = await saved("github", async () => ({ branch: "fm/task-ab12cd34", head: repaired }));
    const owner = at.tasks.get("ab12cd34");
    if (!owner) throw new Error("Fixture owner task missing.");
    const followupId = "ff7f9938";
    insertTask(at.tasks, {
      id: followupId,
      branch: "fm/task-ff7f9938",
      repoId: owner.repoId,
      repoDir: owner.repoDir,
      worktreeDir: owner.worktreeDir,
      deviceId: "sleeping-work-computer",
    });
    at.bringBranchHome.mockResolvedValue("");
    at.readHead.mockResolvedValue(repaired);
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: repaired };

    const followupStory = v2Story(at.story, {
      taskId: followupId,
      head: repaired,
      title: at.forge.change.title ?? "feat: share the story",
      validationRows: undefined,
    });
    const prepRefused = await at.service.publication.preparePresentation(followupId, followupStory);
    expect(prepRefused).toContain("already has an active saved story");
    expect(prepRefused).not.toContain("predates saved stories");
    expect(at.tasks.delivery.changePresentation(followupId, "fm/task-ab12cd34")).toBeUndefined();
    expect(
      await at.service.publication.open(followupId, {
        branch: "fm/task-ab12cd34",
        title: followupStory.title,
        body: "attempted overwrite",
      }),
    ).toContain("already has an active saved story");
    expect(at.update).not.toHaveBeenCalled();
    const activeBody = at.forge.change.body;
    const titleOnly = await at.service.publication.open(followupId, {
      branch: "fm/task-ab12cd34",
      title: "feat: read-only open",
    });
    expect(titleOnly).toContain("is already open");
    expect(titleOnly).toContain("description is unchanged");
    expect(at.update).not.toHaveBeenCalled();
    expect(at.forge.change.body).toBe(activeBody);
    const openChange = vi.spyOn(at.forge, "openChange");
    const firstPr = { ...at.forge.change };
    at.forge.changeFor = byBase(() => firstPr);
    expect(
      await at.service.publication.open(followupId, {
        branch: "fm/task-ab12cd34",
        base: "release",
        title: "feat: backport on second base",
        body: "Second base PR body.",
      }),
    ).toContain("Opened pull request");
    expect(at.update).not.toHaveBeenCalled();
    expect(openChange).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: "fm/task-ab12cd34",
        base: "release",
        body: "Second base PR body.",
      }),
    );
  });

  it("refuses raw body replacement on a closed task's saved-story PR and requires prepare_change", async () => {
    const at = await closedTaskWithOpenPr();
    expect(
      await at.service.publication.open(at.followupId, {
        branch: at.closedBranch,
        title: at.prTitle,
        body: "raw replacement",
      }),
    ).toContain(`Prepare the current change story with ${appTool("prepare_change")}`);
    expect(at.update).not.toHaveBeenCalled();
  });

  it("adopts the newest closed publisher in a chain of closed tasks and reconciles an uncertain first write", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    await at.prepare("Second task explanation.");
    expect(await at.open()).toContain("pull request #23");
    at.closeDone(at.followupId);
    const thirdId = "33333333";
    at.addTask(thirdId);
    await at.prepare("Third task explanation.", {}, thirdId);
    const realUpdate = at.forge.updateChangeBody;
    if (!realUpdate) throw new Error("Fixture forge has no updateChangeBody.");
    let failOnce = true;
    at.forge.updateChangeBody = async (change, body, title) => {
      if (failOnce) {
        failOnce = false;
        throw new ForgeWriteError("uncertain", "transient", "connection reset while updating PR");
      }
      return realUpdate(change, body, title);
    };
    expect(await at.open({}, thirdId)).toContain("connection reset while updating PR");
    const restored = await at.open({}, thirdId);
    expect(restored).toContain(
      "The last confirmed story is still on GitHub. Its state is restored",
    );
    expect(restored).not.toContain("Someone edited the generated story");
    expect(await at.open({}, thirdId)).toContain("pull request #23");
    expect(at.forge.change?.body?.startsWith("Closes #101\n\n## Why\n")).toBe(true);
    expect(at.forge.change?.body).toContain("Third task explanation");
    expect(at.forge.change?.body).not.toContain("Second task explanation");
  });

  it("lets show_merge_card walk publish onto a selected closed-task PR while still refusing a legacy PR", async () => {
    const at = await closedTaskWithOpenPr({ above: "Closes #101" });
    const review = reviewOf({ branch: at.closedBranch, title: at.prTitle });
    const selected = { mergeReviews: [review], checkTarget: review, prNumber: 23 };
    seedDelivery(at.tasks, at.followupId, selected);
    const walk = await at.service.mergeCard.walk(
      at.followupId,
      v2Story(at.story, {
        taskId: at.followupId,
        head: repaired,
        title: at.prTitle,
        why: ["Published through merge card walk."],
        validationRows: undefined,
      }),
    );
    expect(walk.stop?.step).not.toBe("story");
    expect(walk.stop?.step).not.toBe("publish");
    expect(at.forge.change?.body).toContain("Published through merge card walk");
    const legacy = await legacyOpenPr(selected);
    vi.spyOn(legacy.service.publication, "presentationHead").mockResolvedValue(repaired);
    const legacyWalk = await legacy.service.mergeCard.walk("ab12cd34");
    expect(legacyWalk.stop).toMatchObject({ step: "story", by: "crewmate" });
    expect(legacyWalk.stop?.missing).toContain("predates saved stories");
  });

  it("preserves prior story identity, written regions, and title across recovery.replaceRegion reconcile", async () => {
    const at = await closedTaskWithOpenPr({
      above: "Above note.",
      below: "Below note.",
      prTitle: "feat: original closed title",
    });
    const renamed = "feat: renamed after reconcile";
    await at.prepare("Reconciled after a human edit.", { title: renamed });
    at.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Connection dropped after sending."),
    );
    await expect(at.open({ title: renamed })).resolves.toContain(
      "Connection dropped after sending.",
    );
    const editedRegion = at.oldRegion.replace(
      "Keep the approved explanation",
      "Keep the human-edited explanation",
    );
    expect(editedRegion).not.toBe(at.oldRegion);
    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: ["Above note.", editedRegion, "Below note."].join("\n\n"),
    };
    expect(await at.open({ title: renamed, recovery: { replaceRegion: editedRegion } })).toContain(
      "A pull request for fm/task-ab12cd34 is already open",
    );
    const body = at.forge.change?.body ?? "";
    expect(at.forge.change?.title).toBe(renamed);
    expect(body).toContain("Above note.");
    expect(body).toContain("Below note.");
    expect(body).toContain("Reconciled after a human edit");
    expect(body).not.toContain("human-edited explanation");
    expect(body.match(/Reconciled after a human edit/g)).toHaveLength(1);
    const whole = await closedTaskWithOpenPr({ prTitle: "feat: story alone title" });
    const appendedTitle = "feat: appended after rewrite";
    await whole.prepare("Appended below rewritten description.", { title: appendedTitle });
    whole.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Timed out during update."),
    );
    await whole.open({ title: appendedTitle });
    const rewritten = "Completely rewritten description by a reviewer.";
    whole.forge.change = { ...(whole.forge.change as ForgeChange), body: rewritten };
    expect(
      await whole.open({ title: appendedTitle, recovery: { replaceRegion: rewritten } }),
    ).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(whole.forge.change?.body).toContain(rewritten);
    expect(whole.forge.change?.body).toContain("Appended below rewritten description");
    expect(whole.forge.change?.title).toBe(appendedTitle);
  });

  it("discovers other-branch story ledgers before selectOpened for active refusal and closed chains", async () => {
    const at = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    const storyB = v2Story(at.story, {
      taskId: at.followupId,
      head: repaired,
      title: at.prTitle,
      why: ["Task B updating PR #23 from its own branch."],
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation(at.followupId, storyB)).toContain(
      "Prepared presentation 1 ",
    );
    at.update.mockRejectedValueOnce(
      new ForgeWriteError("uncertain", "transient", "Network drop before confirmation."),
    );
    expect(await at.open({ branch: at.closedBranch })).toContain(
      "Network drop before confirmation.",
    );
    expect(at.tasks.get(at.followupId)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.followupId)?.delivery?.mergeReviews).toBeUndefined();

    const thirdId = "cc33dd44";
    at.addTask(thirdId);
    at.checkout.branch = at.closedBranch;
    expect(
      await at.service.publication.preparePresentation(
        thirdId,
        v2Story(at.story, {
          taskId: thirdId,
          head: repaired,
          title: at.prTitle,
          validationRows: undefined,
        }),
      ),
    ).toContain("already has an active saved story on task");

    at.forge.change = {
      ...(at.forge.change as ForgeChange),
      body: presentationMarkdown(storyB, new Map(), "pending"),
      title: "feat: concurrently renamed title",
    };
    at.checkout.branch = at.followupBranch;
    expect(await at.open({ branch: at.closedBranch })).toContain(
      "A pull request for fm/task-ab12cd34 is already open",
    );
    const fourthId = "dd44ee55";
    at.addTask(fourthId);
    at.closeDone(at.followupId);
    at.forge.change = { ...(at.forge.change as ForgeChange), title: at.prTitle };
    at.checkout.branch = `fm/task-${fourthId}`;
    await at.prepare("Task D confirmed before concurrent rename.", {}, fourthId);
    at.update.mockImplementationOnce(async (change, body) => {
      at.forge.change = { ...change, body, title: "feat: human concurrent rename" };
    });
    expect(await at.open({ branch: at.closedBranch }, fourthId)).toContain(
      "someone may have renamed",
    );
    expect(at.tasks.get(fourthId)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(fourthId)?.delivery?.mergeReviews).toBeUndefined();
    at.closeDone(fourthId);
    expect(
      at.tasks.delivery.storyCandidatesForPull(at.repoId, at.closedBranch, 23).map((t) => t.id),
    ).toContain(fourthId);
    at.checkout.branch = at.closedBranch;
    await at.prepare(
      "Task C following closed task D.",
      { title: "feat: human concurrent rename" },
      thirdId,
    );
    expect(await at.open({ title: "feat: human concurrent rename" }, thirdId)).toContain(
      "A pull request for fm/task-ab12cd34 is already open",
    );
    expect(at.forge.change?.body).toContain("Task C following closed task D");
    expect(at.forge.change?.body).not.toContain("Task D confirmed before concurrent rename");
  });

  it("carries a story from a placed computer onto an open PR whose closed branch was pruned", async () => {
    const { at, bringBranchHome, prepareAndOpen } = await prunedClosedBranchRepo({
      name: "placed-pruned-branch",
      number: 23,
      title: "feat: placed carry",
      closedId: "ab12cd34",
      followupId: "ff7f9938",
      closedBranch: "fm/task-ab12cd34",
      followupBranch: "fm/task-ff7f9938",
      commitClosedFirst: true,
      placedDeviceId: "work-computer",
    });
    expect(
      await prepareAndOpen("Carried from a placed computer onto a pruned branch PR."),
    ).toContain("A pull request for fm/task-ab12cd34 is already open");
    expect(at.forge.change?.body).toContain(
      "Carried from a placed computer onto a pruned branch PR",
    );
    expect(bringBranchHome).toHaveBeenCalledWith("ff7f9938", true, "fm/task-ab12cd34");
    expect(bringBranchHome).toHaveBeenCalledWith("ff7f9938", true);
    expect(
      await at.service.publication.open("ff7f9938", {
        branch: "fm/task-ab12cd34",
        title: "feat: placed carry",
        body: "Raw body without carry.",
      }),
    ).toContain("Branch fm/task-ab12cd34 does not exist on work-computer");
  });

  it("refuses raw body onto a second base when the branch already has a closed task's saved-story PR", async () => {
    const at = await closedTaskWithOpenPr();
    at.forge.changeFor = byBase(() => at.forge.change);
    expect(
      await at.service.publication.open(at.followupId, {
        branch: at.closedBranch,
        base: "release",
        title: "feat: backport to release",
        body: "Raw body bypass attempt.",
      }),
    ).toContain(`Prepare the current change story with ${appTool("prepare_change")}`);
    const legacy = await legacyOpenPr();
    legacy.forge.changeFor = byBase(() => legacy.forge.change);
    expect(
      await legacy.service.publication.open("ab12cd34", {
        branch: "fm/task-ab12cd34",
        base: "release",
        title: "feat: legacy backport",
        body: "Legacy body onto release.",
      }),
    ).toContain("Opened pull request");
  });

  it("uses indexed SQLite lookups in storyCandidatesForPull without table scans", async () => {
    const at = setup();
    const { repo } = await at.repos.setup({ kind: "init", name: "index-check" });
    at.repos.configure(repo.id, { origin: "https://github.com/x/y.git", delivery: "direct-pr" });
    for (const id of ["ab12cd34", "ff7f9938"]) {
      insertTask(at.tasks, {
        id,
        branch: `fm/task-${id}`,
        repoId: repo.id,
        repoDir: repo.path,
        worktreeDir: repo.path,
      });
    }

    const captured: string[] = [];
    const originalPrepare = at.db.prepare.bind(at.db);
    at.db.prepare = ((source: string) => {
      captured.push(source);
      return originalPrepare(source);
    }) as typeof at.db.prepare;
    let candidates: ReturnType<typeof at.tasks.delivery.storyCandidatesForPull>;
    try {
      candidates = at.tasks.delivery.storyCandidatesForPull(repo.id, "fm/task-ab12cd34", 23);
    } finally {
      delete (at.db as Partial<Pick<typeof at.db, "prepare">>).prepare;
    }

    expect(candidates.map((task) => task.id)).toEqual(
      expect.arrayContaining(["ab12cd34", "ff7f9938"]),
    );
    expect(captured.length).toBeGreaterThanOrEqual(3);
    const planner = plannerFor(at.db);
    expect(
      unexplainedWalks(captured.flatMap((sql) => planStatement([planner], sql) ?? [])),
    ).toEqual([]);
    const allDetails = captured.flatMap((sql) => planDetails(at.db, sql) ?? []).join(" | ");
    expect(allDetails).toContain("USING INDEX changes_handle");
    expect(allDetails).toContain("USING INDEX tasks_branch");
    expect(allDetails).toContain("USING INDEX tasks_status");
  });

  it("allows prior-story adoption and carry when an upstream contribution selects a fork PR, while keeping maintainer fork reviews guarded", async () => {
    const selectedFork = reviewOf({
      id: "mr-fork-selected",
      number: 99,
      branch: "fm/task-other-fork",
      headRepo: "contributor/y",
      headRepoId: 99,
      title: "feat: selected upstream fork PR",
    });
    const at = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    await at.prepare("Adopted prior story on an upstream contribution with a selected fork PR.");
    seedDelivery(at.tasks, at.followupId, {
      contribution: UPSTREAM_ROUTE,
      mergeReviews: [selectedFork],
      checkTarget: selectedFork,
    });
    at.bringBranchHome.mockImplementation(async (...args: unknown[]) => {
      if (args[2] === at.closedBranch) {
        throw new Error(`Branch ${at.closedBranch} does not exist on sleeping-work-computer.`);
      }
      return "";
    });
    expect(await at.open({ branch: at.closedBranch })).toContain(
      "A pull request for fm/task-ab12cd34 is already open",
    );
    expect(at.forge.change?.body).toContain(
      "Adopted prior story on an upstream contribution with a selected fork PR",
    );

    // Contrast: a maintainer fork review (no upstream contribution route) keeps carryPath, prior, and carryStory guarded.
    const maintainer = await closedTaskWithOpenPr({
      checkedOutBranch: "fm/task-ff7f9938",
      checkedOutHead: repaired,
    });
    await maintainer.prepare("Should stay guarded on a maintainer fork review.");
    seedDelivery(maintainer.tasks, maintainer.followupId, {
      mergeReviews: [selectedFork],
      checkTarget: selectedFork,
    });
    expect(await maintainer.open({ branch: maintainer.closedBranch })).toContain(
      "does not use saved change stories",
    );
  });

  it("lets an upstream contribution prepare and open a story when its own fork pull request is selected", async () => {
    const ownFork = reviewOf({ id: "mr-own-fork", headRepo: "contributor/y", headRepoId: 99 });
    const at = await legacyOpenPr({
      contribution: UPSTREAM_ROUTE,
      mergeReviews: [ownFork],
      checkTarget: ownFork,
    });
    const comments: { id: number; body: string }[] = [];
    const meta = { requestId: null, rateLimit: null, retryAfterSeconds: null, link: null };
    const api: ForgeApi = {
      place: "GitHub",
      defaultPerPage: 100,
      nextPath: () => null,
      route: (_method, path) => ({
        method: "GET",
        path,
        write: false,
        rest: "",
        rerun: false,
        own: false,
      }),
      call: async (method, _path, body) => {
        if (method === "GET") return { status: 200, body: JSON.stringify(comments), ...meta };
        const entry = {
          id: comments.length + 1,
          body: (JSON.parse(body ?? "{}") as { body?: string }).body ?? "",
        };
        comments.push(entry);
        return { status: 201, body: JSON.stringify(entry), ...meta };
      },
    };
    const pull = async (): Promise<ForgePull> => ({
      number: 23,
      url: at.forge.change?.url ?? undefined,
      branch: "fm/task-ab12cd34",
      base: "main",
      headSha: repaired,
      state: "open",
      merged: false,
      readiness: "clean",
      headRepo: "contributor/y",
      headRepoId: 99,
      title: at.story.title,
    });
    Object.assign(at.forge, { pull, api });
    const story = v2Story(at.story, {
      taskId: "ab12cd34",
      head: repaired,
      validationRows: undefined,
    });
    expect(await at.service.publication.preparePresentation("ab12cd34", story)).toContain(
      "Prepared presentation 1 ",
    );
    expect(
      await at.service.publication.open("ab12cd34", { title: story.title, presentation: 1 }),
    ).toContain("Published the crew's story");
    expect(comments).toHaveLength(1);
  });
});
