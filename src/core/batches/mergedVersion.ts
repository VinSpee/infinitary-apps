import type { BatchChange, BatchMember, BatchRecord, OpenBatch } from "@shared/batches";
import { type BatchBranchVersion, openBatchVersions, versionCommits } from "./branchVersions";
import { asChange } from "./line";
import { withoutTrial } from "./repairSet";

/** Whether `entry` is the change `carried` names, at that version. */
function sameVersion(
  entry: Pick<BatchChange, "taskId" | "head">,
  carried: Pick<BatchChange, "taskId" | "head">,
): boolean {
  return entry.taskId === carried.taskId && entry.head === carried.head;
}

/**
 * The record once the host merged the open batch's pull request at `merged`, a version its branch
 * carried (`openBatchVersions`): the batch stands at that version again with the changes it
 * carried, those that left since included, so its receipts are read as for any merge. Every other
 * change of the batch goes back to the front of the line as approved, but one the line already
 * holds at a newer version, which stays there. The same record when the batch already stands so;
 * undefined for a version the record cannot name, whose changes nobody can tell.
 */
export function atMergedVersion(
  record: BatchRecord,
  merged: string,
): { record: BatchRecord; back: string[] } | undefined {
  const open = record.open;
  const version = openBatchVersions(record).find((entry) => entry.head === merged);
  if (!open || !version) return undefined;
  const carried = (entry: Pick<BatchChange, "taskId" | "head">) =>
    version.members.some((member) => sameVersion(entry, member));
  if (
    open.head === merged &&
    open.members.length === version.members.length &&
    open.members.every(carried)
  )
    return { record, back: [] };
  const back = open.members.filter(
    (member) => !carried(member) && !record.line.some((entry) => entry.taskId === member.taskId),
  );
  const generated = versionCommits(record).find((entry) => entry.head === merged)?.generated;
  const { pushing: _pushing, ...rest } = withoutTrial(record);
  return {
    record: {
      ...rest,
      line: [...back.map(asChange), ...record.line.filter((entry) => !carried(entry))],
      leftOut: record.leftOut.filter((entry) => !carried(entry)),
      open: {
        branch: open.branch,
        ...(open.origin !== undefined ? { origin: open.origin } : {}),
        head: merged,
        base: open.base,
        ...(open.number !== undefined ? { number: open.number } : {}),
        ...(open.url !== undefined ? { url: open.url } : {}),
        members: version.members.map((member) => memberAt(record, open, version, member)),
        since: open.since,
        ...(open.pushed !== undefined ? { pushed: open.pushed } : {}),
        ...(open.holds !== undefined ? { holds: open.holds } : {}),
        ...(open.repair !== undefined ? { repair: open.repair } : {}),
        ...(generated !== undefined ? { generated } : {}),
        // A merge the app sent at this version keeps what the host answered for it.
        ...(open.head === merged && open.unconfirmed ? { unconfirmed: open.unconfirmed } : {}),
        ...(open.earlier ? { earlier: open.earlier } : {}),
        ...(open.earlierCommits ? { earlierCommits: open.earlierCommits } : {}),
      },
    },
    back: back.map((member) => member.taskId),
  };
}

/**
 * A change as `version` carried it. A batch saved before its versions' commits were kept names
 * them nowhere: its change then has no commit, and is read by its title as after a rebase merge
 * (`landedCommits`, `./combine`).
 */
function memberAt(
  record: BatchRecord,
  open: OpenBatch,
  version: BatchBranchVersion,
  carried: BatchBranchVersion["members"][number],
): BatchMember {
  const own = open.head === version.head ? open.members : [];
  const now = own.find((entry) => sameVersion(entry, carried));
  if (now) return now;
  const places: BatchChange[] = [
    ...open.members.map(asChange),
    ...record.line,
    ...record.leftOut.flatMap((entry) => (entry.candidate ? [entry.candidate] : [])),
  ];
  const change = places.find((entry) => sameVersion(entry, carried));
  const kept = versionCommits(record)
    .filter((entry) => entry.head === version.head)
    .flatMap((entry) => entry.members)
    .find((entry) => sameVersion(entry, carried));
  if (kept) return { ...kept, body: change?.body ?? "" };
  return {
    ...(change ?? { ...carried, branch: "", title: carried.taskId, body: "", at: open.since }),
    commit: "",
  };
}
