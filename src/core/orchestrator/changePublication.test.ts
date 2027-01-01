import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BatchChange, type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import type { ChangePresentation } from "@shared/changePresentation";
import { MERGE_REVIEW_CAP } from "@shared/mergeReview";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it, vi } from "vitest";
import { BATCH_BASE, BatchHostForge, METER_DESTINATION } from "../../../tests/helpers/batchHost";
import {
  FakeForge,
  insertDirectPrTask,
  insertTask,
  setup,
} from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { Batches } from "../batches/batches";
import {
  AttachmentUploadError,
  type ForgeChange,
  ForgeError,
  type ForgePull,
  ForgeWriteError,
  GITLAB_PRIVATE_MEDIA_REFUSAL,
} from "../forge";
import { openedByTask } from "../storage/changeProjection";
import { seedProject } from "../workspace/seedProject";
import { ChangeContext } from "./changeContext";
import { BATCH_OPEN_WORDS } from "./changePublication";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, the slowest test (a held batch's fix confirmed on its branch)
// 0.84 s at its fastest of five Mac runs, so five times fits vitest's 5 s
// default and the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** Stop before a public write, reporting the base the real publication route resolved. */
async function measuredBase(open: () => Promise<string>) {
  const original = ChangeContext.prototype.checkRange;
  let measured: string | undefined;
  const probe = vi
    .spyOn(ChangeContext.prototype, "checkRange")
    .mockImplementationOnce(async function (
      this: ChangeContext,
      ...args: Parameters<typeof original>
    ) {
      measured = (await original.apply(this, args)).rangeBase;
      throw new Error("Publication stopped after reading the commit range.");
    });
  try {
    expect(await open()).toContain("Publication stopped after reading the commit range.");
    return measured;
  } finally {
    probe.mockRestore();
  }
}

describe("ChangePublication", () => {
  // INF-2184, folded into INF-2490 (the captain's q7): the captain asked to
  // open the change from a branch someone already pushed. It opens from that
  // branch as it is, never moving its head, and becomes the task's current
  // change beside its own; check_change names either by its id.
  it("opens a change from an existing branch the crewmate names, at that branch's head, as the task's current change (INF-2184, INF-2490)", async () => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    repos.configure(tasks.get("ab12cd34")!.repoId!, { origin: "https://github.com/x/y.git" });
    expect(
      await service.publication.open("ab12cd34", { title: "fix: ship it", body: "b" }),
    ).toContain("Opened pull request #42");
    const ownChange = forge.change;
    const release = "release-please--branches--main";
    forge.change = null;
    forge.opened = {
      number: 57,
      url: "https://github.com/x/y/pull/57",
      headSha: "beef0057",
      title: "chore(main): release 0.1.8",
    };
    const opened = await service.publication.open("ab12cd34", {
      title: "chore(main): release 0.1.8",
      body: "The release the captain asked to open.",
      branch: release,
    });
    expect(opened).toContain(
      `Opened pull request #57 https://github.com/x/y/pull/57 for ${release}.`,
    );
    // The one write where the project lives is the opening itself, on the named branch.
    expect(forge.calls.filter((call) => call.startsWith("openChange"))).toEqual([
      "openChange fm/task-ab12cd34 fix: ship it",
      `openChange ${release} chore(main): release 0.1.8`,
    ]);
    expect(tasks.get("ab12cd34")?.delivery?.checkTarget).toMatchObject({
      number: 57,
      branch: release,
      headSha: "beef0057",
    });
    expect(
      tasks
        .changesFor("ab12cd34")
        .map((change) => change.handle?.number)
        .sort((a, b) => (a ?? 0) - (b ?? 0)),
    ).toEqual([42, 57]);
    // Naming the task's own change by its id makes it current again.
    forge.change = ownChange;
    const own = tasks.changeFor("ab12cd34");
    expect(own?.handle?.number).toBe(42);
    expect(await service.checkTool.checkForCrew("ab12cd34", { change: own?.id })).toContain(
      "facts: ",
    );
    expect(tasks.get("ab12cd34")?.delivery?.checkTarget).toBeUndefined();
  });

  // Intent: the weekly reach audit's finding that a task's close is held only
  // by a pull request the task opened, never one it only reviewed or checked.
  // The slot keeps the newest MERGE_REVIEW_CAP reviews, so the one open_change
  // left would be gone after that many later reviews of the same pull request.
  it("keeps a pull request infinitary-change-axi open opened on another branch the task's own through every later review of it, and one it only reviewed is not", async () => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    const task = () => {
      const record = tasks.get("ab12cd34");
      if (!record?.repoId) throw new Error("The seeded task has no project");
      return { ...record, repoId: record.repoId };
    };
    repos.configure(task().repoId, { origin: "https://github.com/x/y.git" });
    const release = "release-please--branches--main";
    const contributed = "contributor-fix";
    forge.opened = {
      number: 57,
      url: "https://github.com/x/y/pull/57",
      headSha: "beef0057",
      title: "chore(main): release 0.1.8",
    };
    Object.assign(forge, {
      pull: async (number: number) => ({
        number,
        state: "open",
        merged: false,
        headSha: number === 57 ? "beef0057" : "beef0058",
        base: "main",
        branch: number === 57 ? release : contributed,
        headRepo: "x/y",
        title: number === 57 ? "chore(main): release 0.1.8" : "fix: keep the last row",
        readiness: "clean",
      }),
    });
    expect(
      await service.publication.open("ab12cd34", {
        title: "chore(main): release 0.1.8",
        body: "The release the captain asked to open.",
        branch: release,
      }),
    ).toContain("Opened pull request #57");
    for (let read = 0; read < MERGE_REVIEW_CAP; read += 1)
      expect(await service.checkTool.checkForCrew("ab12cd34", { pull: 57 })).toContain(
        "Merge review mr",
      );
    const reviewed = task();
    expect(reviewed.delivery?.mergeReviews).toHaveLength(MERGE_REVIEW_CAP);
    expect(openedByTask(reviewed, 57)).toBe(true);

    expect(await service.checkTool.checkForCrew("ab12cd34", { pull: 58 })).toContain(
      "Merge review mr",
    );
    const other = task();
    expect(other.delivery?.checkTarget).toMatchObject({ number: 58, branch: contributed });
    expect(openedByTask(other, 58)).toBe(false);
    expect(openedByTask(other, 57)).toBe(true);
  });

  // INF-2510, the captain's INF-1868 answer 2: a change may open in any
  // project the app manages, "for example dotfiles-private while working on
  // INF". It opens there from the branch pushed there, becomes the task's
  // current change, and every read and the merge go to that project's host.
  it("opens, reads and merges a change in another project the app manages through that project's host (INF-2510)", async () => {
    const own = new FakeForge();
    const dotfiles = new FakeForge();
    const { tasks, repos, service } = setup({
      forge: own,
      forgeFor: (repo) => (repo?.origin?.includes("octo/dotfiles") ? dotfiles : own),
    });
    await insertDirectPrTask(tasks, repos);
    const taskRepo = tasks.get("ab12cd34")!.repoId!;
    repos.configure(taskRepo, { origin: "https://github.com/x/y.git" });
    const { repo: other } = await repos.setup({ kind: "init", name: "dotfiles-private" });
    repos.configure(other.id, { origin: "https://github.com/octo/dotfiles.git" });
    dotfiles.change = null;
    dotfiles.opened = {
      number: 7,
      url: "https://github.com/octo/dotfiles/pull/7",
      headSha: "d07f11e5",
      title: "fix: keep the shell aliases",
    };
    const branch = "fm/dotfiles-aliases";
    Object.assign(dotfiles, {
      pull: async (number: number) => ({
        number,
        state: "open",
        merged: false,
        headSha: "d07f11e5",
        base: "main",
        branch,
        headRepo: "octo/dotfiles",
        title: "fix: keep the shell aliases",
        readiness: "clean",
      }),
    });

    const opened = await service.publication.open("ab12cd34", {
      title: "fix: keep the shell aliases",
      body: "The aliases the captain asked for.",
      repository: "octo/dotfiles",
      branch,
    });
    expect(opened).toContain(
      `Opened pull request #7 https://github.com/octo/dotfiles/pull/7 in dotfiles-private for ${branch}.`,
    );
    expect(dotfiles.calls).toContain(`openChange ${branch} fix: keep the shell aliases`);
    expect(own.calls.filter((call) => call.startsWith("openChange"))).toEqual([]);
    expect(tasks.get("ab12cd34")?.delivery?.checkTarget).toMatchObject({
      repoId: other.id,
      owner: "octo",
      name: "dotfiles",
      number: 7,
      branch,
    });
    const change = tasks.changesFor("ab12cd34").find((item) => item.handle?.number === 7);
    expect(change).toMatchObject({ repoId: other.id, head: { branch } });

    own.calls.length = 0;
    const reading = await service.checkTool.checkForCrew("ab12cd34");
    expect(reading).toContain(
      "pull request #7 https://github.com/octo/dotfiles/pull/7 head d07f11e5",
    );
    expect(dotfiles.calls).toContain("checks d07f11e5");
    expect(own.calls).toEqual([]);
    expect(service.checks.reading("ab12cd34")?.overall).toBe("green");
    expect(await service.merges.pullState("ab12cd34", 7)).toMatchObject({
      headRepo: "octo/dotfiles",
    });

    expect(await service.checkTool.checkForCrew("ab12cd34", { pull: 7 })).toContain(
      "Merge review mr",
    );
    expect(tasks.get("ab12cd34")?.delivery?.mergeReviews?.[0]).toMatchObject({
      repoId: other.id,
      owner: "octo",
      name: "dotfiles",
      number: 7,
    });

    // The completion card's merge goes there; discarding the task closes
    // only its own change.
    expect((await service.merges.merge("ab12cd34")).ok).toBe(true);
    expect(dotfiles.calls).toContain(`putIn ${branch} d07f11e5`);
    expect(own.calls.filter((call) => call.startsWith("putIn"))).toEqual([]);
    await service.merges.close("ab12cd34");
    expect(dotfiles.calls.filter((call) => call.startsWith("close"))).toEqual([]);
  });

  it("opens a change in another project only from a branch of its own pushed there, with a description rather than a saved story (INF-2510)", async () => {
    const own = new FakeForge();
    const plain = new FakeForge({ kind: "git", place: null });
    const dotfiles = new FakeForge();
    const { tasks, repos, service } = setup({
      forge: own,
      forgeFor: (repo) =>
        repo?.origin?.includes("octo/dotfiles")
          ? dotfiles
          : repo?.origin?.includes("git.example.com")
            ? plain
            : own,
    });
    await insertDirectPrTask(tasks, repos);
    const { repo: other } = await repos.setup({ kind: "init", name: "dotfiles-private" });
    repos.configure(other.id, { origin: "https://github.com/octo/dotfiles.git" });
    const { repo: kept } = await repos.setup({ kind: "init", name: "notes" });
    repos.configure(kept.id, { origin: "ssh://git.example.com/notes.git" });
    const ask = { title: "fix: keep the shell aliases", body: "b", repository: "dotfiles-private" };
    expect(await service.publication.open("ab12cd34", ask)).toBe(
      "Name the branch you pushed to dotfiles-private with branch: a change in another project opens from its own pushed branch.",
    );
    expect(await service.publication.open("ab12cd34", { ...ask, branch: "fm/task-ab12cd34" })).toBe(
      "Cannot open the change in dotfiles-private from fm/task-ab12cd34: that name is this task's own branch. Push the work there under another branch name, then name it with branch.",
    );
    expect(
      await service.publication.open("ab12cd34", {
        title: ask.title,
        repository: ask.repository,
        branch: "fm/aliases",
        presentation: 1,
      }),
    ).toBe(
      "A change in another project carries no saved story: pass body as its description, without presentation, around or recovery.",
    );
    expect(
      await service.publication.open("ab12cd34", {
        ...ask,
        repository: "notes",
        branch: "fm/notes",
      }),
    ).toContain("Cannot open the change in notes:");
    expect([...own.calls, ...dotfiles.calls, ...plain.calls]).toEqual([]);
  });
});

describe("the branch’s incoming history", () => {
  it("ignores merged commits a stale local main lacks, and merge commits that take in newer work", async () => {
    // FI3-755: the Mac's main sat behind the fetched origin/main, so commits
    // already merged where the project lives were judged as the branch's own.
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge, realRange: true });
    await insertDirectPrTask(tasks, repos);
    const dir = tasks.get("ab12cd34")?.repoDir as string;
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@l", ...args])
        .toString()
        .trim();
    const commit = (file: string, subject: string) => {
      writeFileSync(join(dir, file), `${subject}\n`);
      run("add", file);
      run("commit", "-m", subject);
      return run("rev-parse", "HEAD");
    };
    const stale = run("rev-parse", "main");
    commit("digest.ts", "ESP-5497: Migrate the Linear daily digest to Soapbox (#3097)");
    // A fetch moves origin/main; the local main stays where it was.
    run("update-ref", "refs/remotes/origin/main", "HEAD");
    run("reset", "--hard", stale);
    run("checkout", "-b", "fm/task-ab12cd34", "origin/main");
    commit("ask.ts", "feat: highlight and ask");

    expect(
      await service.publication.open("ab12cd34", { title: "feat: highlight and ask", body: "b" }),
    ).toContain("Opened pull request #42");

    // Taking newer main in with a merge commit is not a commit to name.
    run("checkout", "--detach", "origin/main");
    run("update-ref", "refs/remotes/origin/main", commit("other.ts", "docs: newer main"));
    run("checkout", "fm/task-ab12cd34");
    run("merge", "--no-ff", "origin/main", "-m", "Merge branch 'main' into fm/task-ab12cd34");
    forge.change = {
      ...forge.opened,
      branch: "fm/task-ab12cd34",
      headSha: run("rev-parse", "HEAD"),
    };
    await service.checks.checkOverall("ab12cd34");
    const merged = await service.merges.merge("ab12cd34");
    expect(merged).toMatchObject({ ok: true });

    // A project can keep an incoming plain commit, too.
    forge.change = {
      ...forge.opened,
      branch: "fm/task-ab12cd34",
      headSha: commit("wip.ts", "wip"),
    };
    await service.checks.checkOverall("ab12cd34");
    expect((await service.merges.merge("ab12cd34")).ok).toBe(true);
    expect(run("log", "-1", "--format=%s")).toBe("wip");
  });
});

describe("the measured base of a held batch’s fix", () => {
  // Intent: the captain's approved plan to stop changes bouncing between batches, piece 3:
  // a fix built on the held batch's version is published and approved as its own commits,
  // never refused for a member's commit it carries; the independent review's finding, a bug
  // being fixed: any other branch built on that version had its commit names skipped too.
  it("refuses a declared fix whose verified version is lost, and measures every pull request of its own from the default branch", async () => {
    const forge = new FakeForge();
    forge.change = null;
    let record: BatchRecord = EMPTY_BATCH_RECORD;
    const { tasks, repos, service } = setup({
      forge,
      realRange: true,
      batches: () => ({ record: () => record }) as unknown as Batches,
    });
    await insertDirectPrTask(tasks, repos);
    const dir = tasks.get("ab12cd34")?.repoDir as string;
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@l", ...args])
        .toString()
        .trim();
    const commit = (file: string, subject: string) => {
      writeFileSync(join(dir, file), `${subject}\n`);
      run("add", file);
      run("commit", "-m", subject);
      return run("rev-parse", "HEAD");
    };
    run("update-ref", "refs/remotes/origin/main", "main");
    // The held batch carries a member whose title predates the project's naming rule.
    run("checkout", "-b", "infinitary-batch/5e1d", "origin/main");
    const held = commit("report.md", "Generate the report's column page");
    run("checkout", "-b", "fm/task-ab12cd34", held);
    commit("report.md", "fix(docs): list the time zone column");
    const ask = { title: "fix(docs): list the time zone column", body: "b" };

    const defaultBase = run("rev-parse", "origin/main");
    const readBase = () => measuredBase(() => service.publication.open("ab12cd34", ask));
    expect(await readBase()).toBe(defaultBase);
    record = { ...EMPTY_BATCH_RECORD, held: [held] };
    expect(await readBase()).toBe(defaultBase);
    record = { ...EMPTY_BATCH_RECORD, held: [held], fixes: ["ab12cd34"] };
    expect(await readBase()).toBe(defaultBase);

    // On a project that merges in batches, which carries the fix as its own difference.
    const repoId = tasks.get("ab12cd34")?.repoId as string;
    const origin = "https://github.com/acme/meter.git";
    run("config", `url.${dir}.insteadOf`, origin);
    run("remote", "add", "origin", origin);
    repos.configure(repoId, { delivery: "queue-pr", origin });
    // A call that opens a pull request of its own, as one with a body does, merges the branch
    // whole: a verified base it no longer builds on is not its range, and every commit is named.
    run("checkout", "-b", "elsewhere", "origin/main");
    const elsewhere = commit("other.md", "chore: an unrelated version");
    run("checkout", "fm/task-ab12cd34");
    record = { ...record, fixBases: { ab12cd34: elsewhere } };
    expect(await readBase()).toBe(defaultBase);
    // With its verified version, a call that opens a pull request of its own, as one with a
    // body does, still merges the branch whole and names every commit; the route that confirms
    // the story on the branch is owned by ownBatchChange.test.ts.
    record = {
      ...EMPTY_BATCH_RECORD,
      held: [held],
      fixes: ["ab12cd34"],
      fixBases: { ab12cd34: held },
    };
    expect(await readBase()).toBe(defaultBase);
  });
});

describe("the route a held batch's fix is published on", () => {
  // Intent: the same piece, the independent review's fourth finding, a bug being fixed: the
  // held version's shorter range was chosen before the route, so a call that opened a pull
  // request of its own, which merges the branch whole, skipped the members' commit names.
  // Intent: upstream issue #55's review, a bug being fixed: a task that delivers the exact
  // commit another task's repair declared was published and approved as an ordinary branch,
  // so the repair's own measure, and the base it is carried from, never reached it.
  it.each([
    ["its own task declared", "ab12cd34"],
    ["another task's repair declared at this exact commit", "repair09"],
  ])(
    "confirms the story of the fix %s on its branch measured from the held version, and measures a pull request of its own from the default branch",
    async (_declared, repair) => {
      const dir = scratchDir("infinitary-held-fix-");
      const run = (...args: string[]) =>
        execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@l", ...args])
          .toString()
          .trim();
      const commit = (file: string, subject: string) => {
        writeFileSync(join(dir, file), `${subject}\n`);
        run("add", file);
        run("commit", "-m", subject);
        return run("rev-parse", "HEAD");
      };
      const title = "fix(parser): read dates with a time zone";
      run("init", "--quiet", "--initial-branch=main");
      const origin = "https://github.com/acme/meter.git";
      run("config", `url.${dir}.insteadOf`, origin);
      run("remote", "add", "origin", origin);
      commit("README.md", "chore: start the meter");
      run("update-ref", "refs/remotes/origin/main", "main");
      // The held batch carries a member whose commit name predates the naming rule.
      run("checkout", "--quiet", "-b", "infinitary-batch/5e1d");
      const held = commit("report.md", "Generate the report's column page");
      run("checkout", "--quiet", "-b", "fm/task-ab12cd34");
      const fix = commit("parser.ts", title);

      let record: BatchRecord = {
        ...EMPTY_BATCH_RECORD,
        repairSet: {
          held: [held],
          members: [],
          sentBack: [],
          fixes: [{ taskId: repair, boundCommit: fix }],
        },
      };
      const enqueued: BatchChange[] = [];
      const at = setup({
        forge: new BatchHostForge(fix),
        realRange: true,
        batches: () =>
          ({
            record: () => record,
            revise: async () => {},
            standing: () => undefined,
            placeOf: () => undefined,
            status: () => undefined,
            sentBack: () => [],
            enqueue: async (_repo: string, change: BatchChange) => {
              enqueued.push(change);
            },
          }) as unknown as Batches,
      });
      seedProject(at.db, {
        id: "repo-meter",
        name: "meter",
        path: dir,
        origin,
        delivery: "queue-pr",
      });
      insertTask(at.tasks, { repoId: "repo-meter" });
      at.readHead.mockImplementation(async () => fix);
      const story: ChangePresentation = {
        version: 1,
        taskId: "ab12cd34",
        revision: 1,
        title,
        base: BATCH_BASE,
        head: fix,
        destination: METER_DESTINATION,
        why: ["A date with a time zone was read an hour off."],
        whatChanged: ["Dates with a time zone are read as written."],
        squash: { subject: title, body: "Dates with a time zone are read as written." },
        before: ["A date with a zone lost its offset."],
        after: ["The date keeps the offset it was written with."],
        noPicture: "The change is in how a date is read, which no screen shows.",
        views: [],
        assets: [],
        pictures: [],
        verification: ["Ran the parser's date tests."],
        risk: Object.fromEntries(
          RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "One function." }]),
        ) as RiskDeclaration,
        requiredActions: [],
        unfinished: [],
        projectText: "",
      };
      at.tasks.delivery.updateChangePresentation("ab12cd34", () => ({
        revisions: [story],
        receipts: [],
      }));

      // The review's later finding, a bug being fixed: a verified version the branch no longer
      // builds on is refused on the route that carries the fix from it, and on no other.
      run("checkout", "--quiet", "-b", "elsewhere", "main");
      const elsewhere = commit("other.md", "chore: an unrelated version");
      const earlier = commit("parser.ts", "fix(parser): read dates in one zone");
      run("checkout", "--quiet", "fm/task-ab12cd34");
      record = {
        ...record,
        repairSet: {
          held: [held],
          members: [],
          sentBack: [],
          fixes: [{ taskId: repair, boundCommit: fix, base: elsewhere }],
        },
      };
      expect(await at.service.publication.open("ab12cd34", { title, presentation: 1 })).toContain(
        "its branch no longer builds on the batch's version",
      );
      const defaultBase = run("rev-parse", "origin/main");
      const onBase = (base?: string) =>
        measuredBase(() =>
          at.service.publication.open("ab12cd34", { title, presentation: 1, base }),
        );
      expect(await onBase("main")).toBe(defaultBase);
      // Another task's repair declared at another commit: this branch carries no declaration,
      // and names every commit past the default branch.
      const declared = record;
      record = {
        ...record,
        repairSet: {
          held: [held],
          members: [],
          sentBack: [],
          fixes: [{ taskId: "repair09", boundCommit: held }],
        },
      };
      expect(await onBase()).toBe(defaultBase);
      // The third review's finding, a bug being fixed: the held version kept with an earlier
      // version of this task in line was read for this one, refusing it for a version it never
      // built on. Only the one kept with this exact version is, and it comes first, with a
      // declaration verified elsewhere and with none left.
      const waits = (head: string, heldBase: string): BatchChange => ({
        taskId: "ab12cd34",
        branch: "fm/task-ab12cd34",
        head,
        title,
        body: "",
        at: 1,
        heldBase,
      });
      for (const kept of [
        {
          ...declared,
          repairSet: {
            held: [held],
            members: [],
            sentBack: [],
            fixes: [{ taskId: repair, boundCommit: fix }],
          },
          line: [waits(earlier, elsewhere)],
        },
        { ...declared, line: [waits(fix, held)] },
        {
          ...EMPTY_BATCH_RECORD,
          repairSet: { held: [held], members: [], sentBack: [], fixes: [] },
          line: [waits(fix, held)],
        },
      ]) {
        record = kept;
        expect(await at.service.publication.open("ab12cd34", { title, presentation: 1 })).toBe(
          BATCH_OPEN_WORDS.confirmed("fm/task-ab12cd34"),
        );
      }
      record = {
        ...declared,
        repairSet: {
          held: [held],
          members: [],
          sentBack: [],
          fixes: [{ taskId: repair, boundCommit: fix, base: held }],
        },
      };

      expect(await at.service.publication.open("ab12cd34", { title, presentation: 1 })).toBe(
        BATCH_OPEN_WORDS.confirmed("fm/task-ab12cd34"),
      );
      // Approved, it enters the line with the held version its approval measured it from.
      await at.service.checks.checkOverall("ab12cd34");
      const approved = await at.service.merges.merge("ab12cd34", {
        head: fix,
        unattended: false,
        beforeDispatch: () => undefined,
      });
      expect(approved.stop, approved.text).toBe("queue");
      expect(enqueued).toEqual([expect.objectContaining({ head: fix, heldBase: held })]);
      // Opened as a pull request of its own against a branch it names, it merges whole: every
      // commit past the default branch is its own.
      expect(await onBase("main")).toBe(defaultBase);
    },
  );
});

/**
 * The crewmate's pair where the project lives and the app's own sign-in
 * (git integration PR 1.2): infinitary-change-axi open offers the branch as a proposed
 * change and records it; check_change reads the same checks check_pr_ci
 * does, in the crewmate's words; a missing sign-in is a typed fact every
 * caller turns into its own words, never a raw 401.
 */
describe("the change delivery and the sign-in where the project lives", () => {
  const notSignedIn = () => new ForgeError("sign-in", "Not signed in to GitHub (github.com)");

  it("accepts a renamed plain GitHub title at put-in after successful checks", async () => {
    const { tasks, repos, service, forge } = setup();
    await insertDirectPrTask(tasks, repos);
    forge.change = { ...(forge.change as ForgeChange), title: "Plain renamed title" };
    const result = await service.merges.merge("ab12cd34");
    expect(result.ok).toBe(true);
    expect(forge.calls.some((call) => call.startsWith("putIn"))).toBe(true);
  });

  it("opens the change with its plain proposed title", async () => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    expect(
      await service.publication.open("ab12cd34", { title: "Fix it", body: "## Intent" }),
    ).toContain("Opened pull request #42");
    expect(forge.calls).toContain("openChange fm/task-ab12cd34 Fix it");
  });

  // INF-290 F4: an evidence upload refusal is answered in its own words; the branch is pushed.
  it.each([
    new AttachmentUploadError("failed", "refused", GITLAB_PRIVATE_MEDIA_REFUSAL),
    new AttachmentUploadError(
      "uncertain",
      "refused",
      "GitLab may have kept the attachment, but no confirmed receipt returned.",
    ),
  ])("answers an evidence upload that stopped with its own words: $outcome", async (error) => {
    const forge = new FakeForge({ kind: "gitlab", place: "GitLab" });
    forge.change = null;
    Object.assign(forge, {
      attachments: {
        destination: async () => {
          throw new Error("No destination read expected");
        },
        upload: async () => {
          throw new Error("No upload expected");
        },
      },
    });
    const { tasks, repos, service, presentations } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    vi.spyOn(presentations, "publish").mockRejectedValue(error);
    const text = await service.publication.open("ab12cd34", {
      title: "fix: carry the evidence",
      presentation: 1,
    });
    expect(text).toBe(error.message);
  });

  // INF-290 G1: an upload the host refused for permission still asks for write access as a blocker.
  it("keeps the write-access note and blocker words for an evidence upload refused for permission", async () => {
    const forge = new FakeForge({ kind: "gitlab", place: "GitLab" });
    forge.change = null;
    Object.assign(forge, {
      attachments: {
        destination: async () => {
          throw new Error("No destination read expected");
        },
        upload: async () => {
          throw new Error("No upload expected");
        },
      },
    });
    const onNote = vi.fn();
    const { tasks, repos, service, presentations } = setup({ forge, onNote });
    await insertDirectPrTask(tasks, repos);
    const refused = new AttachmentUploadError(
      "failed",
      "permission",
      "GitLab refused the evidence upload (403). No merge request was opened; there is no fallback.",
    );
    vi.spyOn(presentations, "publish").mockRejectedValue(refused);
    const text = await service.publication.open("ab12cd34", {
      title: "fix: carry the evidence",
      presentation: 1,
    });
    expect(text).toBe(
      // One period after a message that already ends in one (#1989).
      "GitLab did not allow opening the change: GitLab refused the evidence upload (403). No merge request was opened; there is no fallback. Report this as a blocker: the captain needs write access to the project there.",
    );
    expect(onNote).toHaveBeenCalledTimes(1);
    expect(String(onNote.mock.calls[0]?.[0])).toContain("ask its owner for write access");
  });

  it("opens the branch as a proposed change and records it once", async () => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    const text = await service.publication.open("ab12cd34", {
      title: "fix: correct it",
      body: "## Intent",
    });
    expect(text).toBe(
      "Opened pull request #42 https://github.com/x/y/pull/42 for fm/task-ab12cd34. Read its checks with infinitary-change-axi check. If the rest of your work needs this merged first, list it in the story's afterMerge and end this task with the merge card after the checks pass.",
    );
    expect(forge.calls).toEqual([
      "changeFor fm/task-ab12cd34",
      "openChange fm/task-ab12cd34 fix: correct it",
    ]);
    expect(tasks.get("ab12cd34")?.delivery).toMatchObject({
      changeLabel: "#42",
      prNumber: 42,
      prUrl: "https://github.com/x/y/pull/42",
    });
    const events = tasks.timeline("ab12cd34").filter((event) => event.kind === "pr_opened");
    expect(events).toHaveLength(1);
  });

  it("answers a change already open for the branch rather than opening a second", async () => {
    const { tasks, repos, service, forge } = setup();
    await insertDirectPrTask(tasks, repos);
    const text = await service.publication.open("ab12cd34", {
      title: "fix: correct it",
      body: "b",
    });
    expect(text).toContain("A pull request for fm/task-ab12cd34 is already open: pull request #23");
    expect(text).toContain("list it in the story's afterMerge");
    expect(forge.calls).not.toContain("openChange fm/task-ab12cd34 fix: correct it");
    await service.checks.run("ab12cd34");
    expect(tasks.get("ab12cd34")?.delivery?.checks?.headSha).toBe("feedbeef");
    forge.change = { ...(forge.change as ForgeChange), headSha: "cafe0042", base: "new-base" };
    await service.publication.open("ab12cd34", { title: "fix: correct it", body: "b" });
    const saved = tasks.get("ab12cd34")?.delivery;
    expect(saved).toMatchObject({ headSha: "cafe0042", prBase: "new-base" });
    expect(saved?.checks).toBeUndefined();
    expect(saved?.ci).toBeUndefined();
    expect(tasks.timeline("ab12cd34").filter((event) => event.kind === "pr_opened")).toHaveLength(
      1,
    );
  });

  /**
   * INF-291, from INF-87's PR #39: a corrected body passed to infinitary-change-axi open on a
   * pull request opened before saved stories was answered "already open"
   * while GitHub kept the stale description. A body now replaces such a
   * description, and the answer says what the host shows when read back.
   */
  describe("a body on a pull request that is open without a saved story (INF-291)", () => {
    const STALE = "## Verified\nCurrent head: `46e20da`.";
    const CORRECTED = "## Verified\nCurrent head: `4c771ba`; approved pieces start Queued.";

    it("replaces the description, reads it back, and answers what GitHub shows", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.change = { ...(forge.change as ForgeChange), body: STALE };
      const replaced = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(replaced).toContain(
        `Replaced its description: GitHub now shows the ${CORRECTED.length}-character body you passed, at version feedbee.`,
      );
      expect(replaced).toContain("Read its checks with infinitary-change-axi check.");
      expect(forge.change?.body).toBe(CORRECTED);
      // One write, made only after reading the change, and read back before answering.
      expect(forge.calls).toEqual([
        "changeFor fm/task-ab12cd34",
        "updateChangeBody #23",
        "changeFor fm/task-ab12cd34",
      ]);

      const again = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(again).toContain("GitHub already shows this description; nothing was sent.");
      expect(forge.calls.filter((call) => call.startsWith("updateChangeBody"))).toHaveLength(1);
    });

    it("refuses to keep a story that is not there when around is passed (INF-497)", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.change = { ...(forge.change as ForgeChange), body: STALE };
      const text = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        around: { from: STALE, to: CORRECTED },
      });
      expect(text).toContain("does not carry a saved story");
      expect(forge.calls.filter((call) => call.startsWith("updateChangeBody"))).toEqual([]);
      expect(forge.change?.body).toBe(STALE);
    });

    it("leaves the description unchanged without a body, and says so", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.change = { ...(forge.change as ForgeChange), body: STALE };
      const text = await service.publication.open("ab12cd34", { title: "fix: ship it" });
      expect(text).toContain("Its description is unchanged; pass body to replace it.");
      expect(forge.calls.filter((call) => call.startsWith("updateChangeBody"))).toEqual([]);
      expect(forge.change?.body).toBe(STALE);
    });

    it("says the title stays, since infinitary-change-axi open never renames one", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      const text = await service.publication.open("ab12cd34", {
        title: "fix: a new name",
        body: CORRECTED,
      });
      expect(text).toContain('Its title stays "fix: ship it".');
      expect(forge.change?.title).toBe("fix: ship it");
    });

    it("never claims words the host does not show after the write", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.change = { ...(forge.change as ForgeChange), body: STALE };
      forge.heldAfterWrite = `${CORRECTED}\n\nA person's words.`;
      const text = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(text).toContain("Sent the new description, but GitHub shows different words");
      expect(text).toContain(
        "Read it with infinitary-forge-axi read before calling infinitary-change-axi open again.",
      );
      expect(text).not.toContain("Replaced its description");
    });

    it("says a refused replacement was not made, without sending the crewmate to push", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.fail.updateChangeBody = new ForgeWriteError(
        "failed",
        "refused",
        "The pull request changed after it was read, so its description was not replaced. Read it again before updating.",
      );
      const text = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(text).toContain(
        "Its description was not replaced: The pull request changed after it was read",
      );
      expect(text).not.toContain("Push your branch first");
    });

    it("says an uncertain write may or may not have replaced it, and is not resent", async () => {
      const { tasks, repos, service, forge } = setup();
      await insertDirectPrTask(tasks, repos);
      forge.fail.updateChangeBody = new ForgeWriteError(
        "uncertain",
        "transient",
        "GitHub answered 502 when replacing the description; read it back before any retry.",
      );
      const text = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(text).toContain(
        "Its description may or may not have been replaced: GitHub answered 502",
      );
      expect(text).toContain(
        "Read it with infinitary-forge-axi read before calling infinitary-change-axi open again.",
      );
      expect(forge.calls.filter((call) => call.startsWith("updateChangeBody"))).toHaveLength(1);
    });

    it("says a plain Git host keeps no description for the pushed branch", async () => {
      const forge = new FakeForge({ kind: "git", place: "git.example.com" });
      forge.change = { url: null, branch: "fm/task-ab12cd34", headSha: "feedbeef" };
      const { tasks, repos, service } = setup({ forge });
      await insertDirectPrTask(tasks, repos);
      const text = await service.publication.open("ab12cd34", {
        title: "fix: ship it",
        body: CORRECTED,
      });
      expect(text).toContain(
        "git.example.com keeps no description for a pushed branch, so body was not published.",
      );
      expect(forge.calls.filter((call) => call.startsWith("updateChangeBody"))).toEqual([]);
    });
  });

  it("tells the crewmate a missing sign-in is the captain's blocker, never its own", async () => {
    const forge = new FakeForge();
    forge.fail.changeFor = notSignedIn();
    forge.failChangeForTimes = 2;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos);
    for (const text of [
      await service.publication.open("ab12cd34", { title: "fix: correct title", body: "b" }),
      await service.checkTool.checkForCrew("ab12cd34"),
    ]) {
      expect(text).toBe(
        "Not signed in to GitHub (github.com). Report this as a blocker: the captain signs in to GitHub in the app's Settings. Do not sign in yourself, and do not look for another way in.",
      );
    }
  });

  it("says in the feed that the host refused the change, and asks for write access", async () => {
    const forge = new FakeForge();
    forge.change = null;
    forge.fail.openChange = new ForgeError(
      "permission",
      "GitHub answered 403 to POST /repos/x/y/pulls",
    );
    const notes: string[] = [];
    const { tasks, repos, service } = setup({ forge, onNote: (text) => notes.push(text) });
    await insertDirectPrTask(tasks, repos);
    const text = await service.publication.open("ab12cd34", {
      title: "fix: correct title",
      body: "b",
    });
    expect(text).toContain("Report this as a blocker");
    expect(notes).toEqual([
      "GitHub did not allow the change on pr-ab12cd34 - ask its owner for write access.",
    ]);
  });

  it("opens nothing for a task whose work goes straight into the project", async () => {
    const { tasks, repos, service, forge } = setup();
    const { repo } = await repos.setup({ kind: "init", name: "kept-here" });
    insertTask(tasks, { repoId: repo.id, repoDir: repo.path });
    const text = await service.publication.open("ab12cd34", {
      title: "fix: correct title",
      body: "b",
    });
    expect(text).toContain("its work merges locally");
    expect(forge.calls).toEqual([]);
  });
});

// INF-8759 piece 2: "the crew's pull request in such a project opens as a
// draft", the project's record coming from its rule sets when nothing is
// recorded yet, and the person's own off kept.
describe("the crew's pull request in a project whose merges need a review", () => {
  class RuledForge extends FakeForge {
    rules: boolean | Error = true;
    ruleReads: string[] = [];
    async reviewRequired(branch: string) {
      this.ruleReads.push(branch);
      if (this.rules instanceof Error) throw this.rules;
      return this.rules;
    }
    override async openChange(input: Parameters<FakeForge["openChange"]>[0]) {
      const change = await super.openChange(input);
      this.change = { ...change, draft: input.draft === true };
      return this.change;
    }
  }
  async function opening(rules: boolean | Error) {
    const forge = new RuledForge();
    forge.rules = rules;
    forge.change = null;
    const harness = setup({ forge });
    await insertDirectPrTask(harness.tasks, harness.repos);
    const repoId = harness.tasks.get("ab12cd34")?.repoId as string;
    const open = (extra: { branch?: string; base?: string } = {}) =>
      harness.service.publication.open("ab12cd34", {
        title: "fix: ship the meter",
        body: "b",
        ...extra,
      });
    return { ...harness, forge, repoId, open };
  }

  it("opens a draft when the base branch's rules ask for a review, and records the project", async () => {
    const { forge, repos, tasks, repoId, open } = await opening(true);
    expect(await open()).toContain("Opened pull request #42");
    expect(forge.drafts).toEqual([true]);
    expect(forge.ruleReads).toEqual(["main"]);
    expect(repos.get(repoId)?.reviewGate).toMatchObject({ state: "on", from: "rules" });
    expect(tasks.get("ab12cd34")?.delivery?.reviewDraft).toEqual({ number: 42, draft: true });
  });

  it("opens a locally renamed task branch as a review draft when its base is named", async () => {
    const own = "fm/task-ab12cd34";
    const renamed = "bugfix/abo/renamed-review-draft";
    const forge = new RuledForge();
    forge.rules = true;
    forge.change = null;
    const harness = setup({ forge });
    const { repo } = await harness.repos.setup({ kind: "init", name: "review-renamed-local" });
    harness.repos.configure(repo.id, { delivery: "direct-pr" });
    const { id: repoId, path } = repo;
    execFileSync("git", ["-C", path, "checkout", "-q", "-b", own]);
    execFileSync("git", ["-C", path, "branch", "-m", renamed]);
    insertTask(harness.tasks, { repoId, repoDir: path, worktreeDir: path, branch: own });
    const opened = await harness.service.publication.open("ab12cd34", {
      title: "fix: ship the meter",
      body: "b",
      base: "main",
    });
    expect(opened).toContain("Opened pull request #42");
    expect(forge.drafts).toEqual([true]);
    expect(forge.bases).toEqual(["main"]);
    expect(forge.ruleReads).toEqual(["main"]);
    expect(harness.tasks.get("ab12cd34")?.delivery?.reviewDraft).toEqual({
      number: 42,
      draft: true,
    });
  });

  it("opens a different explicitly named branch as before when reviews are required", async () => {
    const { forge, repos, repoId, open } = await opening(true);

    expect(await open({ branch: "bugfix/abo/other-change" })).toContain("Opened pull request #42");
    expect(forge.drafts).toEqual([false]);
    expect(forge.ruleReads).toEqual([]);
    expect(repos.get(repoId)?.reviewGate).toBeUndefined();
  });

  it("opens it ready when the rules ask for none, the read fails, or the person turned it off", async () => {
    const none = await opening(false);
    await none.open();
    expect(none.forge.drafts).toEqual([false]);
    expect(none.repos.get(none.repoId)?.reviewGate).toBeUndefined();
    expect(none.tasks.get("ab12cd34")?.delivery?.reviewDraft).toBeUndefined();

    const failed = await opening(new ForgeError("transient", "GitHub answered 502"));
    await failed.open();
    expect(failed.forge.drafts).toEqual([false]);

    const off = await opening(true);
    off.repos.configure(off.repoId, { reviewGate: false });
    await off.open();
    expect(off.forge.drafts).toEqual([false]);
    expect(off.forge.ruleReads).toEqual([]);
  });

  // Review finding project-review-switch-race: the person's switch set while
  // the host's rules are read wins over what the rules said.
  it("opens it ready when the person turns the switch off while the rules are read", async () => {
    const racing = await opening(true);
    racing.forge.reviewRequired = async (branch: string) => {
      racing.forge.ruleReads.push(branch);
      racing.repos.configure(racing.repoId, { reviewGate: false });
      return true;
    };
    await racing.open();
    expect(racing.forge.drafts).toEqual([false]);
    expect(racing.repos.get(racing.repoId)?.reviewGate).toMatchObject({ state: "off" });
  });
});

// #2109 part 2: the crew's review draft opened, its story's read-back failed,
// and the task lost the record that lets the captain's one click mark it
// ready and merge it. The rule, from docs/forge.md ("A project whose merges
// need a review" and "Sending an existing draft without approving its
// merge"): one merge click marks a draft ready and merges it only when the
// app's own opening under the review rule made that draft, whatever the
// first story write lost; a draft a person opened keeps Send for review only.
// A bounded check: every loss of the first story write, for either opener,
// run on the real publication, checks and merge.
describe("the crew's review draft keeps its record whatever its story's first write lost (bounded)", () => {
  type Loss = "nothing" | "answer" | "read-back";
  const LOSSES: Loss[] = ["nothing", "answer", "read-back"];
  const OPENERS = ["the review rule", "a person"] as const;
  const head = storyFixture().head;
  const destination = {
    host: "github.com",
    projectId: 1422452335,
    fullName: "x/y",
    visibility: "public",
  } as const;

  /** GitHub as the first story write meets it: the write lands, then its answer or the read after it is lost. */
  class LossyForge extends FakeForge {
    lose: Loss = "nothing";
    private dropRead = false;
    reviewRequired = async () => true;
    branchHead = async () => head;
    attachments = {
      destination: async () => destination,
      upload: async (): Promise<{ url: string }> => {
        throw new Error("No upload expected");
      },
    };
    override async openChange(input: Parameters<FakeForge["openChange"]>[0]) {
      const opened = await super.openChange(input);
      this.change = { ...opened, body: input.body, draft: input.draft === true };
      return this.landed({ ...this.change });
    }
    override async updateChangeBody(change: ForgeChange, body: string, title?: string) {
      await super.updateChangeBody(change, body, title);
      this.landed(undefined);
    }
    override async changeFor(branch: string) {
      if (this.dropRead) {
        this.dropRead = false;
        throw new ForgeError("transient", "GitHub answered 502 to GET /repos/x/y/pulls/42");
      }
      return super.changeFor(branch);
    }
    private landed<T>(answer: T): T {
      const lost = this.lose;
      this.lose = "nothing";
      if (lost === "answer")
        throw new ForgeError("transient", "The connection closed before GitHub answered.");
      if (lost === "read-back") this.dropRead = true;
      return answer;
    }
    async pull(number: number): Promise<ForgePull> {
      const change = this.change as ForgeChange;
      return {
        number,
        state: "open",
        merged: false,
        headSha: change.headSha,
        base: "main",
        branch: change.branch,
        headRepo: "x/y",
        url: change.url ?? undefined,
        title: change.title,
        readiness: change.draft ? "draft" : "clean",
        review: change.draft ? { state: "none", asks: [{ name: "alice" }] } : { state: "approved" },
        approvals: { by: change.draft ? [] : [{ name: "alice" }], changesBy: [] },
      };
    }
    override async putIn(change: ForgeChange, sha: string) {
      if (this.change?.draft) {
        this.calls.push(`putIn ${change.branch} ${sha} refused as a draft`);
        throw new ForgeError("refused", "GitHub answered 405: Pull Request is still a draft");
      }
      return super.putIn(change, sha);
    }
  }

  async function run(opener: (typeof OPENERS)[number], lose: Loss, rename = false) {
    const own = "fm/task-ab12cd34";
    const branch = rename ? "bugfix/abo/recovered-review-draft" : own;
    const forge = new LossyForge();
    forge.opened = { ...forge.opened, headSha: head };
    forge.change =
      opener === "a person" ? { ...forge.opened, branch, body: "", draft: true } : null;
    const { tasks, repos, service, readHead } = setup({
      forge,
      ...(rename
        ? { checkedOut: async () => ({ branch, head, dirty: false, renamedFrom: [own] }) }
        : {}),
    });
    await insertDirectPrTask(tasks, repos, rename ? { deviceId: "remote" } : {});
    repos.configure(tasks.get("ab12cd34")?.repoId as string, {
      origin: "https://github.com/x/y.git",
    });
    readHead.mockResolvedValue(head);
    tasks.delivery.updateChangePresentation(
      "ab12cd34",
      () => ({ revisions: [{ ...storyFixture(), destination }], receipts: [] }),
      branch,
    );
    const open = () =>
      service.publication.open("ab12cd34", { title: "fix: ship it", presentation: 1 });
    forge.lose = lose;
    await open();
    // The crewmate's next infinitary-change-axi open reconciles the write whose outcome was lost.
    if (lose !== "nothing") await open();
    forge.states = ["success"];
    await service.checks.run("ab12cd34");
    const click = await service.merges.merge("ab12cd34", {
      head,
      prNumber: 42,
      approval: "click-1",
      unattended: false,
      beforeDispatch: () => undefined,
    });
    return {
      published: tasks.delivery.changePresentation("ab12cd34")?.published?.state,
      delivery: tasks.get("ab12cd34")?.delivery,
      opened: [...forge.drafts],
      click,
      sent: forge.calls.filter((call) => /^(markReady|putIn)/.test(call)),
    };
  }

  it(`holds for every loss of ${LOSSES.join(", ")} for ${OPENERS.join(" and ")}`, async () => {
    let cases = 0;
    for (const opener of OPENERS)
      for (const lose of LOSSES) {
        cases += 1;
        const where = `${opener}, losing ${lose}`;
        const seen = await run(opener, lose);
        expect(seen.published, where).toBe("confirmed");
        if (opener === "the review rule") {
          expect(seen.opened, where).toEqual([true]);
          expect(seen.delivery?.draftHandoff, where).toBeUndefined();
          expect(seen.click.ok, where).toBe(true);
          expect(seen.sent, where).toEqual([`markReady ${head}`, `putIn fm/task-ab12cd34 ${head}`]);
          expect(seen.delivery?.reviewDraft, where).toMatchObject({
            number: 42,
            draft: false,
            sent: { head, approval: "click-1" },
          });
        } else {
          expect(seen.opened, where).toEqual([]);
          expect(seen.delivery?.reviewDraft, where).toBeUndefined();
          expect(seen.delivery?.draftHandoff, where).toMatchObject({ number: 42, draft: true });
          expect(seen.click, where).toMatchObject({ ok: false, stop: "draft" });
          expect(seen.sent, where).toEqual([]);
        }
      }
    expect(cases).toBe(OPENERS.length * LOSSES.length);
  });

  it("keeps a renamed task branch's draft record when its opening answer was lost", async () => {
    const seen = await run("the review rule", "answer", true);

    expect(seen.opened).toEqual([true]);
    expect(seen.delivery?.reviewDraft).toMatchObject({ number: 42, draft: false });
    expect(seen.click).toMatchObject({ ok: true });
    expect(seen.sent).toEqual([
      `markReady ${head}`,
      `putIn bugfix/abo/recovered-review-draft ${head}`,
    ]);
  });
});
