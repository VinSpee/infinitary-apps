import { expect, it } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import {
  idleLadderHarness,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { statementsDuring } from "../../../tests/helpers/statementRuns";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();
const { clock, clockedSetup } = idleLadderHarness();

async function minute(units: number) {
  const h = wakesThroughInbox(clockedSetup(fakeCrewmate()));
  for (let n = 0; n < units; n++) {
    const closed = `closed-${n}`;
    const open = `open-${n}`;
    seedTask(h.tasks, { id: closed, title: "Prepare the export", status: "queued" });
    h.tasks.close(closed, { status: "done", reason: "merged", actor: "host" });
    seedTask(h.tasks, {
      id: open,
      title: "Check the export",
      status: "queued",
      startPolicy: "on-request",
      blockedBy: [closed],
    });
    seedTask(h.tasks, {
      id: `next-${n}`,
      title: "Publish the export",
      status: "queued",
      blockedBy: [open],
    });
  }
  h.supervisor.watch.reconcileIdle(clock.now);
  await settle();
  const { runs } = statementsDuring(h.db, () => h.supervisor.watch.reconcileIdle(clock.now));
  const links = runs.filter(({ source }) => /\btask_links\b/i.test(source));
  expect(links.map(({ rows }) => rows.length)).toEqual([2 * units]);
  console.info({ open: 2 * units, statements: runs.length, edges: links[0]?.rows.length });
  return runs.map(({ source }) => source).toSorted();
}

it("reads each wait once and runs the same idle statements as the backlog grows", async () => {
  expect(await minute(48)).toEqual(await minute(4));
});

it("reads no wait alone when what waits stands on another page of the pass", async () => {
  const h = wakesThroughInbox(clockedSetup(fakeCrewmate()));
  const parts = 150;
  const part = (n: number) => ({
    id: `part-${n}`,
    title: "Check the export",
    status: "queued" as const,
    startPolicy: "on-request" as const,
  });
  for (let n = 0; n < parts; n++) seedTask(h.tasks, part(n));
  for (let n = 0; n < parts; n++)
    seedTask(h.tasks, { ...part(parts + n), blockedBy: [`part-${n}`] });
  h.supervisor.watch.reconcileIdle(clock.now);
  await settle();
  const { runs } = statementsDuring(h.db, () => h.supervisor.watch.reconcileIdle(clock.now));
  const links = runs.filter(({ source }) => /\btask_links\b/i.test(source));
  // Three pages, each with a read for its own tasks and one each way for what they reach.
  expect(links.length).toBeLessThanOrEqual(3 * 3);
});
