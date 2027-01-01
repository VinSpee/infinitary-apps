import type { BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import {
  type BatchBranchVersion,
  recordedVersions,
  tipVersion,
  withShownVersion,
} from "./branchVersions";
import { keptTip, membersOf, shownTip, tipHead, type WaitingTip } from "./tip";

/** `record` naming `tip`, with its changes, as the version the clone is about to show. */
export function namingTip(record: BatchRecord, tip: WaitingTip, now: number): BatchRecord {
  return withShownVersion(record, tip.members.length ? versionOf(record, tip) : undefined, now);
}

function versionOf(record: BatchRecord, tip: WaitingTip): BatchBranchVersion {
  return tipVersion(record, { onto: tip.onto, head: tipHead(tip), members: membersOf(tip) });
}

/**
 * Name in the record what the clone already shows as the tip when the app starts: a build before
 * `BatchRecord.shownVersions` named none, and moved the ref for a try alone, whose changes nobody
 * can say now. Once for each start (`state.named`), `take`n in a turn at the project's record.
 */
export async function nameShown(
  host: {
    options: { now: () => number };
    record(repoId: string): BatchRecord;
    save(repoId: string, record: BatchRecord): void;
    stillAt(repo: RepoView): boolean;
  },
  repo: RepoView,
  state: { named?: true },
  take: (work: () => void) => Promise<unknown>,
): Promise<void> {
  if (state.named) return;
  const tip = await keptTip(repo.path);
  const shown = await shownTip(repo.path);
  await take(() => {
    if (state.named || !host.stillAt(repo)) return;
    const record = host.record(repo.id);
    const known = recordedVersions(record);
    const kept = tip?.members.length ? versionOf(record, tip) : undefined;
    const membersAt = (at: string) => known.find(({ head }) => head === at)?.members ?? [];
    let showing: BatchBranchVersion | undefined;
    if (shown && shown === kept?.head) showing = kept;
    // A tip with no change on it shows the version beneath, which is none of the waiting batch's.
    else if (shown && !(tip && shown === tipHead(tip)))
      showing = { head: shown, members: membersAt(shown) };
    let next = record;
    if (kept && !known.some(({ head }) => head === kept.head))
      next = withShownVersion(next, kept, host.options.now());
    if (next.shownVersions?.find((version) => version.shown)?.head !== showing?.head)
      next = withShownVersion(next, showing, host.options.now());
    if (next !== record) host.save(repo.id, next);
    state.named = true;
  });
}
