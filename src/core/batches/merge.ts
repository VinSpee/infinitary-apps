import {
  type BatchMember,
  type BatchRecord,
  creditTrailer,
  type MergeWays,
  mergeWayFor,
  mergingAt,
  type OpenBatch,
  WORDS_WAIT_MS,
  withCredit,
} from "@shared/batches";
import type { Said } from "@shared/i18n/said";
import type { RepoView } from "@shared/repos";
import { resolvedWorkBranch } from "@shared/workingBranch";
import { type Forge, type ForgeChange, ForgeError, isTransientForgeFailure } from "../forge";
import { sendMerge } from "../forge/sendMerge";
import type { BatchesOptions } from "./batches";
import { landedCommits, missingCredit } from "./combine";
import { batchList } from "./description";
import { failedRead } from "./failedRead";
import {
  abandoned,
  declarationsOf,
  hold,
  merged,
  rebuildStands,
  release,
  reopened,
  unfixed,
  withdraw,
} from "./line";
import { atMergedVersion } from "./mergedVersion";
import { stackReady } from "./stackPractice";
import { BATCH_WORDS } from "./words";

/**
 * The end of a batch (docs/forge.md, "Batches of your own"): the merge sent at
 * its version, one whose outcome the host did not confirm, a merge still
 * running replaced on a new pull request, a pull request closed and read back
 * (Try again on that wait, and Stop), the receipts once it merged, and a batch
 * every member left. `Batches` owns the record and its passes; these are the
 * steps it hands over.
 */
export type MergeOwner = {
  options: BatchesOptions;
  record: (repoId: string) => BatchRecord;
  save: (repoId: string, record: BatchRecord) => BatchRecord;
  label: (repo: RepoView, open: OpenBatch) => string;
  atBatchAddress: (repo: RepoView, open: OpenBatch) => boolean;
  recombine: (repo: RepoView, record: BatchRecord, join: "none") => Promise<BatchRecord>;
  withCurrentApprovals: (repo: RepoView, record: BatchRecord) => BatchRecord;
  title: (members: readonly BatchMember[]) => string;
  settleTold: (record: BatchRecord, branch: string) => void;
  toldOn: (record: BatchRecord, branch: string) => string[];
};

export class BatchMerges {
  constructor(private readonly host: MergeOwner) {}

  /**
   * A merge sent at this version whose outcome the host did not confirm,
   * the pull request still open: never sent again. The host's merge queue
   * holding it reads as queued; the host's own word that the merge failed,
   * in its words where it gives them (`Forge.mergeTaskFailed`), or no word
   * at all, a result it no longer keeps included, holds the batch with
   * nothing sent until Try again;
   * a merge the host still reports as running waits, shown from the first
   * such reading with Try again (`mergeWait`). A batch whose changes left,
   * or whose words changed, while that merge runs moves to a new pull
   * request as Try again does, or keeps waiting where the host did not
   * close it, since its merge could take a new version whose checks never ran.
   */
  async settleUnconfirmed(
    repo: RepoView,
    record: BatchRecord,
    forge: Forge,
    open: OpenBatch,
  ): Promise<BatchRecord> {
    const { unconfirmed, ...rest } = open;
    const number = open.number as number;
    if (forge.inHostQueue && (await forge.inHostQueue(number))) {
      const next = this.host.save(repo.id, { ...record, open: { ...rest, queued: open.head } });
      this.host.options.note(
        BATCH_WORDS.queued(repo.name, this.host.label(repo, open), forge.place),
      );
      return next;
    }
    const failed = unconfirmed?.mergeTask
      ? await forge.mergeTaskFailed?.(number, unconfirmed.mergeTask)
      : undefined;
    // A result the host no longer keeps says nothing at all, as if it had given no reference.
    const task = failed === null ? undefined : unconfirmed?.mergeTask;
    const refused =
      typeof failed === "string" ||
      (task && forge.mergeTaskRefused ? await forge.mergeTaskRefused(number, task) : !task);
    // The host's own merge is still running: the next pass reads it again. From the first
    // such reading Settings shows the wait with Try again, and the feed says it once, since a
    // host can read a merge that never ends as running too.
    if (!refused) {
      if (open.stale || open.members.length === 0) {
        await this.replaceWaited(repo, record);
        const now = this.host.record(repo.id);
        if (now.open?.branch !== open.branch) return now;
      }
      if (unconfirmed?.pending !== undefined) return record;
      const waiting = this.host.save(repo.id, {
        ...record,
        open: {
          ...open,
          unconfirmed: { head: open.head, ...unconfirmed, pending: this.host.options.now() },
        },
      });
      this.host.options.note(
        BATCH_WORDS.mergeRunning(repo.name, this.host.label(repo, open), forge.place),
      );
      return waiting;
    }
    const place = forge.place ?? BATCH_WORDS.host;
    const detail = failed ?? (task ? BATCH_WORDS.notMerged(place) : BATCH_WORDS.unconfirmed(place));
    const held = hold(
      { ...record, open: rest },
      {
        at: this.host.options.now(),
        head: open.head,
        reason: "merge-way",
        checks: [],
        detail,
        ...(task ? {} : { unconfirmed: true as const }),
      },
    );
    this.host.save(repo.id, held.record);
    if (held.fresh)
      this.host.options.note(
        task
          ? BATCH_WORDS.refused(repo.name, this.host.label(repo, open), detail)
          : BATCH_WORDS.unanswered(repo.name, this.host.label(repo, open), forge.place),
      );
    return held.record;
  }

  /**
   * Try again, or a pass whose batch's changes left or changed, on a merge
   * the host still reads as running (`mergeWait`): that merge may still
   * finish, and a host whose merge names no version would merge whatever its
   * branch holds then, so no new version goes on its pull request. The pull
   * request is closed first and read again; once it reads closed, it is kept
   * as closed, its branch goes, and the same save marks its changes as going up
   * again (`BatchRecord.goesUp`): a turn that can start over combines them with
   * the line on a new branch and pull request, or alone while new batches are
   * paused (`Batches.goUp`). A close the host refused or did not take keeps
   * the wait and answers so; a merge that finished meanwhile is recorded as
   * merged. Answers the refusal, or nothing once the batch is closed.
   */
  async replaceWaited(repo: RepoView, record: BatchRecord): Promise<string | Said | undefined> {
    const open = record.open as OpenBatch;
    const closed = await this.closeAndReadBack(repo, record, (at) => ({
      ...reopened(record, at),
      goesUp: {
        join: "line",
        branch: open.branch,
        members: open.members.map((member) => member.taskId),
      },
    }));
    if (closed === "ended") return BATCH_WORDS.ended;
    if (closed === "still-open")
      return BATCH_WORDS.stillOpen(
        this.host.label(repo, open),
        this.host.options.forgeFor(repo).place,
      );
    return undefined;
  }

  /**
   * Close the open batch's pull request where the project lives and read it back, for Try
   * again on a merge still running (`replaceWaited`) and the captain's Stop (`control`).
   * Once it reads closed, its branch goes and `after` saves the record without it, which is
   * answered. A pull request that merged meanwhile is followed as merged (`finish`), and that and
   * one gone from this batch's address answer `ended`; a close the host refused or did not take keeps the
   * batch and answers `still-open`.
   */
  async closeAndReadBack(
    repo: RepoView,
    record: BatchRecord,
    after: (at: number) => BatchRecord,
  ): Promise<BatchRecord | "ended" | "still-open"> {
    const forge = this.host.options.forgeFor(repo);
    const open = record.open as OpenBatch;
    const number = open.number as number;
    if (!forge.pull) return "ended";
    // A refused or failed close is answered by the reading below: the pull request
    // says what became of it and of its merge.
    await forge
      .close({ number, branch: open.branch, headSha: open.head, url: open.url ?? null })
      .catch(() => {});
    const pull = await forge.pull(number);
    if (
      !this.host.atBatchAddress(repo, open) ||
      pull.number !== number ||
      (pull.branch && pull.branch !== open.branch)
    )
      return "ended";
    if (pull.merged) {
      await this.finish(repo, record, forge, pull.mergedSha, pull.headSha);
      return "ended";
    }
    if (pull.state !== "closed") return "still-open";
    await forge.deleteBranch?.(open.branch).catch(() => {});
    const saved = this.host.save(repo.id, after(this.host.options.now()));
    this.host.settleTold(saved, open.branch);
    return saved;
  }

  /**
   * A merge the host failed with a passing error, such as its server error or a busy reply,
   * which sent nothing that could still land: the next pass sends it again. Each try is counted
   * on the batch with the host's words and logged once (#1941), so a batch whose checks passed
   * and that keeps failing to merge is seen, and its owner hears of it after a while
   * (`BatchesOptions.unmerged`).
   */
  private failedTry(
    repo: RepoView,
    record: BatchRecord,
    open: OpenBatch,
    caught: ForgeError,
  ): BatchRecord {
    const merging = mergingAt(open) ?? { head: open.head, since: this.host.options.now() };
    const tries = (merging.tries ?? 0) + 1;
    console.warn(
      `[batches] ${repo.name}: the merge of ${this.host.label(repo, open)} failed (try ${tries}); the next pass tries again: ${caught.message}`,
    );
    return this.host.save(repo.id, {
      ...record,
      open: { ...open, merging: { ...merging, tries, said: caught.message } },
    });
  }

  /** Merge at the batch's version, keeping one commit per change. */
  async merge(
    repo: RepoView,
    followed: BatchRecord,
    forge: Forge,
    change: ForgeChange,
  ): Promise<BatchRecord> {
    // Every save below spreads `open`, so the waits for words stay off it once no member is
    // held; only waitForWords, which reads them from `record`, writes them back.
    const { waits, ...open } = followed.open as OpenBatch;
    const ways = await this.ways(repo, forge);
    // The read keeps the allowed merges on the saved record; this pass's copy carries them too.
    let record = ways ? { ...followed, ways } : followed;
    const way = ways
      ? mergeWayFor(
          ways,
          open.members.length,
          open.members.some((member) => member.fork !== undefined),
        )
      : undefined;
    // A reviewed pull request goes in only as a merge commit: once the project stops allowing
    // one, the combine leaves it out and its kept approval merges it alone, while the rest go on.
    if (!way && ways && !ways.merge && open.members.some((member) => member.fork !== undefined))
      return this.host.recombine(repo, this.host.save(repo.id, record), "none");
    if (!way) {
      const held = hold(record, {
        at: this.host.options.now(),
        head: open.head,
        reason: "merge-way",
        checks: [],
      });
      if (held.fresh) {
        this.host.save(repo.id, held.record);
        this.host.options.note(BATCH_WORDS.noWay(repo.name, this.host.label(repo, open)));
      }
      return held.record;
    }
    // The last look: every member is still approved at the version the batch carries.
    const stack = await stackReady(this.host.options, repo, open.members);
    const approvals = open.members.map((m) => this.host.options.approved(m.taskId, m.head, repo));
    if (approvals.includes("checking")) return record;
    if (!stack || approvals.some((approved) => approved !== true))
      return this.host.recombine(
        repo,
        this.host.save(repo.id, this.host.withCurrentApprovals(repo, record)),
        "none",
      );
    // ...and no member's crewmate still owes an answer to the captain's newer words.
    const held = open.members.filter(
      (member) => this.host.options.guidanceHolds?.(member.taskId, member.head, repo) === true,
    );
    if (held.length) return this.waitForWords(repo, record, held);
    if (waits) record = this.host.save(repo.id, { ...record, open });
    const only = open.members.length === 1 ? (open.members[0] as BatchMember) : undefined;
    if (!this.host.atBatchAddress(repo, open)) return record;
    const result = await sendMerge(
      forge,
      {
        ...change,
        title: only ? only.title : this.host.title(open.members),
        ...(only?.squashSubject ? { squashSubject: only.squashSubject } : {}),
        // A squash lets the host pick the author, so its words credit every person.
        squashMessage: only
          ? withCredit(only.body, creditTrailer(only.credit, true))
          : batchList(open.members),
      },
      open.head,
      way,
    );
    if (result.kind === "queued") {
      // The branch's own merge queue took it: the host merges or removes it, and the passes read which.
      const { hold: _hold, ...waiting } = open;
      const next = this.host.save(repo.id, {
        ...record,
        open: { ...waiting, queued: open.head },
      });
      this.host.options.note(
        BATCH_WORDS.queued(repo.name, this.host.label(repo, open), forge.place),
      );
      return next;
    }
    if (result.kind === "unconfirmed") {
      const { message, unbound, mergeTask } = result;
      console.warn(
        `[batches] ${repo.name}: the merge of ${this.host.label(repo, open)} was sent and not confirmed, so it is not sent again at this version: ${message}`,
      );
      const { hold: _hold, ...waiting } = open;
      return this.host.save(repo.id, {
        ...record,
        open: {
          ...waiting,
          unconfirmed: {
            head: open.head,
            ...(unbound
              ? {
                  result: {
                    members: open.members,
                    ...(way === "squash" ? { squash: true as const } : {}),
                  },
                }
              : {}),
            ...(mergeTask ? { mergeTask } : {}),
          },
        },
      });
    }
    if (result.kind === "refused") {
      const caught = result.cause;
      if (caught instanceof ForgeError && isTransientForgeFailure(caught))
        return this.failedTry(repo, record, open, caught);
      if (!(caught instanceof ForgeError) || caught.failure !== "refused") throw caught;
      // The host's verdict on the merge itself: held with its own words, never sent again.
      const held = hold(record, {
        at: this.host.options.now(),
        head: open.head,
        reason: "merge-way",
        checks: [],
        detail: caught.message,
      });
      if (held.fresh) {
        this.host.save(repo.id, held.record);
        this.host.options.note(
          BATCH_WORDS.refused(repo.name, this.host.label(repo, open), caught.message),
        );
      }
      return held.record;
    }
    const { sha, mergedHead } = result.answer;
    // Persist the successful answer before either confirmation or receipt preparation can fail.
    const waiting = this.host.save(repo.id, {
      ...record,
      open: {
        ...open,
        unconfirmed: {
          head: open.head,
          result: {
            members: open.members,
            ...(sha ? { sha } : {}),
            ...(mergedHead !== undefined ? { head: mergedHead } : {}),
            ...(way === "squash" ? { squash: true } : {}),
          },
        },
      },
    });
    if (mergedHead === open.head)
      return this.finish(repo, waiting, forge, sha, mergedHead, way === "squash" ? sha : undefined);
    if (mergedHead !== undefined || !forge.pull || open.number === undefined) return waiting;
    const delivered = await forge.pull(open.number);
    if (
      !this.host.atBatchAddress(repo, open) ||
      delivered.number !== open.number ||
      (delivered.branch && delivered.branch !== open.branch) ||
      !delivered.merged
    )
      return waiting;
    return this.finish(
      repo,
      waiting,
      forge,
      delivered.mergedSha,
      delivered.headSha,
      way === "squash" ? delivered.mergedSha : undefined,
    );
  }

  /**
   * The batch is ready to merge, and `held` are its members whose crewmates have not yet
   * answered the captain's newer words (docs/forge.md, "Words to a change's crewmate"): nothing
   * is sent, the batch keeps its version and records since when each waits, and the feed says
   * so once. A member still waiting `WORDS_WAIT_MS` after that leaves the batch, the captain's
   * answer on the plan (wait up to 30 minutes, then leave that change out), and the rest combine
   * again without it; its kept merge puts it back in line once its crewmate answers.
   */
  private async waitForWords(
    repo: RepoView,
    record: BatchRecord,
    held: readonly BatchMember[],
  ): Promise<BatchRecord> {
    const open = record.open as OpenBatch;
    const now = this.host.options.now();
    const waits = held.map((member) => ({
      taskId: member.taskId,
      since: open.waits?.find((wait) => wait.taskId === member.taskId)?.since ?? now,
    }));
    const overdue = waits.filter((wait) => now - wait.since >= WORDS_WAIT_MS);
    if (overdue.length) {
      let left: BatchRecord = { ...record, open: { ...open, waits: undefined } };
      for (const wait of overdue) left = withdraw(left, wait.taskId);
      const label = this.host.label(repo, open);
      for (const wait of overdue)
        this.host.options.note(
          BATCH_WORDS.leftForWords(
            repo.name,
            label,
            memberName(this.host.options, record, wait.taskId),
          ),
        );
      return this.host.recombine(repo, this.host.save(repo.id, left), "none");
    }
    if (JSON.stringify(waits) === JSON.stringify(open.waits)) return record;
    const saved = this.host.save(repo.id, { ...record, open: { ...open, waits } });
    const label = this.host.label(repo, open);
    for (const wait of waits)
      if (!open.waits?.some((before) => before.taskId === wait.taskId))
        this.host.options.note(
          BATCH_WORDS.waitsForWords(
            repo.name,
            label,
            memberName(this.host.options, record, wait.taskId),
          ),
        );
    return saved;
  }

  /**
   * The open batch's record once its pull request reads merged where the project lives, at a
   * version other than `coming`, one the caller is about to record itself; undefined while it
   * has not merged. Read before the app pushes to that pull request, closes it, or tells a
   * crewmate to build on a version it just pushed: the host can merge it at any moment of a
   * combine, and what goes on its branch after that never lands.
   */
  async mergedMeanwhile(
    repo: RepoView,
    record: BatchRecord,
    forge: Forge,
    coming?: string,
  ): Promise<BatchRecord | undefined> {
    const open = record.open;
    if (open?.number === undefined || !forge.pull) return undefined;
    const pull = await forge.pull(open.number);
    if (
      !pull.merged ||
      pull.number !== open.number ||
      (pull.branch && pull.branch !== open.branch) ||
      pull.headSha === coming
    )
      return undefined;
    return this.finish(repo, record, forge, pull.mergedSha, pull.headSha);
  }

  /**
   * The batch's pull request merged at a version the record cannot name, so nothing says which
   * changes went in: none is recorded merged, and the batch holds with nothing more sent to that
   * pull request. A later reading that names a version it knows still finishes it. The feed says
   * so once; its owner hears it on each such pass and tells it once (`BatchesOptions.mergedUnknown`).
   */
  private holdMergedUnknown(repo: RepoView, record: BatchRecord, merged?: string): BatchRecord {
    const open = record.open as OpenBatch;
    let next = record;
    if (!open.hold?.mergedUnknown) {
      next = this.host.save(
        repo.id,
        hold(release(record), {
          at: this.host.options.now(),
          head: open.head,
          reason: "merge-way",
          checks: [],
          detail: BATCH_WORDS.mergedUnknown,
          mergedUnknown: true,
        }).record,
      );
      this.host.options.note(BATCH_WORDS.mergedUnknownHeld(repo.name, this.host.label(repo, open)));
    }
    this.host.options.mergedUnknown?.({
      repo,
      open: next.open as OpenBatch,
      ...(merged ? { merged } : {}),
    });
    return next;
  }

  /**
   * The person's Try again on a batch whose pull request merged at a version nobody can name
   * (`holdMergedUnknown`): its changes go back to the front of the line with their approvals and
   * go up on a new branch and pull request, and the merged one is left as it is. A change whose
   * work that merge already brought in is left out by the combine as changing nothing. The batch
   * is not kept among the finished ones, since neither merged nor closed says what became of it.
   */
  leaveMerged(repo: RepoView, record: BatchRecord): void {
    const open = record.open as OpenBatch;
    const members = open.members.map((member) => member.taskId);
    const { pushing: _pushing, ...back } = reopened(record);
    const saved = this.host.save(repo.id, {
      ...unfixed(back, []),
      goesUp: { join: "line", branch: open.branch, members },
    });
    this.host.options.note(BATCH_WORDS.mergedUnknownBack(repo.name, this.host.label(repo, open)));
    this.host.settleTold(saved, open.branch);
    this.host.options.settle(members);
  }

  /**
   * Resolve receipts and credit before saving completion or removing delivery evidence. The host
   * may have merged a version the app has combined over since: the batch then ends at that version,
   * and its other changes go back in line (`atMergedVersion`).
   */
  async finish(
    repo: RepoView,
    record: BatchRecord,
    forge: Forge,
    mergedSha: string | undefined,
    deliveredHead: string | undefined,
    squashed?: string,
  ): Promise<BatchRecord> {
    let open = record.open as OpenBatch;
    if (!this.host.atBatchAddress(repo, open)) return record;
    const sent = open.unconfirmed?.head === open.head ? open.unconfirmed.result : undefined;
    // The host took the app's merge at the batch's version, so a reading that names another may
    // trail it: kept first, and believed once a later pass reads the same again. One that names no
    // version or no merge commit cannot be told from the next, so it waits for one that does.
    if (sent && deliveredHead !== open.head) {
      if (!deliveredHead || !mergedSha) return record;
      const report = { head: deliveredHead, sha: mergedSha };
      if (!reportsOf(sent).some((said) => said.head === report.head && said.sha === report.sha))
        return this.host.save(repo.id, {
          ...record,
          open: {
            ...open,
            unconfirmed: {
              ...open.unconfirmed,
              head: open.head,
              result: { ...sent, reports: [...(sent.reports ?? []), report] },
            },
          },
        });
    }
    const version = deliveredHead ? atMergedVersion(record, deliveredHead) : undefined;
    if (!version) return this.holdMergedUnknown(repo, record, deliveredHead);
    if (version.record !== record) {
      record = this.host.save(repo.id, version.record);
      open = record.open as OpenBatch;
      if (version.back.length) this.host.options.settle(version.back);
    }
    const result = open.unconfirmed?.head === open.head ? open.unconfirmed.result : undefined;
    const reports = reportsOf(result);
    // A source-only reading can reuse an unknown-source endpoint, not relabel its raw report.
    const acceptedHead = mergedSha || !result?.sha ? deliveredHead : result?.head;
    // Replacing a report cannot make an earlier foreign endpoint eligible again.
    mergedSha ??= result?.sha;
    const foreign = reports.filter((report) => report.head !== open.head);
    // The batch's own version without a merge commit of its own: a later reading names it.
    if (foreign.length && (!mergedSha || foreign.some((report) => report.sha === mergedSha)))
      return record;
    // What the sent merge carried, in its order and words, whatever changed on the record since.
    const members = result?.members ?? open.members;
    squashed ??= result?.squash ? mergedSha : undefined;
    if (
      result?.head !== acceptedHead ||
      result?.sha !== mergedSha ||
      !result?.members ||
      open.hold ||
      open.passed ||
      open.unconfirmed?.pending !== undefined
    ) {
      record = this.host.save(repo.id, {
        ...record,
        open: {
          ...open,
          hold: undefined,
          passed: undefined,
          unconfirmed: {
            ...open.unconfirmed,
            head: open.head,
            pending: undefined,
            result: {
              ...result,
              head: acceptedHead,
              ...(mergedSha ? { sha: mergedSha } : {}),
              members,
              ...(squashed ? { squash: true as const } : {}),
              ...(reports.length ? { reports } : {}),
            },
          },
        },
      });
    }
    // Keep accepted delivery durable before a target-branch read can fail.
    const into = await resolvedWorkBranch(repo.workingBranch, () => forge.defaultBranch());
    let landed: Map<string, string | undefined>;
    try {
      landed =
        squashed && members.length === 1
          ? new Map([[(members[0] as BatchMember).taskId, squashed]])
          : await (this.host.options.landed ?? landedCommits)({
              repoDir: repo.path,
              ...(repo.origin ? { remote: repo.origin } : {}),
              defaultBranch: into,
              members,
              ...(mergedSha ? { merged: mergedSha } : {}),
              ...(open.generated ? { generated: open.generated } : {}),
            });
    } catch (caught) {
      // Nothing reads a landed commit again once the receipts are saved and the batch is gone,
      // so the batch stays until its changes' commits can be read: the next pass finishes it.
      console.warn(
        `[batches] ${repo.name}: ${this.host.label(repo, open)} merged and its commits could not be read; the next pass reads them again: ${failedRead(caught)}`,
      );
      return record;
    }
    if (!this.host.atBatchAddress(repo, open)) return record;
    const lost = await (this.host.options.creditLost ?? missingCredit)({
      repoDir: repo.path,
      ...(repo.origin ? { remote: repo.origin } : {}),
      defaultBranch: into,
      members,
      landed,
      ...(mergedSha ? { merged: mergedSha } : {}),
    });
    if (!this.host.atBatchAddress(repo, open)) return record;
    const label = this.host.label(repo, open);
    const saved = this.host.save(
      repo.id,
      unfixed(
        merged({ ...record, open: { ...open, members } }, landed, this.host.options.now(), lost),
        open.members.flatMap((member) => declarationsOf(record, member)),
      ),
    );
    this.host.options.batchMerged?.(repo.id, open, record.repairSet?.passed?.head === open.head);
    this.host.options.note(BATCH_WORDS.merged(repo.name, label, members.length));
    for (const member of members) {
      const people = lost.get(member.taskId);
      if (people?.length)
        this.host.options.note(
          BATCH_WORDS.creditMissing(
            repo.name,
            member.title,
            people.map((person) => person.name),
          ),
        );
    }
    for (const member of open.members) {
      // A reviewed pull request's commits went in as they were, so the host reads it merged.
      if (member.fork !== undefined) continue;
      if (member.number === undefined || !forge.closeWithNote) continue;
      // The change's own pull request carries commits the batch rewrote, so the host leaves it open.
      await forge
        .closeWithNote(
          { number: member.number, branch: member.branch, headSha: member.head, url: null },
          BATCH_WORDS.superseded(label, open.url ?? null),
        )
        .catch((caught: unknown) =>
          console.warn(`[batches] closing ${member.branch}'s pull request: ${String(caught)}`),
        );
    }
    await forge.deleteBranch?.(open.branch).catch(() => {});
    // A change left out of this batch whose crewmate was told to rebuild on it, and whose
    // rebuild does not stand since the batch merged without a change it was told about, reads
    // its place again: its left-out reason stands alone.
    this.host.options.settle([
      ...open.members.map((member) => member.taskId),
      ...this.host
        .toldOn(saved, open.branch)
        .filter(
          (taskId) =>
            !saved.leftOut.some((left) => left.taskId === taskId && rebuildStands(saved, left)),
        ),
    ]);
    return saved;
  }

  /**
   * Every member was withdrawn: close the pull request and drop the branch, unless it merged
   * meanwhile, with what it carried then.
   */
  async abandon(repo: RepoView, record: BatchRecord, forge: Forge): Promise<BatchRecord> {
    const open = record.open as OpenBatch;
    if (!this.host.atBatchAddress(repo, open)) return record;
    const merged = await this.mergedMeanwhile(repo, record, forge);
    if (merged) return merged;
    if (open.number !== undefined)
      await forge.close({
        number: open.number,
        branch: open.branch,
        headSha: open.head,
        url: open.url ?? null,
      });
    await forge.deleteBranch?.(open.branch).catch(() => {});
    const saved = this.host.save(repo.id, abandoned(record, this.host.options.now()));
    this.host.settleTold(saved, open.branch);
    return saved;
  }

  /** The merges the project allows, read now within a pass and kept for Settings. */
  private async ways(repo: RepoView, forge: Forge): Promise<MergeWays | undefined> {
    if (!forge.mergeWays) return undefined;
    const ways = await forge.mergeWays();
    const record = this.host.record(repo.id);
    if (JSON.stringify(record.ways) !== JSON.stringify(ways))
      this.host.save(repo.id, { ...record, ways });
    return ways;
  }
}

type SentResult = NonNullable<NonNullable<OpenBatch["unconfirmed"]>["result"]>;

/** Every version the host named for the app's merge with the commit it wrote, its own answer among them. */
function reportsOf(result: SentResult | undefined): NonNullable<SentResult["reports"]> {
  const reports = [...(result?.reports ?? [])];
  const { head, sha } = result ?? {};
  if (head && sha && !reports.some((report) => report.head === head && report.sha === sha))
    reports.push({ head, sha });
  return reports;
}

/** A member of the open batch as the batch's words name it: its task's key, else its title. */
export function memberName(
  options: Pick<BatchesOptions, "name">,
  record: BatchRecord,
  taskId: string,
): string {
  return (
    options.name?.(taskId) ??
    record.open?.members.find((member) => member.taskId === taskId)?.title ??
    taskId
  );
}
