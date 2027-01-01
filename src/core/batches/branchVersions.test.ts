import { type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import {
  recordedVersions,
  tipVersion,
  withBatchVersions,
  withShownVersion,
} from "./branchVersions";
import { pruned } from "./line";

// Intent: a bug being fixed: the record never named the versions of the waiting batch a crewmate
// can build on, so a batch committed another waiting change's work under the change built on one.
// This file owns how long the record names each and says what it carried
// (docs/saved-data/waiting-batch-tip.md); `practice.shownTip.bounded.test.ts` owns what a batch
// then commits.

const DAY = 24 * 60 * 60 * 1000;
const sha = (n: number) => n.toString(16).padStart(40, "0");
const LEGEND = { taskId: "task-legend", head: sha(0xa1) };
const FIX = { taskId: "task-fix", head: sha(0xa2) };
const shows = (record: BatchRecord, head: string, at: number, members = [LEGEND, FIX]) =>
  withBatchVersions(record, withShownVersion(record, { head, members }, at), at);
const told = (on: string): NonNullable<BatchRecord["rebuilds"]>[number] => ({
  taskId: "task-neighbour",
  head: sha(0xb2),
  on,
  branch: "refs/heads/infinitary/practice/1",
  members: [LEGEND, FIX],
  at: 1,
  practice: true,
});
const said = (record: BatchRecord, head: string) =>
  recordedVersions(record).find((version) => version.head === head)?.members;

describe("the waiting batch's versions the record names", () => {
  it("say what they carried for the newest twenty tips, and only their name before those", () => {
    let record: BatchRecord = EMPTY_BATCH_RECORD;
    for (let tip = 1; tip <= 21; tip++) record = shows(record, sha(tip), tip);
    expect(said(record, sha(1))).toEqual([]);
    for (let tip = 2; tip <= 21; tip++) expect(said(record, sha(tip))).toEqual([LEGEND, FIX]);
  });

  it("stay while shown, and for fourteen days once another took their place", () => {
    const long = 60 * DAY;
    const first = shows(EMPTY_BATCH_RECORD, sha(1), 0);
    const still = withBatchVersions(first, first, long);
    expect(said(still, sha(1))).toEqual([LEGEND, FIX]);
    const replaced = shows(still, sha(2), long);
    const at = (now: number) => said(withBatchVersions(replaced, replaced, now), sha(1));
    expect(at(long + 14 * DAY)).toEqual([LEGEND, FIX]);
    expect(at(long + 14 * DAY + 1)).toBeUndefined();
    // None waits any more: the last one shown runs out as well.
    const none = withBatchVersions(replaced, withShownVersion(replaced, undefined, long), long);
    expect(withBatchVersions(none, none, long + 14 * DAY + 1).shownVersions).toBeUndefined();
  });

  it("stay while shown though the task told of it closed", () => {
    const rebuilds = [told(sha(1))];
    const shown = { ...shows(EMPTY_BATCH_RECORD, sha(1), 0), rebuilds };
    const { rebuilds: _closed, ...closed } = shown;
    const record = withBatchVersions(shown, closed, 1);
    expect(said(withBatchVersions(record, record, 60 * DAY), sha(1))).toEqual([LEGEND, FIX]);
  });

  it("stay when a step that began before one showed saves the record it read", () => {
    const before = shows(EMPTY_BATCH_RECORD, sha(1), 1);
    const after = shows(before, sha(2), 2);
    const saved = withBatchVersions(after, { ...before, paused: { at: 3 } } as BatchRecord, 3);
    expect(said(saved, sha(2))).toEqual([LEGEND, FIX]);
  });

  it("include one a crewmate was told once its task closed, whatever tips showed since", () => {
    const before: BatchRecord = {
      ...EMPTY_BATCH_RECORD,
      rebuilds: [{ ...told(sha(2)), earlier: [{ on: sha(1), members: [LEGEND] }] }],
    };
    const closed = pruned(before, () => false);
    let record = withBatchVersions(before, closed, 1);
    expect(record.rebuilds ?? []).toEqual([]);
    for (let tip = 1; tip <= 21; tip++) record = shows(record, sha(0x100 + tip), 1 + tip);
    expect(said(record, sha(1))).toEqual([LEGEND]);
    expect(said(record, sha(2))).toEqual([LEGEND, FIX]);
  });

  it("carry what the version beneath carried, and none where the record cannot say it", () => {
    const record = shows(shows(EMPTY_BATCH_RECORD, sha(1), 1, [LEGEND]), sha(2), 2, []);
    const on = (onto: string) => tipVersion(record, { onto, head: sha(3), members: [FIX] }).members;
    expect(on(sha(1))).toEqual([LEGEND, FIX]);
    expect(on(sha(2))).toEqual([]);
    expect(on(sha(9))).toEqual([FIX]);
  });

  it("say every change merged once each has, in whichever batch, though its task closed", () => {
    const merges = (record: BatchRecord, { taskId, head }: typeof LEGEND, at: number) => {
      const receipts = [...record.receipts, { taskId, head, at, number: at }];
      const saved = withBatchVersions(record, { ...record, receipts }, at);
      return withBatchVersions(
        saved,
        pruned(saved, () => false),
        at,
      );
    };
    const landed = (record: BatchRecord) =>
      recordedVersions(record).find((version) => version.head === sha(1))?.landed;
    const one = merges(shows(EMPTY_BATCH_RECORD, sha(1), 1), LEGEND, 2);
    expect(landed(one)).toBeUndefined();
    expect(landed(merges(one, { ...FIX, head: sha(0xff) }, 3))).toBeUndefined();
    const both = merges(one, FIX, 3);
    expect(landed(both)).toBe(true);
    // The receipts go with the version that names them.
    const next = withShownVersion(both, undefined, 4);
    const over = withBatchVersions(next, next, 5 + 14 * DAY);
    expect(pruned(over, () => false).receipts).toEqual([]);
  });

  // A project that merges by fast-forward: its default branch stands at the merged batch's version.
  it("carry nothing of a version beneath that merged whole", () => {
    const record = {
      ...shows(EMPTY_BATCH_RECORD, sha(1), 1, [LEGEND]),
      endedVersions: [{ head: sha(1), at: 2, tasks: [] }],
    };
    expect(recordedVersions(record)).toContainEqual({
      ...{ head: sha(1), members: [LEGEND], landed: true },
    });
    const tip = tipVersion(record, { onto: sha(1), head: sha(3), members: [FIX] });
    expect(tip.members).toEqual([FIX]);
  });

  it("are saved for a project whose batches hold nothing else", () => {
    const db = freshDatabase();
    const id = "repo-meter";
    seedProject(db, { id, name: "meter", path: "/projects/meter", delivery: "queue-pr" });
    new RepoRegistry(db, "/projects").recordBatch(id, shows(EMPTY_BATCH_RECORD, sha(1), 1));
    const read = new RepoRegistry(db, "/projects").get(id)?.batch;
    expect(read && said(read, sha(1))).toEqual([LEGEND, FIX]);
    db.close();
  });
});
