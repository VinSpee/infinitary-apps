import type { Parts } from "../turnParts";
import type { IdleLadderHost } from "./idleLadder";
import type { NextMove } from "./nextMove";

/** How many started tasks the pass reconciles between two rests. */
const STARTED_PAGE = 5;

/**
 * The idle reconciler's pass over every live task (`IdleLadder.reconcileIdle`,
 * docs/report-sort.md, "The idle ladder"): the ladder decides about one
 * started task, the next-move check about the parts that wait for a start,
 * and this goes over them, a page at a time (`parts`).
 */
export class IdlePass {
  /** The idle clocks the page under way starts, written together as it ends (`reconcileStarted`). */
  private clocksToStart: string[] | undefined;

  constructor(
    private readonly host: Pick<IdleLadderHost, "tasks" | "runtime">,
    private readonly nextMove: Pick<NextMove, "parts">,
    private readonly acts: {
      checkCutOffs: () => void;
      reconcileTask: (taskId: string, now: number) => void;
    },
  ) {}

  /**
   * The pass, a page of tasks between rests: in one stretch it held the main
   * thread past 50 ms on a record of 1,600 open and 300 started tasks, once a
   * minute (INF-24911), and about 0.15 s at a start (INF-17647). Each page
   * reads its tasks as they stand then, so what moved at a rest is read as
   * the next minute's pass would read it.
   */
  *parts(now: () => number): Parts<void> {
    const tasks = this.host.tasks;
    tasks.readProjection(() => this.acts.checkCutOffs());
    const started = tasks.listActive().map((record) => record.id);
    for (let from = 0; from < started.length; from += STARTED_PAGE) {
      yield;
      const page = started.slice(from, from + STARTED_PAGE);
      // One projection a page: each witness reads its task again, and each
      // read composed the whole record again (INF-3412). A write clears it.
      tasks.readProjection(() => {
        tasks.readAhead(page);
        this.reconcileStarted(page, now());
      });
    }
    yield* this.nextMove.parts(now);
  }

  /**
   * Reconciles these started tasks, then writes the idle clocks they start in
   * one commit: a clock is its task's last act in the pass, and no other
   * task's reconcile reads it. One commit each, at the start after a quit cut
   * every turn short, ran every task-change listener the app wires once per
   * started task.
   */
  private reconcileStarted(ids: readonly string[], now: number): void {
    const clocks: string[] = [];
    this.clocksToStart = clocks;
    try {
      for (const id of ids) this.acts.reconcileTask(id, now);
    } finally {
      this.clocksToStart = undefined;
      // A turn that began later in the page ended the stretch a clock would
      // start. Read before the first write, which clears the projection.
      const idle = clocks.filter(
        (id) =>
          this.host.tasks.get(id)?.idleSince == null && this.host.runtime(id)?.turn.busy !== true,
      );
      if (idle.length > 0)
        this.host.tasks.together(() => {
          for (const id of idle) this.host.tasks.turns.markIdle(id, { at: now });
        });
    }
  }

  /** Starts a task's idle clock: with the others of the page under way, or at once outside one. */
  startClock(taskId: string, now: number): void {
    if (this.clocksToStart) this.clocksToStart.push(taskId);
    else this.host.tasks.turns.markIdle(taskId, { at: now });
  }
}
