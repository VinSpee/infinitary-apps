import { vi } from "vitest";
import { type JobManager, SYNC_CAP_MS } from "../../src/core/jobs/jobManager";

/**
 * Runs a command that must finish inside the default limit. The limit's clock stands still one
 * millisecond short of it, so a shell that a loaded machine starts late still answers inside it.
 * Only the limit is set on that clock: every other timer of the process keeps real time, so a
 * session whose turn runs the command can use this too. A background command has no limit, and a
 * test that already set a clock of its own keeps it.
 */
export function runInLimit(
  jobs: Pick<JobManager, "run">,
  input: Parameters<JobManager["run"]>[0],
): ReturnType<JobManager["run"]> {
  if (input.background || vi.isFakeTimers()) return jobs.run(input);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const running = jobs.run(input);
    vi.advanceTimersByTime(SYNC_CAP_MS - 1);
    return running;
  } finally {
    vi.useRealTimers();
  }
}
