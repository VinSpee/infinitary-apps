import type { BatchMember, BatchRebuild, BatchRecord, OpenBatch } from "@shared/batches";
import { heldVersions } from "./repairSet";

/** The changes, by task and approved version, the open batch's version carries. */
export function carriedBy(open: OpenBatch): BatchRebuild["members"] {
  return open.members.map(({ taskId, head }) => ({ taskId, head }));
}

/** A version of the open batch's branch and the changes, by task and version, it carried. */
export type BatchBranchVersion = NonNullable<OpenBatch["earlier"]>[number] & {
  /**
   * A version whose every change merged, with an ended batch at that version or, as with an
   * earlier version of the waiting batch, through later ones. The default branch holds its work as
   * commits of its own, so a change built on it is still read from it, whatever its changes are.
   */
  landed?: true;
};

/**
 * The versions of the open batch's branch `record` names now: the batch's own and each early
 * run's. While the batch holds, its repair set lists what its version carries: the batch's own
 * list loses a change sent back, and a record saved before `OpenBatch.earlier` keeps it nowhere else.
 */
function namedBatchVersions(record: Pick<BatchRecord, "open" | "repairSet">): BatchBranchVersion[] {
  const open = record.open;
  if (!open) return [];
  const runs = (record.repairSet?.fixes ?? []).flatMap((fix) =>
    fix.trial
      ? [
          {
            head: fix.trial.head,
            members: fix.trial.members.map(({ taskId, head }) => ({ taskId, head })),
          },
        ]
      : [],
  );
  const held = open.hold?.head === open.head ? record.repairSet?.members : undefined;
  const members = held?.length
    ? held.map(({ taskId, head }) => ({ taskId, head }))
    : carriedBy(open);
  return [{ head: open.head, members }, ...runs];
}

/**
 * Every version the open batch's branch carried while it stayed open, with
 * the changes each carried when it was first saved: the batch's version now,
 * each early run's (`repairSet.fixes[].trial`), and each one kept since
 * (`OpenBatch.earlier`, `keptBatchVersions`), whose changes stand over the
 * batch's own list, which loses a change that leaves. Empty with no open batch.
 */
export function openBatchVersions(
  record: Pick<BatchRecord, "open" | "repairSet">,
): BatchBranchVersion[] {
  const earlier = record.open?.earlier ?? [];
  const kept = new Set(earlier.map((version) => version.head));
  return [...namedBatchVersions(record).filter((version) => !kept.has(version.head)), ...earlier];
}

/**
 * `next`, as the record is about to be saved over `previous`, keeping on its
 * open batch each version that batch's branch carried, with the changes it
 * was first saved with, once `next` no longer names it with them
 * (`OpenBatch.earlier`): a combine again, a promoted or dropped early run, a
 * generated commit, or a change that left the batch, whose work its version
 * still holds until the batch is combined again (`withdraw`, `./line`). A
 * crewmate may build its change on any version the branch showed, and the
 * record is all that later says which one its approved head sat on and
 * whether that one carried the change itself (`builtOnVersions`, `./line`).
 * A batch on another branch is another batch and starts with none; what a
 * version that held carried stays with the record (`withHeldCarried`). The
 * same record when nothing is to be kept.
 */
export function keptBatchVersions(previous: BatchRecord, saved: BatchRecord): BatchRecord {
  const next = withHeldCarried(previous, saved);
  const open = next.open;
  if (!open || previous.open?.branch !== open.branch) return next;
  // The first entry for a version wins, so the changes it was first saved with stand.
  const first = new Map<string, BatchBranchVersion>();
  for (const version of [
    ...(previous.open.earlier ?? []),
    ...(open.earlier ?? []),
    ...namedBatchVersions(previous),
  ])
    if (!first.has(version.head)) first.set(version.head, version);
  const named = new Set(namedBatchVersions(next).map((version) => JSON.stringify(version)));
  const earlier = [...first.values()].filter((version) => !named.has(JSON.stringify(version)));
  const earlierCommits = keptCommits({ ...previous, open: previous.open }, next, earlier);
  const same =
    JSON.stringify(earlier) === JSON.stringify(open.earlier ?? []) &&
    JSON.stringify(earlierCommits) === JSON.stringify(open.earlierCommits ?? []);
  if (same) return next;
  const { earlierCommits: _was, ...rest } = open;
  return {
    ...next,
    open: { ...rest, earlier, ...(earlierCommits.length ? { earlierCommits } : {}) },
  };
}

function withoutBody({ body: _body, ...member }: BatchMember): Omit<BatchMember, "body"> {
  return member;
}

/** The commits a version of the open batch's branch was made of (`OpenBatch.earlierCommits`). */
type VersionCommits = NonNullable<OpenBatch["earlierCommits"]>[number];

/**
 * The commits of every version of the open batch's branch `record` still names them for: each one
 * kept since, the batch's own and each early run's. The batch's own list loses a change that left
 * while its version stands, so a kept entry for that version comes first.
 */
export function versionCommits(record: Pick<BatchRecord, "open" | "repairSet">): VersionCommits[] {
  const open = record.open;
  if (!open) return [];
  const runs = (record.repairSet?.fixes ?? []).flatMap(({ trial }) => (trial ? [trial] : []));
  return [
    ...(open.earlierCommits ?? []),
    ...[open, ...runs].map(({ head, generated, members }) => ({
      head,
      ...(generated !== undefined ? { generated } : {}),
      members: members.map(withoutBody),
    })),
  ];
}

function namesEvery(commits: VersionCommits, version: BatchBranchVersion): boolean {
  return (
    commits.head === version.head &&
    version.members.every((carried) =>
      commits.members.some(
        (member) => member.taskId === carried.taskId && member.head === carried.head,
      ),
    )
  );
}

/**
 * The commits to keep on `next`'s open batch (`OpenBatch.earlierCommits`): those of each of
 * `earlier`, and of a version `next` still names whose own list no longer has every change it
 * carried, as when one is sent back from a held batch.
 */
function keptCommits(
  previous: Pick<BatchRecord, "open" | "repairSet">,
  next: BatchRecord,
  earlier: readonly BatchBranchVersion[],
): VersionCommits[] {
  const { earlierCommits: _kept, ...bare } = next.open as OpenBatch;
  const own = versionCommits({ ...next, open: bare });
  const short = namedBatchVersions(next).filter(
    (version) => !own.some((commits) => namesEvery(commits, version)),
  );
  const known = [...versionCommits(previous), ...versionCommits(next)];
  return [...earlier, ...short].flatMap(
    (version) => known.find((commits) => namesEvery(commits, version)) ?? [],
  );
}

/**
 * How long a version of an ended batch's branch stays on the record: over
 * the longest measured between an approved version and a repair of it, 8.5
 * days among 2,243 repairs. It bounds a list the app rewrites on every pass.
 */
export const ENDED_VERSIONS_KEPT_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * `next`, as the record is about to be saved over `previous` at `now`, with
 * the versions a batch's branch carried kept on it: on the batch while it
 * stays open (`keptBatchVersions`), and on the record once it has ended
 * (`keptEndedVersions`), which comes first because an ended version may be
 * one whose changes the record then keeps (`withHeldCarried`), and the waiting
 * batch's versions beside them (`keptShownVersions`).
 * `Batches.save` writes nothing else.
 */
export function withBatchVersions(
  previous: BatchRecord,
  next: BatchRecord,
  now: number,
): BatchRecord {
  const ended = keptEndedVersions(previous, next, now);
  return keptBatchVersions(previous, keptShownVersions(previous, ended, now));
}

/**
 * How many of the newest tips keep their changes, and as many of the told versions; an older one
 * is only named. A tip is made again about a hundred times a day and lists every waiting change,
 * and the app rewrites the record on every pass.
 */
export const SHOWN_VERSIONS_READ = 20;

/**
 * `record` naming the version of the waiting batch the clone is about to show, before it does; none
 * where it shows no waiting change. The one shown until now keeps its name from `now` on.
 */
export function withShownVersion(
  record: BatchRecord,
  version: BatchBranchVersion | undefined,
  now: number,
): BatchRecord {
  type Shown = NonNullable<BatchRecord["shownVersions"]>[number];
  const shownVersions = (record.shownVersions ?? []).flatMap(({ shown, ...each }): Shown[] =>
    each.head === version?.head ? [] : [shown ? { ...each, at: now } : each],
  );
  if (version)
    shownVersions.push({ head: version.head, at: now, members: version.members, shown: true });
  return { ...record, shownVersions };
}

/**
 * The version a tip of the waiting batch is: the changes of the version it stands on, then its
 * own. With none where the record cannot say what the version beneath carried. The changes of one
 * that merged whole are the default branch's by now, and listed they would pile up tip after tip.
 */
export function tipVersion(
  record: BatchRecord,
  tip: { onto: string; head: string; members: BatchBranchVersion["members"] },
): BatchBranchVersion {
  const beneath = recordedVersions(record).find((version) => version.head === tip.onto);
  const unknown = beneath && !beneath.landed && beneath.members.length === 0;
  const waiting = beneath?.landed ? [] : (beneath?.members ?? []);
  const members = unknown ? [] : [...waiting, ...tip.members];
  return { head: tip.head, members: members.map(({ taskId, head }) => ({ taskId, head })) };
}

/**
 * `next`, as the record is about to be saved over `previous` at `now`, with
 * the versions of the waiting batch a crewmate may have built on
 * (`BatchRecord.shownVersions`). `previous`'s own stay, so a step that began
 * from an older reading loses none, and a told version joins them once its
 * task closed and `rebuilds` no longer names it. The open batch's and ended
 * batches' versions have lists of their own.
 */
function keptShownVersions(previous: BatchRecord, next: BatchRecord, now: number): BatchRecord {
  type Shown = NonNullable<BatchRecord["shownVersions"]>[number];
  const elsewhere = new Set([
    ...openBatchVersions(next).map((version) => version.head),
    ...(next.endedVersions ?? []).map((version) => version.head),
    ...toldVersions(next).map((version) => version.head),
  ]);
  const untold = toldVersions(previous)
    .filter((version) => !elsewhere.has(version.head))
    .map((version): Shown => ({ ...version, at: now, told: true }));
  const byHead = new Map<string, Shown>();
  for (const version of [...(previous.shownVersions ?? []), ...(next.shownVersions ?? [])]) {
    const was = byHead.get(version.head);
    const [newer, older] = was && was.at > version.at ? [was, version] : [version, was];
    byHead.set(version.head, {
      ...newer,
      members: newer.members.length || !older ? newer.members : older.members,
      ...(older?.told ? { told: true } : {}),
    });
  }
  for (const version of untold)
    byHead.set(version.head, { ...byHead.get(version.head), ...version });
  const read = { tips: SHOWN_VERSIONS_READ, told: SHOWN_VERSIONS_READ };
  const shownVersions = [...byHead.values()]
    // The one shown stays however long it stands: a crewmate may build on it today.
    .filter((version) => version.shown || now - version.at <= ENDED_VERSIONS_KEPT_MS)
    .sort((a, b) => Number(!!a.shown) - Number(!!b.shown) || a.at - b.at)
    .reverse()
    .map((version) => {
      const left = read[version.told ? "told" : "tips"]--;
      return left > 0 || !version.members.length ? version : { ...version, members: [] };
    })
    .reverse();
  if (JSON.stringify(shownVersions) === JSON.stringify(next.shownVersions ?? [])) return next;
  const { shownVersions: _stale, ...rest } = next;
  return shownVersions.length ? { ...rest, shownVersions } : rest;
}

/** Each version a crewmate was told to rebuild on that carried changes. */
function toldVersions(record: BatchRecord): BatchBranchVersion[] {
  return (record.rebuilds ?? [])
    .flatMap((entry) => [entry, ...(entry.earlier ?? [])])
    .filter((entry) => entry.members.length > 0)
    .map(({ on, members }) => ({ head: on, members }));
}

/**
 * `next`, as the record is about to be saved over `previous` at `now`,
 * keeping the versions the open batch's branch carried once that batch is
 * gone from it (`BatchRecord.endedVersions`): it merged, closed, was
 * stopped, lost its last change or moved to another branch. A merge writes
 * new commits on the default branch and a closed batch leaves none, so for
 * a change approved on one of those versions the record is all that says
 * what it was built on. The list is always `previous`'s own, so a step that
 * began from an older reading loses none, and what is older than
 * `ENDED_VERSIONS_KEPT_MS` goes. The same record when nothing moves.
 */
function keptEndedVersions(previous: BatchRecord, next: BatchRecord, now: number): BatchRecord {
  const ended = previous.open?.branch === next.open?.branch ? [] : openBatchVersions(previous);
  const kept = (previous.endedVersions ?? []).filter(
    (version) => now - version.at <= ENDED_VERSIONS_KEPT_MS,
  );
  const named = new Set(kept.map((version) => version.head));
  const endedVersions = [
    ...kept,
    ...ended
      .filter((version) => !named.has(version.head))
      .map(({ head, members }) => ({
        head,
        at: now,
        tasks: members.filter((member) => !mergedAt(next, member)).map((member) => member.taskId),
      })),
  ];
  if (JSON.stringify(endedVersions) === JSON.stringify(next.endedVersions ?? [])) return next;
  const { endedVersions: _stale, ...rest } = next;
  return endedVersions.length ? { ...rest, endedVersions } : rest;
}

/**
 * Whether a change a batch version carried has merged at the version it had
 * there: its files are then on the default branch, so that batch version
 * hides none of them from a later version of the change built on it.
 */
export function mergedAt(record: BatchRecord, carried: BatchRebuild["members"][number]): boolean {
  return record.receipts.some(
    (entry) => entry.taskId === carried.taskId && entry.head === carried.head,
  );
}

/**
 * Each version a tell to `taskId`'s crewmate or the open batch's branch
 * names, with the changes it carried: those it was told to rebuild on, and
 * every one that branch carried (`openBatchVersions`).
 */
export function carriedVersions(record: BatchRecord, taskId: string): BatchBranchVersion[] {
  const told = record.rebuilds?.find((entry) => entry.taskId === taskId);
  return [
    ...(told ? [told, ...(told.earlier ?? [])] : []).map(({ on, members }) => ({
      head: on,
      members,
    })),
    ...openBatchVersions(record),
  ];
}

/**
 * The versions the record knows carried `taskId`'s own change at a version
 * that has not merged (`mergedAt`), which are never that change's base.
 */
export function versionsCarryingOwn(record: BatchRecord, taskId: string): Set<string> {
  const marked = [...record.line, ...(record.open?.members ?? [])].flatMap((entry) =>
    entry.taskId === taskId && entry.onBatch ? [entry.onBatch] : [],
  );
  return new Set([
    ...[...carriedVersions(record, taskId), ...marked, ...(record.heldCarried ?? [])]
      .filter((version) =>
        version.members.some((member) => member.taskId === taskId && !mergedAt(record, member)),
      )
      .map((version) => version.head),
    ...(record.endedVersions ?? [])
      .filter((version) => version.tasks.includes(taskId))
      .map((version) => version.head),
  ]);
}

/**
 * The versions of ended batches' branches that `taskId`'s change may have
 * been approved on: every one the record still keeps that did not carry the
 * change itself. They say what an approved version was built on and nothing
 * of where a change may go now, so `builtOnVersions` (`./line`) leaves them out.
 */
export function endedBuiltOnVersions(record: BatchRecord, taskId: string): string[] {
  const carryingIt = versionsCarryingOwn(record, taskId);
  return (record.endedVersions ?? [])
    .map((version) => version.head)
    .filter((head) => !carryingIt.has(head));
}

/**
 * Every batch or practice version a change's branch may hold other changes'
 * work from, with the changes each carried: those the record keeps apart
 * (`BatchRecord.heldCarried`), those the open batch's branch carried
 * (`openBatchVersions`), those any crewmate was told to rebuild on, those of
 * ended batches, and every tip of the waiting batch the clone showed
 * (`BatchRecord.shownVersions`). One whose changes the record cannot say is
 * among them with none, so a change built on it is left out rather than
 * carried with work nobody can name (`ownWork`, `./ownEarlier`); one whose
 * every change merged at its version there says so (`landed`), beside its
 * changes where the record still names them. The receipts that says it from
 * outlive their tasks (`pruned`, `./line`).
 */
export function recordedVersions(record: BatchRecord): BatchBranchVersion[] {
  const first = new Map<string, BatchBranchVersion>();
  for (const version of [
    ...(record.heldCarried ?? []),
    ...openBatchVersions(record),
    ...toldVersions(record),
    ...(record.shownVersions ?? []).map(({ head, members }) => ({ head, members })),
    ...(record.endedVersions ?? []).map(({ head }) => ({ head, members: [] })),
  ])
    if (!first.has(version.head)) first.set(version.head, version);
  const endedWhole = new Set(
    (record.endedVersions ?? []).flatMap(({ head, tasks }) => (tasks.length ? [] : [head])),
  );
  return [...first.values()].map((version) =>
    endedWhole.has(version.head) ||
    (version.members.length > 0 && version.members.every((member) => mergedAt(record, member)))
      ? { ...version, landed: true }
      : version,
  );
}

/**
 * The versions of ended batches that carried a change which has not merged at
 * its version there: work that must not come back with a change built on one.
 * On any other, all of that work is on the default branch.
 */
function endedWithDepartures(record: BatchRecord): string[] {
  return (record.endedVersions ?? [])
    .filter((version) => version.tasks.length > 0)
    .map((version) => version.head);
}

/**
 * `next` with what each version it names outside the open batch carried. A
 * declared fix, its held versions and the base verified for it outlive the
 * batch (`repairSet`), as an ended batch's version does (`endedVersions`),
 * while `openBatchVersions` ends with it, and only these lists say which of a
 * version's commits is whose. A version neither record can name is left
 * without an entry; an ended one whose changes neither can say is kept with
 * none, which still names it as a version nobody can read (`recordedVersions`).
 */
function withHeldCarried(previous: BatchRecord, next: BatchRecord): BatchRecord {
  // Either record may only name a version whose changes the other still says.
  const known = [...recordedVersions(previous), ...recordedVersions(next)]
    .filter((version) => !version.landed || version.members.length > 0)
    .map(({ head, members }) => ({ head, members }))
    .sort((a, b) => Number(b.members.length > 0) - Number(a.members.length > 0));
  const named = new Set([
    ...heldVersions(next),
    ...endedWithDepartures(next),
    ...(next.repairSet?.fixes ?? []).flatMap((fix) => (fix.base ? [fix.base] : [])),
    ...[...next.line, ...(next.open?.members ?? [])].flatMap((entry) =>
      entry.heldBase ? [entry.heldBase] : [],
    ),
  ]);
  const heldCarried = [...named].flatMap(
    (head) => known.find((version) => version.head === head) ?? [],
  );
  if (JSON.stringify(heldCarried) === JSON.stringify(next.heldCarried ?? [])) return next;
  const { heldCarried: _was, ...rest } = next;
  return heldCarried.length ? { ...rest, heldCarried } : rest;
}
