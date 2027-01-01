import type { ChangeHandle, ChangeRecord } from "@shared/change";
import type { OverridableHold } from "@shared/holds";
import type { KeptKeyOf, KeptNoteKey } from "../storage/keptLines";
import { withPresentationReads } from "../storage/presentationReads";
import type { HeldRecords } from "../storage/projectedRecords";
import { writeStamp } from "../storage/statements";
import type {
  ConcernedTaskEvent,
  StartMove,
  TaskConcern,
  TaskEvent,
  TranscriptMarks,
} from "../storage/taskEventStore";
import type {
  PartCounts,
  TaskKind,
  TaskRecord,
  TaskRetentionFields,
  TaskStatus,
  TreeCounts,
} from "../storage/taskRecords";
import type { Parts } from "../turnParts";
import { isLean, wholeRows } from "./boardRecords";
import { readAheadLive } from "./liveReadAhead";
import { latestResultOf, type ReportEntry, reportEntryOf, type TaskResult } from "./reportEntry";
import { type TaskCardClick, taskCardClicksSince } from "./taskCardClicks";
import { isCloseLine } from "./taskCloses";
import type { TaskServiceOptions } from "./taskService";
import { TaskWriter } from "./taskWriter";

/**
 * The task record's reads: rows, counts, a task's changes, its timeline and
 * its reports, each answered from the writer's stores and, inside one
 * synchronous projection, shared. Nothing here writes the record.
 * `TaskService` (taskService.ts) extends this, so its callers read and write
 * through the one service. That file alone imports this one, so a change here
 * selects the service's own tests (docs/testing.md, "The read ledger").
 */
export class TaskRecordReads {
  protected readonly writer: TaskWriter;

  constructor(protected readonly options: TaskServiceOptions) {
    this.writer = new TaskWriter(options);
  }

  /** The board sequence of the last committed mutation (0 on a fresh database). */
  boardSeq(): number {
    return this.writer.store.boardSeq();
  }

  /** Moves with every write to the saved record, whatever wrote it (`writeStamp`). */
  writeStamp(): string {
    return writeStamp(this.options.db);
  }

  /** Reads ahead, into the current projection, what a pass reads of each of these tasks (`readAheadLive`). */
  readAhead(ids: readonly string[]): void {
    readAheadLive(this.writer, ids);
  }

  presentationReads<T>(run: () => T): T {
    return withPresentationReads(this.options.db, run);
  }

  /** One synchronous projection shares task reads, never a conversation or turn's writes. */
  readProjection<T>(read: () => T, known: readonly TaskRecord[] | HeldRecords = []): T {
    // A lean board row reads its left-out words through `get`, so serving it
    // as the record would read it back from itself (`boardRecords.ts`).
    const whole = "get" in known ? wholeRows(known) : known.filter((record) => !isLean(record));
    const project = () => this.writer.store.readProjection(read, whole);
    const run = () => (this.options.readFacts ? this.options.readFacts(project) : project());
    if (this.writer.projection) return run();
    this.writer.projection = {
      workAfter: new Map(),
      linksTo: new Map(),
      linksFrom: new Map(),
      blockers: new Map(),
      blocksIn: new Map(),
      activeWaiters: new Map(),
      facts: new Map(),
      attributions: new Map(),
      originEvents: new Map(),
      stopLines: new Map(),
      startGoes: new Map(),
      raisedOn: new Map(),
      lastReports: new Map(),
      restarts: new Map(),
      escalatedTo: new Map(),
      escalatedFrom: new Map(),
    };
    try {
      return run();
    } finally {
      this.writer.projection = undefined;
    }
  }

  /** A reader's pure derived fact, shared only inside the current synchronous projection. */
  projectedFact<T>(subject: object, owner: symbol, read: () => T): T {
    const facts = this.writer.projection?.facts;
    if (!facts) return read();
    let readings = facts.get(subject);
    if (!readings) {
      readings = new Map();
      facts.set(subject, readings);
    }
    if (readings.has(owner)) return readings.get(owner) as T;
    const value = read();
    // A write during the read clears the projection; never repopulate its old facts.
    if (facts.get(subject) === readings) readings.set(owner, value);
    return value;
  }

  get(id: string): TaskRecord | undefined {
    return this.writer.store.get(id);
  }

  /** The change a task carries on its own branch, as its record keeps it (INF-1868 piece 1), or undefined. */
  changeFor(taskId: string): ChangeRecord | undefined {
    return this.writer.store.changes.forTask(taskId);
  }

  /** `changeFor`'s handle alone, read without the change's versions (`ChangeStore.handleForTask`). */
  changeHandleFor(taskId: string): ChangeHandle | null | undefined {
    return this.writer.store.changes.handleForTask(taskId);
  }

  /** Every change a task names, its own first, then each other pull request (INF-2490). */
  changesFor(taskId: string): ChangeRecord[] {
    return this.writer.store.changes.allForTask(taskId);
  }

  /** The tasks whose change in a project recorded any of these commits as a version (`ChangeStore.recordedAt`). */
  changesAt(repoId: string, commits: readonly string[]): { taskId: string; head: string }[] {
    return this.writer.store.changes.recordedAt(repoId, commits);
  }

  byKey(key: string): TaskRecord | undefined {
    return this.writer.store.byKey(key);
  }

  /** The rows with these keys, in one read of the key index. */
  getManyByKey(keys: readonly string[]): TaskRecord[] {
    return this.writer.store.getManyByKey(keys);
  }

  list(): TaskRecord[] {
    return this.writer.store.list();
  }

  /** Every row's id and status, without composing a record. */
  statuses(): Map<string, TaskStatus> {
    return this.writer.store.statuses();
  }

  /** A row's priority and parent, without composing a record. */
  rankRow(id: string): { priority: number; parentId: string | null } | undefined {
    return this.writer.store.rankRow(id);
  }

  /** Every row whose working copy the record still counts as present, live or closed, oldest first. */
  withPresentWorkspace(): TaskRecord[] {
    return this.writer.store.withPresentWorkspace();
  }

  /** Rows waiting to start (the old queued set, every kind). */
  listOpen(): TaskRecord[] {
    return this.writer.store.listByStatus("open");
  }

  /** Rows a crewmate holds or held and left resumable. */
  listActive(): TaskRecord[] {
    return this.writer.store.listByStatus("active");
  }

  liveIdsOn(deviceId: string): string[] {
    return this.writer.store.liveIdsOn(deviceId);
  }

  listLive(): TaskRecord[] {
    return this.writer.store.listByStatus("open", "active");
  }

  /** The tasks, closed ones included, that ever kept a share for the captain's click. */
  withShareAsks(): TaskRecord[] {
    const { store } = this.writer;
    return store.delivery.shareAskTaskIds().flatMap((id) => store.get(id) ?? []);
  }

  /** Unacknowledged external eligibility removals, including tasks that already closed. */
  pendingQueueRemovals(): TaskRecord[] {
    return this.writer.store.pendingQueueRemovals();
  }

  /** Approval records holding a merge whose outcome was never read back, including tasks that already closed. */
  unresolvedMergeSends(): TaskRecord[] {
    return this.writer.store.unresolvedMergeSends();
  }

  /** How many active rows each computer that runs work holds, by its id, counted without composing task records. */
  activeCountsByDevice(): Map<string, number> {
    return this.writer.store.countActiveByDevice();
  }

  /** Where each running crewmate turn runs: a device id, or null on this computer (`TaskRecords.workingDevices`). */
  workingDevices(): (string | null)[] {
    return this.writer.store.workingDevices();
  }

  /** How many active independent reviews each computer holds, counted without composing task records. */
  activeReviewCountsByDevice(): Map<string, number> {
    return this.writer.store.countActiveReviewsByDevice();
  }

  /** Recorded overrides standing on this computer, read without composing task records. */
  passingOverridesForComputer(computerId: string, kind: OverridableHold): string[] {
    return this.writer.store.passingOverridesForComputer(computerId, kind);
  }

  /** Every row holding a computer move, open or closed, oldest first, read without the rest. */
  listWithComputerMove(): TaskRecord[] {
    return this.writer.store.listWithComputerMove();
  }

  /** Active rows holding places a move left in a heavy-run line, oldest first, read without the rest. */
  listActiveWithLinePlaces(): TaskRecord[] {
    return this.writer.store.listActiveWithLinePlaces();
  }

  /** What `read` answers from task records and stays, kept until a write (`TaskStore.keptUntilWrite`). */
  keptUntilWrite<T>(key: string, read: () => T): T {
    return this.writer.store.keptUntilWrite(key, read);
  }

  movingOffComputer(computerId: string): string[] {
    return this.writer.store.shapes.movingOffComputer(computerId);
  }

  /** Closed plans whose declared chain was never filed nor reminded of. */
  listUnfiledPlans(): TaskRecord[] {
    return this.writer.store.listUnfiledPlans();
  }

  /** The rows holding a requirement from this source task or for one of these shared actions. */
  listWithRequirementFrom(source: string, sharedIds: readonly string[]): TaskRecord[] {
    return this.writer.store.listWithRequirementFrom(source, sharedIds);
  }

  /** Every pinned row, whatever its state or age, oldest first (INF-3127). */
  listPinned(): TaskRecord[] {
    return this.writer.store.listPinned();
  }

  /** Each closed row's retention fields with its close in `[from, upTo]`, without composing it. */
  listClosedRetentionFields(from: number | null, upTo: number | null): TaskRetentionFields[] {
    return this.writer.store.listClosedRetentionFields(from, upTo);
  }

  /** These tasks' retention fields, those that still exist, without composing them. */
  retentionFields(ids: readonly string[]): TaskRetentionFields[] {
    return this.writer.store.retentionFields(ids);
  }

  /** The ids of every task live work builds on, the live set included, read in one statement (INF-3641). */
  heldByLiveWork(): Set<string> {
    return this.writer.store.heldByLiveWork();
  }

  retentionHolds(candidates: readonly string[]) {
    return this.writer.store.retentionHolds(candidates);
  }

  /** The closed tasks on this computer whose working copy the record still counts as present. */
  closedPresentOn(deviceId: string): string[] {
    return this.writer.store.closedPresentOn(deviceId);
  }

  /** Whether any row holds this status, answered without reading or composing one. */
  hasStatus(status: TaskStatus): boolean {
    return this.writer.store.hasStatus(status);
  }

  /** How many rows of this kind hold this status, counted without reading them. */
  count(status: TaskStatus, kind: TaskKind): number {
    return this.writer.store.count(status, kind);
  }

  /** Whether any row is of this kind, answered without reading or composing one. */
  hasKind(kind: TaskKind): boolean {
    return this.writer.store.hasKind(kind);
  }

  /**
   * Whether a task of the captain's has closed done, answered without
   * reading or composing one: work, a decision, or a question that answered
   * one of the captain's messages. A host note - the welcome, a release's
   * note - answers no message, and an `operation` row is the trail of an
   * app change, so neither is a task the captain finished.
   */
  hasFinishedTask(): boolean {
    return this.writer.store.hasFinishedTask();
  }

  /**
   * How many of the captain's crewmates have finished their tasks, counted
   * up to `upTo` without reading them (docs/first-launch.md, "The
   * create-your-own-panel slot"): work a crewmate started that closed done.
   * A question or decision the Firstmate answered itself had no crewmate,
   * work closed done before one started was nobody's, and dropped work did
   * not finish, so none of them counts.
   */
  finishedCrewmates(upTo: number): number {
    return this.writer.store.countFinishedCrewmates(upTo);
  }

  /** `TaskEventStore.startMoves`: the task's typed backlog and start-policy moves after `after`. */
  startMoves(id: string, after: number): StartMove[] {
    return this.writer.events.startMoves(id, after);
  }

  /** These rows, oldest first; an unknown id reads as nothing. */
  getMany(ids: readonly string[]): TaskRecord[] {
    return this.writer.store.getMany(ids);
  }

  /** How many children each of these parents has, and how many of them closed. */
  childCounts(parentIds: readonly string[]): Map<string, PartCounts> {
    return this.writer.store.childCounts(parentIds);
  }

  /** Every task under each of these parents at any depth, for a parent whose parts have parts. */
  treeCounts(parentIds: readonly string[]): Map<string, TreeCounts> {
    return this.writer.store.treeCounts(parentIds);
  }

  timeline(id: string): TaskEvent[] {
    return this.writer.events.listFor(id);
  }

  /** The task's events of these kinds in timeline order, decoding no other. */
  eventsOfKinds(id: string, kinds: readonly TaskEvent["kind"][]): TaskEvent[] {
    return this.writer.events.listOfKinds(id, kinds);
  }

  /** `TaskEventStore.transcriptMarks`: what the task's transcript revision reads of its record, its words left unread. */
  transcriptMarks(id: string): TranscriptMarks {
    return this.writer.events.transcriptMarks(id);
  }

  /** Whether the task closed at or after `since`, read from its history: opening it again clears `closedAt`. */
  closedSince(id: string, since: number): boolean {
    const lines = this.timeline(id);
    const closes = lines.filter(isCloseLine);
    if (closes.length > 0) return closes.some(({ at }) => at >= since);
    // An earlier version could fold a close away. The task's policy snapshot
    // still says it closed once, and the fold how late that can have been. A
    // close takes no snapshot of a required action, an answer, a review or
    // work in the personal workspace (`effectiveTaskPolicies`), so such a
    // task whose close folded reads as never closed.
    const lastFolded = lines.findLast(({ kind }) => kind === "compacted")?.data?.lastAt;
    return (
      typeof lastFolded === "number" &&
      lastFolded >= since &&
      this.get(id)?.delivery?.closedPolicies !== undefined
    );
  }

  /** The same events, read a page at a time with a rest between pages. */
  timelineParts(id: string): Parts<TaskEvent[]> {
    return this.writer.events.listForParts(id);
  }

  /** The task's events of `kind` dated inside [since, until], decoding no other. */
  eventsOfKindBetween(
    id: string,
    kind: TaskEvent["kind"],
    since: number,
    until: number,
  ): TaskEvent[] {
    return this.writer.events.listOfKindBetween(id, kind, since, until);
  }

  /** The task's oldest event of `kind` holding an object under `key` (and text under `textKey`), decoding no other. */
  firstWithObject<K extends TaskEvent["kind"]>(
    id: string,
    kind: K,
    key: KeptKeyOf<K>,
    textKey?: KeptKeyOf<K>,
  ): TaskEvent | undefined {
    return this.writer.events.firstWithObject(id, kind, key, textKey);
  }

  /** The task's newest event of `kind` holding an object under `key`, decoding no other. */
  latestWithObject<K extends TaskEvent["kind"]>(
    id: string,
    kind: K,
    key: KeptKeyOf<K>,
  ): TaskEvent | undefined {
    return this.writer.events.latestWithObject(id, kind, key);
  }

  /** Whether one of the task's notes holds `value` under `key` in its data, decoding none of its history. */
  hasNoteWith(id: string, key: KeptNoteKey, value: string | number): boolean {
    return this.writer.events.hasNoteWith(id, key, value);
  }

  /** Recorded unresolved leftovers, seeking only this computer's close reports. */
  leftoverNotes(computerId: string | null): TaskEvent[] {
    return this.writer.events.leftoverNotes(computerId);
  }

  /** Latest host-observed recovery fact; no session is opened by this read. */
  restartObservation(id: string): Pick<TaskEvent, "at" | "text"> | undefined {
    const known = this.writer.projection?.restarts;
    if (known?.has(id)) return known.get(id);
    const event = this.writer.events.latestRestartObservation(id);
    known?.set(id, event);
    return event;
  }

  /** `TaskWriter.readAheadTaskFacts`: the roster's per-task reads for these tasks, a statement per kind. */
  readAheadTaskFacts(ids: readonly string[]): void {
    this.writer.readAheadTaskFacts(ids);
  }

  /** One timeline event by its id, whatever its task; undefined once it is gone. */
  eventByIdentity(identity: string): TaskEvent | undefined {
    return this.writer.events.byIdentity(identity);
  }

  event(eventId: number): TaskEvent | undefined {
    return this.writer.events.get(eventId);
  }

  /** Every report on the task as its typed entry, oldest first (docs/task-record.md). */
  reportEntries(id: string, events: readonly TaskEvent[] = this.timeline(id)): ReportEntry[] {
    return events.filter((event) => event.kind === "report").map(reportEntryOf);
  }

  /** Current and previous reports, the two entries the report sorter compares. */
  lastReportEntries(id: string): ReportEntry[] {
    return this.writer.events.lastReports(id).map(reportEntryOf);
  }

  /**
   * The task's latest typed result (INF-799): the newest report entry that
   * carried one, or the copy an older release kept on its delivery facts
   * while no later report carried another (`latestResultOf`).
   */
  latestResult(id: string): TaskResult | undefined {
    const record = this.writer.store.get(id);
    if (!record) return undefined;
    const newest = this.writer.events.latestWithObject(id, "report", "result");
    return latestResultOf(newest ? reportEntryOf(newest) : undefined, record.delivery?.result);
  }

  /** When the task's crewmate last reported (INF-1244: its crew line says how long ago). */
  lastReportAt(id: string): number | undefined {
    const known = this.writer.projection?.lastReports;
    if (known?.has(id)) return known.get(id);
    const at = this.writer.events.latestAt(id, "report");
    known?.set(id, at);
    return at;
  }

  /** The newer of the task's last check-back report and its last steer carrying none of these cards. */
  ownMovedAt(id: string, cardIds: readonly string[]): number | undefined {
    const checkBack = this.writer.events.latestWithObject(id, "report", "checkBack")?.at ?? -1;
    const steer = this.writer.events.latestSteerAtNotFromCards(id, cardIds) ?? -1;
    return Math.max(checkBack, steer) < 0 ? undefined : Math.max(checkBack, steer);
  }

  /** When a turn of the task last failed at its provider (`TaskTurns.recordTurnFailure`). */
  lastFailureAt(id: string): number | undefined {
    return this.writer.events.latestAt(id, "failed");
  }

  /**
   * The events other tasks wrote that concern this one, in timeline order,
   * each with how its task stands to this one (docs/task-record.md, "Whom
   * an event concerns"). The task's Activity reads them as rows of their own.
   */
  concerning(id: string): ConcernedTaskEvent[] {
    return this.writer.events.listConcerning(id);
  }

  /** Whom each event concerns, by event id: what the task export carries with each event. */
  eventConcerns(): Map<number, TaskConcern[]> {
    const byEvent = new Map<number, TaskConcern[]>();
    for (const { eventId, ...concern } of this.writer.events.listAllConcerns()) {
      const list = byEvent.get(eventId) ?? [];
      list.push(concern);
      byEvent.set(eventId, list);
    }
    return byEvent;
  }

  /** The captain's clicks on task cards' own buttons at or after `since` (`taskCardClicks.ts`). */
  taskCardClicksSince(since: number): TaskCardClick[] {
    return taskCardClicksSince(this.writer.events, since);
  }

  /** The newest feed-worthy timeline events across every task, newest first. */
  /**
   * The contribution channel's backlog (roadmap 1.4): the R2 `decided`
   * records newer than the last send, newest first and capped, and the
   * whole backlog's size. Reads only; the sharing service redacts them.
   */
  decisionBacklog(since: number, limit: number): TaskEvent[] {
    return this.writer.events.listByKindSince("decided", since, limit);
  }

  decisionBacklogCount(since: number): number {
    return this.writer.events.countByKindSince("decided", since);
  }

  listFeedEvents(limit: number): TaskEvent[] {
    return this.writer.events.listFeed(limit);
  }
}
