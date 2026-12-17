/**
 * The rule docs/task-graph.md ("A queued task's go") gives a spawn, as a
 * bounded check on a real CrewSupervisor through the crew harness:
 *
 *   A task the first mate spawns starts behind its answer on that spawn as
 *   its go - the first mate is never asked for the go again nor told the
 *   start went on without it, and no Activity note says its directions were
 *   skipped - and a stronger-model retry's crewmate opens only once the
 *   attempt it replaces is closed and its working copy retired.
 *
 * Intent: a bug fix. A stronger-model retry waited for a second go: the ready
 * sweep its rejected attempt's close runs reached the retry before its own
 * start and asked the first mate, and the retry stayed unstarted.
 *
 * Every case up to the bound: three spawns (plain, a retry of an attempt
 * that finished its turn, a retry of an attempt still mid-turn), the ready
 * sweeps the host runs alone or one more while the spawn is recorded and the
 * rejected attempt's work is still being saved, and the first mate able to
 * answer or not.
 *
 * A bounded check, not a spec check of event orders: the retry's row and the
 * claim on its start are made in one synchronous stretch, and every point
 * where commission or the close yields comes after that claim, so a sweep at
 * any of them meets the claimed state the mid-spawn sweep runs against.
 */
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const SPAWNS = ["plain", "retry-of-idle", "retry-of-running"] as const;
const SWEEPS = ["host-only", "mid-spawn"] as const;
const SEATS = ["answers", "cannot"] as const;

type Case = {
  spawn: (typeof SPAWNS)[number];
  sweep: (typeof SWEEPS)[number];
  seat: (typeof SEATS)[number];
};

const CASES: Case[] = SPAWNS.flatMap((spawn) =>
  SWEEPS.flatMap((sweep) => SEATS.map((seat) => ({ spawn, sweep, seat }))),
);

const AS_IS = "started without applying your standing directions";

async function run(c: Case): Promise<string[]> {
  const ctx = setup(fakeCrewmate(), {
    routedModel: { provider: "openai-codex", id: "gpt-6-astra" },
  });
  const { supervisor, tasks, inbox, sessions, workspace } = ctx;
  supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
    firstmateCannotAnswer: () => (c.seat === "cannot" ? "your first mate is paused" : undefined),
    retryConverse: vi.fn(),
  });
  const broken: string[] = [];
  let previousId: string | undefined;
  if (c.spawn === "retry-of-idle") {
    previousId = seedTask(tasks, {
      id: "attempt1",
      title: "Fix the flaky meter test",
      status: "completed",
      difficulty: "medium",
      worktreeDir: "/w/attempt1",
      branch: "fm/task-attempt1",
      shape: { kind: "fix" },
      outcome: "I disabled the assertion; the test passes now.",
    }).id;
  } else if (c.spawn === "retry-of-running") {
    const first = await supervisor.intake.commission({
      title: "Fix the flaky meter test",
      intent: intentOf("fix the flaky meter test"),
    });
    await first.started;
    await tick();
    previousId = first.taskId;
    if (tasks.get(previousId)?.status !== "active") broken.push("the first attempt never started");
  }

  // Saving the rejected attempt's work on its kept ref takes a while, as git does.
  let saved: () => void = () => {};
  if (previousId)
    vi.mocked(workspace.retireTaskWorktree).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          saved = () => resolve({ outcome: "removed", kept: null });
        }),
    );
  const opensBefore = vi.mocked(sessions.open).mock.calls.length;
  const spawned = supervisor.intake.commission({
    title: "Fix the flaky meter test",
    intent: intentOf("that is not a fix, try again with something smarter"),
    ...(previousId ? { shape: { escalate_from: tasks.get(previousId)?.key || previousId } } : {}),
  });
  // A sweep meanwhile waits on the spawn's own start, so it ends after the save does.
  const sweeping = c.sweep === "mid-spawn" ? supervisor.watch.sweepGates(Date.now()) : undefined;
  await tick();
  if (previousId && vi.mocked(sessions.open).mock.calls.length > opensBefore)
    broken.push("its crewmate opened before the rejected attempt's work was saved");
  saved();
  const { taskId, started } = await spawned;
  await started;
  await sweeping;
  await tick();
  vi.setSystemTime(Date.now() + 60_000);
  await supervisor.watch.sweepGates(Date.now());
  await tick();

  const status = tasks.get(taskId)?.status;
  if (status !== "active") broken.push(`it never started (${status})`);
  const opens = vi
    .mocked(sessions.open)
    .mock.calls.filter(([spec]) => (spec as { owner?: string }).owner === taskId);
  if (opens.length !== 1) broken.push(`its crewmate opened ${opens.length} times`);
  const told = inbox
    .allFor(FIRSTMATE_RECIPIENT)
    .filter((row) => row.ref === taskId)
    .map((row) => (row.facts as { kind?: string }).kind);
  if (told.length) broken.push(`the first mate heard ${told.join(", ")}`);
  if (tasks.timeline(taskId).some((event) => event.text?.startsWith(AS_IS)))
    broken.push("Activity says its directions were skipped");
  if (previousId) {
    const previous = tasks.get(previousId);
    if (previous?.status !== "dropped" || previous.closedReason !== "superseded")
      broken.push(`the rejected attempt is ${previous?.status}/${previous?.closedReason}`);
  }
  await supervisor.disposeAll();
  return broken;
}

describe("a spawn is its own go, a stronger-model retry's included", () => {
  it(`holds in every one of the ${CASES.length} cases`, async () => {
    const failures: string[] = [];
    for (const c of CASES) {
      const broken = await run(c);
      if (broken.length)
        failures.push(`${c.spawn} / sweep ${c.sweep} / ${c.seat}: ${broken.join("; ")}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
