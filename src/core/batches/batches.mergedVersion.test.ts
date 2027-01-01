import { type BatchChange, type BatchRecord, repairTrialOf } from "@shared/batches";
import { englishOf } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import {
  failed,
  id,
  passed,
  REPO,
  type StandInPull,
  setup,
} from "../../../tests/helpers/batchesHarness";
import { batchPlaceAttempt } from "../orchestrator/batchPlaceAttempt";
import { batchStatus } from "./line";
import { BATCH_WORDS } from "./words";

/**
 * Outside issue #2971: the host merged a batch at an earlier version than the one the app held,
 * and the batch stayed open and stopped every later merge. Its task asks: "when the merged version
 * is one in open.earlier, settle the changes it carried, put the others back in line with their
 * approvals and end the batch"; "for a merged version the app does not know, hold the batch, say
 * so to the person and the first mate, and offer a way out"; "never put waiting changes on a pull
 * request that merged, and never send a rebuild to a version that did not merge".
 */

const change = (taskId: string, at: number): BatchChange => ({
  taskId,
  branch: `inf/${taskId}`,
  head: id(`${taskId} v1`),
  title: `fix(${taskId}): change ${taskId}`,
  body: `- ${taskId}.`,
  at,
});
const A = change("alpha", 1000);
const B = change("bravo", 2000);
const C = change("charlie", 3000);
const D = change("delta", 4000);
const WAITING = change("waiting", 5000);
const LATE = change("late", 7000);

type Home = ReturnType<typeof setup>;

/** The host merges #31 at the version it holds now, by hand on its page or from its own queue. */
function hostMerges(home: Home, { deletesBranch = false } = {}): string {
  home.host.land(31, "rebase");
  home.host.queued.delete(31);
  const pull = home.host.pulls.get(31) as StandInPull;
  if (deletesBranch) home.host.branches.delete(pull.branch);
  return pull.head;
}

/** Four approved changes on #31 with their checks passed, and one more waiting behind it. */
async function batchOfFour(opts: Parameters<typeof setup>[1] = {}): Promise<Home> {
  const home = setup(undefined, opts);
  for (const entry of [A, B, C, D]) home.approve(entry);
  await home.pass();
  await home.pass();
  expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta"]);
  await home.approve(WAITING);
  await home.pass();
  return home;
}

/** The person closes a member's task: its approval ends and its change leaves the batch. */
async function closes(home: Home, entry: BatchChange): Promise<void> {
  home.approvals.delete(entry.taskId);
  home.closedTasks.add(entry.taskId);
  await home.batches.withdraw(REPO, entry.taskId);
}

/** The record as an app that behaved otherwise saved it. */
function saved(home: Home, edit: (record: BatchRecord) => void): void {
  const record = structuredClone(home.record());
  edit(record);
  home.repos.recordBatch(REPO, record);
}

const receipts = (home: Home) => home.record().receipts.map((entry) => entry.taskId);
/** The changes #31 is kept as merged with; a closed task's receipt goes at the next pass. */
const mergedWith = (home: Home) =>
  (home.record().finished ?? [])
    .filter((batch) => batch.number === 31 && batch.outcome === "merged")
    .flatMap((batch) => batch.members.map((member) => member.taskId));
const pushedTo = (home: Home, branch: string) =>
  home.heard.pushes.filter((push) => push.branch === branch).length;

/**
 * #31 is over: it merged exactly `merged`, each open task's change has its receipt, nothing went up on its branch since `pushes`, and
 * the next batch is a new pull request of exactly `next`.
 */
async function ended(
  home: Home,
  want: { merged: string[]; next: string[]; branch: string; pushes: number },
): Promise<void> {
  for (let pass = 0; pass < 4; pass++) await home.pass();
  expect(mergedWith(home).sort()).toEqual([...want.merged].sort());
  expect(home.heard.settled.flat()).toEqual(expect.arrayContaining(want.merged));
  expect(receipts(home).sort()).toEqual(
    want.merged.filter((taskId) => !home.closedTasks.has(taskId)).sort(),
  );
  expect(pushedTo(home, want.branch)).toBe(want.pushes);
  expect(home.record().open?.number).toBe(32);
  expect(home.members().sort()).toEqual([...want.next].sort());
  expect(home.record().line).toEqual([]);
}

describe("a batch the host merged at an earlier version of its branch (#2971)", () => {
  it("settles all four changes of the merged version when one leaves and the host merges while the app combines again", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.whileCombining(() => hostMerges(home));
    await closes(home, D);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  // The report's record, saved by a version of the app that pushed the new combine after the
  // merge: the app holds the later version and `earlier` names the merged one, with no commits.
  it.each([
    ["at the next pass", async (_home: Home) => {}],
    ["after a restart", (home: Home) => home.restart()],
    [
      "a day later, with a new approval",
      async (home: Home) => {
        await home.approve(LATE);
        home.advance(24 * 60 * 60 * 1000);
      },
    ],
  ])("ends a batch already stuck on a later version, %s", async (name, later) => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    expect(home.members()).toEqual(["alpha", "bravo", "charlie"]);
    const pull = home.host.pulls.get(31) as StandInPull;
    const later3 = home.host.branches.get(branch) as string;
    const four = home.open().earlier?.[0]?.head as string;
    home.host.branches.set(branch, four);
    expect(hostMerges(home)).toBe(four);
    home.host.branches.set(branch, later3);
    expect(pull.head).toBe(four);
    saved(home, (record) => {
      if (record.open) delete record.open.earlierCommits;
    });
    const pushes = pushedTo(home, branch);
    await later(home);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: name.startsWith("a day") ? ["waiting", "late"] : ["waiting"],
      branch,
      pushes,
    });
  });

  it("settles the merged version and keeps a member's newer approval in line", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    const newer = { ...B, head: id("bravo v2") };
    home.whileCombining(() => hostMerges(home));
    await home.approve(newer);
    for (let pass = 0; pass < 4; pass++) await home.pass();
    expect(home.record().receipts.find((entry) => entry.taskId === "bravo")?.head).toBe(B.head);
    expect(pushedTo(home, branch)).toBe(pushes);
    expect(home.record().open?.number).toBe(32);
    expect(home.open().members.map(({ taskId, head }) => ({ taskId, head }))).toContainEqual({
      taskId: "bravo",
      head: newer.head,
    });
  });

  it("settles it when the host read the batch behind and merged it during the new combine", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.whileCombining(() => hostMerges(home));
    home.host.report([passed("build")]);
    home.host.ready("behind");
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  it("sends a cut push no more once the pull request merged without it", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.cutPushes("lost", "lost", "lost");
    await closes(home, D);
    await home.pass();
    hostMerges(home);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  it.each([false, true])(
    "settles it when GitHub's merge queue merged during the combine (branch deleted: %s)",
    async (deletesBranch) => {
      const home = await batchOfFour();
      const { branch } = home.open();
      home.host.mergeQueue = true;
      home.host.report([passed("build")]);
      home.host.ready("clean");
      await home.pass();
      expect(home.open().queued).toBe(home.open().head);
      const pushes = pushedTo(home, branch);
      home.whileCombining(() => hostMerges(home, { deletesBranch }));
      await closes(home, D);
      await ended(home, {
        merged: ["alpha", "bravo", "charlie", "delta"],
        next: ["waiting"],
        branch,
        pushes,
      });
    },
  );

  it("puts a change only the later version carried back in line with its approval", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    const three = home.open().head;
    // The host merges the version of four, then a repair's version adds nothing; a change that
    // joined after the merged version goes back in front of the line.
    const four = home.open().earlier?.[0]?.head as string;
    saved(home, (record) => {
      if (!record.open) return;
      const joined = record.line.find((entry) => entry.taskId === "waiting") as BatchChange;
      record.line = [];
      record.open.members.push({ ...joined, commit: id("waiting combined") });
    });
    home.host.branches.set(branch, four);
    hostMerges(home);
    home.host.branches.set(branch, three);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes: pushedTo(home, branch),
    });
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    "puts no waiting change on the merged pull request once every member left (paused: %s, host refuses the close: %s)",
    async (paused, refuses) => {
      const home = await batchOfFour();
      const { branch } = home.open();
      const pushes = pushedTo(home, branch);
      hostMerges(home);
      if (refuses) home.host.closeRefusal = "Validation Failed";
      if (paused) await home.batches.control(REPO, { control: "pause" });
      for (const entry of [A, B, C, D]) await closes(home, entry);
      await home.pass();
      if (paused) await home.batches.control(REPO, { control: "resume" });
      home.host.closeRefusal = undefined;
      await ended(home, {
        merged: ["alpha", "bravo", "charlie", "delta"],
        next: ["waiting"],
        branch,
        pushes,
      });
    },
  );

  it("records the merge when Stop finds the pull request merged at an earlier version", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    const three = home.open().head;
    home.host.branches.set(branch, home.open().earlier?.[0]?.head as string);
    hostMerges(home);
    home.host.branches.set(branch, three);
    await home.batches.control(REPO, { control: "stop", head: three });
    expect(receipts(home).sort()).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(home.record().open).toBeUndefined();
    expect(home.record().line.map((entry) => entry.taskId)).toEqual(["waiting"]);
  });

  it("tells no waiting change to rebuild on a version that did not merge", async () => {
    const home = await batchOfFour({ rebuilding: true });
    home.clashingOpen.add(WAITING.head);
    home.whileCombining(() => hostMerges(home));
    await closes(home, D);
    for (let pass = 0; pass < 4; pass++) await home.pass();
    const merged = (home.host.pulls.get(31) as StandInPull).head;
    expect(home.heard.rebuilds.filter((told) => told.on !== merged)).toEqual([]);
  });
});

describe("a batch the host merged at a version the app does not know (#2971)", () => {
  /** Someone pushes a commit of their own to the batch's branch, and the host merges that. */
  function mergesHandPush(home: Home): string {
    const { branch, head } = home.open();
    const pushed = id("a commit pushed by hand");
    home.host.carried.set(pushed, [
      ...(home.host.carried.get(head) ?? []),
      { sha: pushed, title: "a commit pushed by hand" },
    ]);
    home.host.branches.set(branch, pushed);
    return hostMerges(home);
  }

  async function mergedByHand(): Promise<{ home: Home; merged: string; pushes: number }> {
    const home = await batchOfFour();
    const pushes = pushedTo(home, home.open().branch);
    const merged = mergesHandPush(home);
    await home.pass();
    return { home, merged, pushes };
  }

  it("holds the batch, records no change as merged, and tells the person and the first mate", async () => {
    const { home, merged, pushes } = await mergedByHand();
    const { branch } = home.open();
    for (let pass = 0; pass < 5; pass++) await home.pass();
    expect(home.open().hold).toMatchObject({ reason: "merge-way", mergedUnknown: true });
    expect(receipts(home)).toEqual([]);
    expect(home.heard.settled).toEqual([]);
    expect(pushedTo(home, branch)).toBe(pushes);
    expect(new Set(home.heard.mergedUnknown)).toEqual(new Set([merged]));
    const told = home.heard.notes.map((note) => englishOf(note));
    expect(told.filter((line) => line.includes("a version Infinitary does not know"))).toHaveLength(
      1,
    );
  });

  it("puts every change back in line for a new pull request on Try again", async () => {
    const { home, pushes } = await mergedByHand();
    const { branch, head } = home.open();
    expect(await home.batches.answer(REPO, { action: "try-again", head })).toBeUndefined();
    await home.pass();
    expect(home.record().open?.number).toBe(32);
    expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta", "waiting"]);
    expect(receipts(home)).toEqual([]);
    expect(pushedTo(home, branch)).toBe(pushes);
  });

  it("refuses to send changes back, naming Try again, and says Stop left it held", async () => {
    const { home } = await mergedByHand();
    const { head } = home.open();
    const back = await home.batches.answer(REPO, {
      action: "send-back",
      head,
      changes: [{ taskId: A.taskId, reason: "not yet" }],
    });
    expect(back).toEqual(BATCH_WORDS.mergedUnknownSendBack);
    expect(await home.batches.control(REPO, { control: "stop", head })).toEqual(
      BATCH_WORDS.stopHeld("#31"),
    );
    expect(home.open().hold).toMatchObject({ mergedUnknown: true });
    expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });

  it("holds the batch when Stop is the first to find the merge, and says it is held", async () => {
    const home = await batchOfFour();
    const { head } = home.open();
    mergesHandPush(home);
    expect(await home.batches.control(REPO, { control: "stop", head })).toEqual(
      BATCH_WORDS.stopHeld("#31"),
    );
    expect(home.open().hold).toMatchObject({ mergedUnknown: true });
    expect(receipts(home)).toEqual([]);
  });

  // From the change's independent review: a crewmate asking about its change was told the batch
  // could not be merged, though it did merge.
  it("tells a change's crewmate the batch merged at a version the app does not know", async () => {
    const { home } = await mergedByHand();
    const place = home.place(A);
    if (place?.state !== "waiting") throw new Error("the change waits in its held batch");
    expect(batchStatus(place)?.words).toBe(
      "Its batch is held because it merged where the project lives at a version the app does not know",
    );
    expect(batchPlaceAttempt(home.forge, place, { head: A.head })?.text).toBe(
      "Cannot merge yet - Waiting for the batch check: the change is in batch #31, which merged where the project lives at a version the app does not know, so it is held until Try again puts its changes back in line.",
    );
  });
});

// From the change's independent review. The host took the app's own merge and then names a version
// other than the batch's, as Bitbucket Cloud can, whose merge is not pinned to a version. The
// task asks to "hold the batch ... and offer a way out" only "for a merged version the app does
// not know", and `finish` believes a differing reading once a second one says the same.
describe("a merge the app sent that the host then reads at another version", () => {
  const OTHER = id("a version nobody pushed");
  const ENDPOINT = id("the commit that merge wrote");

  /** #31 merged by the app, each later reading of it as `reading` edits what the host holds. */
  async function sentMerge(reading: { headSha?: string; mergedSha?: string | undefined }) {
    const home = await batchOfFour();
    const pull = home.forge.pull?.bind(home.forge);
    if (!pull) throw new Error("the stand-in host reads pull requests");
    home.forge.pull = async (number) => {
      const read = await pull(number);
      return read.merged ? { ...read, ...reading } : read;
    };
    home.host.report([passed("build")]);
    home.host.ready("clean");
    await home.pass();
    expect(home.host.merges).toHaveLength(1);
    return home;
  }

  it("offers Try again that works once two readings name a version the app does not know", async () => {
    const home = await sentMerge({ headSha: OTHER, mergedSha: ENDPOINT });
    expect(home.open().hold).toBeUndefined();
    await home.pass();
    const { head, hold, unconfirmed } = home.open();
    expect(hold).toMatchObject({ mergedUnknown: true });
    expect(unconfirmed?.result?.members).toHaveLength(4);
    expect(await home.batches.answer(REPO, { action: "try-again", head })).toBeUndefined();
    await home.pass();
    expect(home.record().open?.number).toBe(32);
    expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta", "waiting"]);
    expect(home.host.merges).toHaveLength(1);
  });

  it.each([
    ["another version", { headSha: OTHER, mergedSha: undefined }],
    ["no version", { headSha: "", mergedSha: ENDPOINT }],
  ])(
    "waits for a later reading while one names %s and no way to tell it apart",
    async (_, reading) => {
      const home = await sentMerge(reading);
      for (let pass = 0; pass < 3; pass++) await home.pass();
      expect(home.open().hold).toBeUndefined();
      expect(home.heard.mergedUnknown).toEqual([]);
      Object.assign(reading, { headSha: home.open().head, mergedSha: home.host.main.at(-1)?.sha });
      await home.pass();
      expect(receipts(home)).toEqual(["alpha", "bravo", "charlie", "delta"]);
    },
  );

  it("waits while a reading names the batch's own version with another version's merge commit", async () => {
    const reading: { headSha: string; mergedSha?: string } = {
      headSha: OTHER,
      mergedSha: ENDPOINT,
    };
    const home = await sentMerge(reading);
    reading.headSha = home.open().head;
    for (let pass = 0; pass < 3; pass++) await home.pass();
    expect(home.open().hold).toBeUndefined();
    expect(home.heard.mergedUnknown).toEqual([]);
    reading.mergedSha = home.host.main.at(-1)?.sha as string;
    await home.pass();
    expect(receipts(home)).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });
});

// From the change's independent review: "each version's changes keep the commit they had in it,
// which the receipts are read by" (docs/forge.md, "A batch merged at another version").
describe("the commits of a held batch's versions, once the host merged one", () => {
  const FIX: BatchChange = { ...change("fix", 6000) };

  async function heldBatch(open: () => Promise<Home> = batchOfFour) {
    const home = await open();
    home.host.report([failed("unit-tests")]);
    await home.pass();
    const { head, branch, members } = home.open();
    return { home, head, branch, members };
  }
  /** What the landed commits were read by, for each change the merge carried. */
  const readBy = (home: Home) =>
    home.heard.landedMembers
      .at(-1)
      ?.map(({ taskId, title, commit }) => ({ taskId, title, commit }));
  const named = (members: readonly { taskId: string; title: string; commit: string }[]) =>
    members.map(({ taskId, title, commit }) => ({ taskId, title, commit }));
  function mergesAt(home: Home, branch: string, head: string): void {
    const now = home.host.branches.get(branch) as string;
    home.host.branches.set(branch, head);
    hostMerges(home);
    home.host.branches.set(branch, now);
  }

  it.each(["during the send-back's combine", "after it went up"])(
    "names every commit of the held version a change was sent back from, merged %s",
    async (when) => {
      const { home, head, branch, members } = await heldBatch();
      if (when.startsWith("during")) home.whileCombining(() => mergesAt(home, branch, head));
      await home.batches.answer(REPO, {
        action: "send-back",
        head,
        changes: [{ taskId: B.taskId, reason: "it breaks the build" }],
      });
      await home.pass();
      if (when.startsWith("after")) {
        expect(home.open().head).not.toBe(head);
        mergesAt(home, branch, head);
        await home.pass();
      }
      expect(readBy(home)).toEqual(named(members));
      expect(receipts(home)).toEqual(["alpha", "bravo", "charlie", "delta"]);
    },
  );

  /** The early run of the declared fix, up on the held batch's branch. */
  async function earlyRun(home: Home, head: string) {
    home.builtOn.set(FIX.head, head);
    await home.batches.declareFix(REPO, FIX.taskId, FIX.head);
    await home.confirm(FIX);
    await home.pass();
    const trial = repairTrialOf(home.record());
    if (!trial) throw new Error("the fix's early run went up");
    return trial;
  }

  it("names every commit of an early run the host merged while the app combined again", async () => {
    const { home, head, branch } = await heldBatch();
    const trial = await earlyRun(home, head);
    home.whileCombining(() => mergesAt(home, branch, trial.head));
    await closes(home, D);
    await home.pass();
    expect(readBy(home)).toEqual(named(trial.members));
    expect(mergedWith(home).sort()).toEqual(["alpha", "bravo", "charlie", "delta", "fix"]);
  });

  it("names every commit of a merged early run the batch's last change left before the app read it", async () => {
    const { home, head, branch } = await heldBatch(async () => {
      const one = setup();
      one.approve(A);
      await one.pass();
      await one.pass();
      return one;
    });
    const trial = await earlyRun(home, head);
    mergesAt(home, branch, trial.head);
    await closes(home, A);
    await home.pass();
    expect(readBy(home)).toEqual(named(trial.members));
    expect(mergedWith(home).sort()).toEqual(["alpha", "fix"]);
  });
});
