import { expect, it } from "vitest";
import { seededRandom } from "../../../tests/helpers/seededRandom";
import type { TaskQueryResult } from "../tasks/taskQuery";
import { fieldPagingLost, fieldPagingRestart } from "./fieldVersions";
import { parseTasksFieldPage, tasksReadWords } from "./taskTools";

// INF-24861: "a page read after the record changed must say so and never
// join two versions". The rule: the pages of one field, read in order, join
// into the field as it stands at the last page, or a page says it changed.

type Decision = { card: string; choice: string };
const line = (index: number) => `Check ${index}: the legend stays below the title. `;
const decision = (index: number): Decision => ({ card: `card-${index}`, choice: line(index) });

it("joins a field's pages from one version, or says to read the field again", async () => {
  const random = seededRandom(3693);
  const seen = { whole: 0, grown: 0, changed: 0, changedAfterTheEnd: 0, reopened: 0 };
  for (let round = 0; round < 200; round += 1) {
    const listed = random() < 0.5;
    const size = 1_500 + Math.floor(random() * 2_500);
    const entries = Array.from({ length: size }, (_, index) => index);
    const value = () => (listed ? entries.map(decision) : entries.map(line).join(""));
    const whole = () => (listed ? JSON.stringify(value()) : (value() as string));
    // What a home that restarts or opens the conversation again starts over with.
    const open = () =>
      tasksReadWords(
        async () =>
          ({
            rows: [{ task_id: "t1", key: "MTR-1", decisions: value() }],
            total: 1,
          }) as unknown as TaskQueryResult,
      );
    let read = open();
    let reopened = false;
    let joined = "";
    let ended = 0;
    for (;;) {
      const offset = joined.length + 1;
      const text = await read({ key: "MTR-1", field: "decisions", offset });
      const refused = reopened
        ? fieldPagingLost("decisions")
        : whole().startsWith(joined)
          ? undefined
          : fieldPagingRestart("decisions");
      if (refused) {
        expect(text).toBe(refused);
        // Asked again without going back, it says so again rather than going on.
        expect(await read({ key: "MTR-1", field: "decisions", offset })).toBe(refused);
        const again = parseTasksFieldPage(
          await read({ key: "MTR-1", field: "decisions", offset: 1 }),
        );
        expect(whole().startsWith(again?.text ?? "none")).toBe(true);
        seen[reopened ? "reopened" : ended > 0 ? "changedAfterTheEnd" : "changed"] += 1;
        break;
      }
      if (offset > whole().length) {
        expect(text).toBe(`offset ${offset} is past field decisions (length ${whole().length}).`);
        seen[ended > 1 ? "grown" : "whole"] += 1;
        break;
      }
      const page = parseTasksFieldPage(text);
      joined += page?.text ?? "";
      expect(whole().startsWith(joined)).toBe(true);
      if (!page?.nextOffset) {
        expect(joined).toBe(whole());
        ended += 1;
      }
      const change = random();
      if (change < 0.1) {
        entries[Math.floor(random() * entries.length)] = 9_000 + round;
      } else if (change < 0.15) {
        entries.unshift(9_000 + round);
      } else if (change < 0.3) {
        entries.push(9_000 + round);
      } else if (change < 0.4) {
        entries.splice(-1, 1, 9_000 + round, 9_001 + round);
      } else if (change < 0.5) {
        read = open();
        reopened = true;
      }
    }
  }
  // Every way a read can end was tried.
  expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
}, 60_000);

// The offset a cut report names reads that report whole, beside pages read from the first character.
it("reads on from the offset a cut report names, until that report changes", async () => {
  let reports = [1, 2].map((id) => ({ event_id: id, text: line(id).repeat(1_500) }));
  const read = tasksReadWords(
    async () =>
      ({
        rows: [{ task_id: "t1", key: "MTR-1", reports }],
        total: 1,
      }) as unknown as TaskQueryResult,
  );
  const ask = (offset?: number) =>
    read({ key: "MTR-1", field: "reports", ...(offset ? { offset } : {}) });
  const offset = Number(/read this field with offset (\d+)/.exec(await ask())?.[1]);
  reports = [...reports, { event_id: 3, text: "Merged." }];
  expect(parseTasksFieldPage(await ask(offset))?.text.startsWith('{"event_id":2,')).toBe(true);
  reports = reports.map((report) => ({ ...report, text: `${report.text}!` }));
  expect(await ask(offset)).toBe(fieldPagingRestart("reports"));
});
