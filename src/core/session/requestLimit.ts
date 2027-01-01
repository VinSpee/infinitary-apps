import { AsyncLocalStorage } from "node:async_hooks";
import { HOME } from "@shared/deviceNames";
import { workRequests } from "@shared/work";
import { CHANGE_RECOVERY, changeRecoveryCheck } from "./workRecovery";

/** A work request one of the app's own crewmate tools sends its home. */
type ToolRequest = keyof typeof workRequests;

/**
 * How long a crewmate's request may go without progress before the home
 * answers it itself (INF-7527 part B). The slowest honest answer on the
 * night that plan studied took 22 seconds; a read that never finishes held
 * two crewmates for over eleven hours.
 */
export const REQUEST_QUIET_MS = 5 * 60_000;

/** The step a request is at before its handler names one. */
const FIRST_STEP = "starting";

/** One request a crewmate's tool asked of the home, as the quiet note and crew status read it. */
export type OpenRequest = { tool: string; step: string; since: number };

/** A request the home answered itself at the limit. */
export type LimitedRequest = OpenRequest & {
  taskId: string;
  waitedMs: number;
  /** The same tool on the same task reached the limit the last time too. */
  again: boolean;
};

type Running = OpenRequest & {
  touched: number;
  limited: Promise<never>;
  /** Its work goes on to its end past the limit (`RequestsToTheirEnd`). */
  goesOn?: true;
};

type Current = {
  step(step: string): void;
  touch(): void;
  /** Aborted when the home gives up on the work, so late work stops where it can. */
  signal: AbortSignal;
  running?: Running;
};

const current = new AsyncLocalStorage<Current>();

/**
 * Names the step the current crewmate request is at; naming one is progress.
 * Outside a request, such as the check watch's own read, it does nothing.
 */
export function noteStep(step: string): void {
  current.getStore()?.step(step);
}

/**
 * The crewmate request running now, for work that waits its turn inside it, such as a write to
 * a project's batches (`BatchTurns`): `step` names its step as `noteStep` does, even once that
 * work goes on outside the request's own async context, and `signal` aborts once the home gives
 * up on the request. Outside a crewmate's request, such as the check watch's own read, none.
 */
export function currentRequest():
  | { step: (step: string) => void; signal: AbortSignal }
  | undefined {
  const store = current.getStore();
  return store?.running ? { step: store.step, signal: store.signal } : undefined;
}

/** A transfer moved bytes for the current crewmate request: progress, with the step unchanged. */
export function noteProgress(): void {
  current.getStore()?.touch();
}

/**
 * `noteProgress` bound to the request running now, for a stream whose chunks
 * may be read outside that request's async context, such as by fetch's body
 * pump.
 */
export function progressCounter(): () => void {
  const store = current.getStore();
  return () => store?.touch();
}

/**
 * A fetch's own signal joined with the current work's, which aborts when the
 * home gives up on it; outside such work, the fetch's own signal alone.
 */
export function requestSignal(own: AbortSignal): AbortSignal {
  const signal = current.getStore()?.signal;
  return signal ? AbortSignal.any([own, signal]) : own;
}

/**
 * The current work's signal as fetch options, for a fetch whose own time
 * limit `fetchWithin` already sets; outside such work, none.
 */
export function requestAbort(): { signal?: AbortSignal } {
  const signal = current.getStore()?.signal;
  return signal ? { signal } : {};
}

/** Throws once the home has given up on the current work, before a late write. */
export function throwIfGivenUp(): void {
  current.getStore()?.signal.throwIfAborted();
}

/**
 * Work the host bounds itself, such as the check watch's read of a task: it
 * names no steps, and `signal` aborts the fetches inside it that join theirs.
 */
export function underSignal<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return current.run({ step: () => undefined, touch: () => undefined, signal }, work);
}

/**
 * Work inside a crewmate request that holds a marker until it settles, raced
 * against that request's limit, so the marker's own `finally` frees it when
 * the home gives up rather than when the stuck work ends, which may be never.
 * Outside a request it is the work itself.
 */
export function untilLimit<T>(work: () => Promise<T>): Promise<T> {
  const store = current.getStore();
  const run = work();
  return store?.running ? Promise.race([run, store.running.limited]) : run;
}

/**
 * Work a request starts and others go on needing, such as a sign-in's renewal:
 * giving up on that request never aborts it.
 */
export function outsideRequest<T>(work: () => T): T {
  return current.exit(work);
}

/**
 * What the crewmate hears when the home gives up on a request; `goesOn` when
 * the work behind it runs to its end and that end is told (`RequestsToTheirEnd`).
 */
export function limitText(
  channel: ToolRequest,
  tool: string,
  step: string,
  goesOn = false,
): string {
  const minutes = REQUEST_QUIET_MS / 60_000;
  // i18n-exempt: an answer served to the crewmate's tool, not shown to a person
  if (workRequests[channel].effect === "read")
    return `${HOME.The} had no progress on this ${tool} call for ${minutes} minutes (its last step: ${step}), so it stopped waiting. It is a read, so nothing was changed. Ask for it again if you still need it.`;
  // i18n-exempt: an answer served to the crewmate's tool, not shown to a person
  const [action, result] = CHANGE_RECOVERY[channel] ?? [
    "updating this task",
    "the change may already be recorded",
  ];
  if (goesOn)
    // i18n-exempt: an answer served to the crewmate's tool, not shown to a person
    return `${HOME.The} had no progress for ${minutes} minutes while ${action} (its last step: ${step}), so it stopped waiting, but the work goes on there. A message tells you how it ended, within ${WORK_END_MS / 60_000} minutes of your call, so do not send this call again before then. If none has come by then, that computer may have restarted: ${changeRecoveryCheck(channel)}`;
  // i18n-exempt: an answer served to the crewmate's tool, not shown to a person
  return `${HOME.The} had no progress for ${minutes} minutes while ${action} (its last step: ${step}), so ${result}. ${changeRecoveryCheck(channel)}`;
}

/**
 * How long work that outlives its request may take in all. A branch of this
 * project's size once took 34 minutes to arrive, and work that never ends
 * would leave its crewmate waiting for word.
 */
export const WORK_END_MS = 60 * 60_000;

/** How work that outlived its request ended. */
export type LateEnd<T> = { value: T } | { error: unknown };

/**
 * Requests whose work runs to its end though the home stops waiting for it
 * (docs/helper/repair-ends-late.md). Aborting it as other late work is would
 * lose what the crewmate declared and tell nobody. `late` hears the end once,
 * only when every request that asked was already answered at its limit. The
 * same `key` asked again meanwhile waits on the work that runs: a second run
 * could be refused for what the first one records.
 */
export class RequestsToTheirEnd<T> {
  private readonly going = new Map<string, { asking: Set<Current>; end: Promise<T> }>();

  run(key: string, work: () => Promise<T>, late: (end: LateEnd<T>) => void): Promise<T> {
    const request = current.getStore();
    if (!request?.running) return work();
    request.running.goesOn = true;
    const going = this.going.get(key);
    if (going) {
      going.asking.add(request);
      return going.end;
    }
    const asking = new Set([request]);
    const abort = new AbortController();
    let giveUp: (error: Error) => void = () => undefined;
    const limited = new Promise<never>((_resolve, reject) => {
      giveUp = reject;
    });
    limited.catch(() => undefined);
    let last = request.running.step;
    const cancel = scheduleTimeout(WORK_END_MS, () => {
      // i18n-exempt: an answer served to the crewmate's tool, not shown to a person
      const said = new Error(`it had not ended after ${WORK_END_MS / 60_000} minutes, at ${last}`);
      giveUp(said);
      abort.abort(said);
    });
    const end = Promise.race([
      current.run(
        {
          running: { ...request.running, limited },
          signal: abort.signal,
          step: (step) => {
            last = step;
            for (const one of asking) one.step(step);
          },
          touch: () => {
            for (const one of asking) one.touch();
          },
        },
        work,
      ),
      limited,
    ]);
    this.going.set(key, { asking, end });
    const ended = (how: LateEnd<T>) => {
      cancel();
      this.going.delete(key);
      if ([...asking].every((one) => one.signal.aborted)) late(how);
    };
    end.then(
      (value) => ended({ value }),
      (error: unknown) => ended({ error }),
    );
    return end;
  }
}

function scheduleTimeout(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * The home's limit on each crewmate request (INF-7527 part B; docs/helper.md,
 * "What a quiet turn waits on"): a request that goes `REQUEST_QUIET_MS`
 * without progress is answered here with `limitText`, whatever computer the
 * crewmate runs on, and the work behind it is left to finish or not. The
 * limit counts from the request's start or its latest progress: a step its
 * handler named (`noteStep`) or bytes a transfer moved (`noteProgress`).
 */
export class RequestLimit {
  private readonly open = new Map<string, Set<Running>>();
  /** Each task's tool whose last request reached the limit, until one of its requests answers. */
  private readonly limitedLast = new Map<string, string>();

  constructor(
    private readonly options: {
      now: () => number;
      onLimit: (limited: LimitedRequest) => void;
      /** A cancellable timer for deterministic checks; absent, `setTimeout`. */
      schedule?: (ms: number, run: () => void) => () => void;
    },
  ) {}

  /** The requests a task has open here, oldest first. */
  steps(taskId: string): OpenRequest[] {
    return [...(this.open.get(taskId) ?? [])]
      .sort((a, b) => a.since - b.since)
      .map(({ tool, step, since }) => ({ tool, step, since }));
  }

  run<T>(taskId: string, tool: string, channel: ToolRequest, work: () => Promise<T>): Promise<T>;
  run<T>(taskId: string, tool: string, channel: ToolRequest, work: () => T): T | Promise<T>;
  run<T>(
    taskId: string,
    tool: string,
    channel: ToolRequest,
    work: () => T | Promise<T>,
  ): T | Promise<T> {
    const since = this.options.now();
    let fail: (error: Error) => void = () => undefined;
    const limited = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    // Raced only while the request runs; an untaken rejection is not a crash.
    limited.catch(() => undefined);
    const running: Running = { tool, step: FIRST_STEP, since, touched: since, limited };
    const tasks = this.open.get(taskId) ?? new Set<Running>();
    tasks.add(running);
    this.open.set(taskId, tasks);
    const abort = new AbortController();
    let cancel: () => void = () => undefined;
    let hit = false;
    const close = () => {
      cancel();
      tasks.delete(running);
      if (tasks.size === 0 && this.open.get(taskId) === tasks) this.open.delete(taskId);
    };
    // Progress only moves `touched`; the timer looks again when it fires
    // rather than being reset on every chunk a transfer reads.
    const schedule = this.options.schedule ?? scheduleTimeout;
    const arm = (wait: number) => {
      cancel = schedule(wait, () => {
        const now = this.options.now();
        const quiet = now - running.touched;
        if (quiet < REQUEST_QUIET_MS) return arm(REQUEST_QUIET_MS - quiet);
        close();
        hit = true;
        const again = this.limitedLast.get(taskId) === tool;
        this.limitedLast.set(taskId, tool);
        const said = new Error(limitText(channel, tool, running.step, running.goesOn));
        fail(said);
        abort.abort(said);
        this.options.onLimit({
          taskId,
          tool,
          step: running.step,
          since,
          waitedMs: now - since,
          again,
        });
      });
    };
    arm(REQUEST_QUIET_MS);
    const store: Current = {
      running,
      signal: abort.signal,
      step: (step: string) => {
        running.step = step;
        running.touched = this.options.now();
      },
      touch: () => {
        running.touched = this.options.now();
      },
    };
    // Any answer of the tool's own, a refusal included, ends a run of limits.
    const answeredOnce = () => {
      close();
      if (!hit && this.limitedLast.get(taskId) === tool) this.limitedLast.delete(taskId);
    };
    let answered: T | Promise<T>;
    try {
      answered = current.run(store, work);
    } catch (caught) {
      answeredOnce();
      throw caught;
    }
    // A hook that answers at once, such as a card's id, keeps answering at
    // once: its callers read that answer without awaiting it.
    if (!(answered instanceof Promise)) {
      answeredOnce();
      return answered;
    }
    return Promise.race([answered, limited]).then(
      (value) => {
        answeredOnce();
        return value;
      },
      (caught: unknown) => {
        answeredOnce();
        throw caught;
      },
    );
  }
}
