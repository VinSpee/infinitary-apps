import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { crossing, EVERY_CHANGE } from "../../../tests/helpers/toolCrossing";
import { listCursor } from "../pi/taskEntryPages";
import { KEPT_LISTS, LIST_PAGING_RESTART, TASKS_QUERY_TOOL, tasksReadWords } from "../pi/taskTools";
import { seedTask } from "../tasks/seedTask";
import { queryTasksAsync, type TaskQueryInput } from "../tasks/taskQuery";
import { TaskService } from "../tasks/taskService";
import { TaskTimeline } from "../tasks/taskTimeline";
import { bindTool, type CrewmateToolDelegate } from "./tools";

// INF-24861's goal: "The first mate's computer sends a crewmate on another
// computer only what its tasks lookup shows, instead of the whole record",
// with "every read's words exactly as they are now" and whole answers where
// either side is older.

const NOW = Date.parse("2026-12-30T18:00:00.000Z");
const OLDER_HOME = EVERY_CHANGE.filter((change) => change !== "read-tasks");
const LONG = "The axis labels fit and the legend stays below the title. ";

function record() {
  const db = freshDatabase();
  let clock = NOW - 40 * 3_600_000;
  const tasks = new TaskService({ db, strict: true, now: () => clock });
  tasks.projects.ensureForRepo({ id: "meter", name: "Meter" }, "MTR");
  for (let index = 0; index < 45; index += 1) {
    clock += 1_800_000;
    seedTask(tasks, {
      id: `t${index}`,
      title: index % 3 === 0 ? `Meter label fix ${index}` : `Release note ${index}`,
      goal: `The meter's label ${index} names its unit.`,
      repoId: "meter",
      status: index % 5 === 0 ? "queued" : "idle",
      ...(index === 7 ? { prompt: LONG.repeat(2_200) } : {}),
    });
  }
  const timeline = new TaskTimeline({ tasks });
  for (let run = 1; JSON.stringify(timeline.sources("t9")).length < 120_000; run += 1)
    tasks.turns.recordReport("t9", { text: `Chart check ${run}: ${LONG.repeat(12)}` });
  clock = NOW;
  const query = (input: TaskQueryInput) =>
    input.batches
      ? Promise.resolve({
          rows: [],
          total: 0,
          batches: Array.from({ length: 30 }, (_, index) => ({
            project: "MTR, meter",
            part: "Open batch #31",
            text: `Change MTR-${index}`,
          })),
        })
      : queryTasksAsync(tasks, input, () => "meter", undefined, undefined, { timeline });
  return { tasks, query, key: (id: string) => tasks.get(id)?.key ?? id };
}

type Tool = { run: (params: Record<string, unknown>) => Promise<{ text: string }> };
const served = (delegate: Partial<CrewmateToolDelegate>) =>
  bindTool(TASKS_QUERY_TOOL, delegate) as unknown as Tool;

/** The page after `text`, or undefined on the last. */
function onward(params: Record<string, unknown>, text: string) {
  const next = /More: read with next "([^"]+)"/.exec(text)?.[1];
  if (next) return { next };
  const offset = /^field \w+ as \w+, offset \d+, nextOffset (\d+)/.exec(text)?.[1];
  return offset ? { key: params.key, field: params.field, offset: Number(offset) } : undefined;
}

// Each binding draws its own random list ids.
const words = (text: string) =>
  text.replace(
    /read with next "([^"]+)"/,
    (_, next: string) => `read with next at ${listCursor(next)?.skip}`,
  );

describe("a tasks read on a computer that runs work", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The rule: a tasks read, and each later page of it, says the same words
  // whether it is asked at home, shortened by the home for another computer,
  // or shortened there from an older home's whole rows.
  it("says the same words at home, from a home that shortens and from an older home", async () => {
    const { tasks, query, key } = record();
    const home = { onQueryTasks: query, onReadTasks: tasksReadWords(query) };
    const now = crossing(home, EVERY_CHANGE);
    const older = crossing(home, OLDER_HOME);
    const sides = [
      served({ onQueryTasks: query }),
      served(now.computer),
      served(older.computer),
    ] as const;
    const read = async (params: Record<string, unknown>[]) => {
      const texts = [];
      for (const [index, side] of sides.entries())
        texts.push((await side.run(params[index] ?? {})).text);
      return texts;
    };
    const follow = async (params: Record<string, unknown>, change: () => void) => {
      let asked: Record<string, unknown>[] = [params, params, params];
      for (let pages = 1; ; pages += 1) {
        const texts = await read(asked);
        const [first = ""] = texts;
        expect(texts.map(words), JSON.stringify(params)).toEqual(texts.map(() => words(first)));
        const next = texts.map((text) => onward(params, text));
        if (!next[0] || pages === 6) return pages;
        asked = next.map((one) => one ?? {});
        change();
      }
    };

    const random = seededRandom(24861);
    let notes = 0;
    const change = () => {
      if (random() < 0.5) return;
      notes += 1;
      tasks.note(pickFrom(random, ["t7", "t9", "t30"]), `Later result ${notes}.`, { news: true });
    };
    const named: Record<string, unknown>[] = [
      {},
      { limit: 10 },
      { status: "live", limit: 7 },
      { text: "meter label", limit: 5 },
      { since: "1" },
      { since: "2026-12-29", until: "2026-12-30", limit: 6 },
      { since: "not a day" },
      { since: "1", key: key("t7") },
      { until: "1" },
      { projects: true },
      { batches: true, limit: 8 },
      { batches: true, since: "2" },
      { key: key("t7") },
      { key: key("t7"), field: "brief" },
      { key: key("t9"), field: "timeline" },
      { key: key("t9"), field: "timeline", offset: 1 },
      { key: key("t9"), field: "timeline", limit: 3 },
      { key: key("t9"), field: "timeline", offset: 5_000 },
      { key: key("t9"), field: "reports" },
      { key: key("t7"), field: "no_such_field" },
      { key: "MTR-9999" },
      { key: key("t7"), tag: "(" },
      { offset: 4 },
      { next: "gone" },
      { marker: "item:1", marker_prefix: "item:" },
    ];
    let paged = 0;
    for (const params of named) if ((await follow(params, change)) > 1) paged += 1;
    for (let round = 0; round < 150; round += 1) {
      const params: Record<string, unknown> = {};
      const may = (name: string, odds: number, from: readonly unknown[]) => {
        if (random() < odds) params[name] = pickFrom(random, from);
      };
      may("project", 0.2, ["MTR", "Meter", "OTH"]);
      may("status", 0.4, ["open", "active", "done", "dropped", "live", "closed"]);
      may("key", 0.4, ["t7", "t9", "t30"].map(key));
      may("field", params.key ? 0.6 : 0.05, ["brief", "timeline", "reports", "goal", "title"]);
      may("offset", params.field ? 0.4 : 0.03, [1, 2, 40_000]);
      may("text", 0.3, ["meter", "release note", "MTR-3", "absent words"]);
      may("limit", 0.5, [1, 4, 25, 100]);
      may("since", 0.15, ["1", "0.5", "2026-12-30", "2026-12-29T09:00:00Z", "soon"]);
      may("until", 0.1, ["0", "0.2", "later"]);
      may("side_effect", 0.05, [true, false]);
      may("parent", 0.05, ["t1"]);
      may("skip", 0.1, [0, 3, 60]);
      if ((await follow(params, change)) > 1) paged += 1;
    }
    expect(paged).toBeGreaterThan(30);
    expect(new Set(now.asked)).toEqual(new Set(["inf:work:read-tasks"]));
    expect(new Set(older.asked)).toEqual(new Set(["inf:work:tasks"]));
    // The measured waste: whole rows, and every matching id, crossed for a page of words.
    expect(new Set(now.answered.flatMap((answer) => Object.keys(answer as object)))).toEqual(
      new Set(["text"]),
    );
    expect(JSON.stringify(now.answered).length).toBeLessThan(
      JSON.stringify(older.answered).length / 2,
    );
  }, 60_000);

  // The brief's "an older version on either side must still get whole answers".
  it("still answers whole rows to an older computer's own request", async () => {
    const { query, key } = record();
    const { computer, asked } = crossing(
      { onQueryTasks: query, onReadTasks: tasksReadWords(query) },
      EVERY_CHANGE,
    );
    const answer = await computer.onQueryTasks?.({ key: key("t7"), field: "brief" });
    expect(answer).toEqual(
      JSON.parse(JSON.stringify(await query({ key: key("t7"), field: "brief" }))),
    );
    expect(asked).toEqual(["inf:work:tasks"]);
  });

  // docs/axi-commands.md: a date alone is local midnight and a number is days
  // back from now, on the computer where the crewmate typed it.
  it("sends a window's bounds as this computer's moments", async () => {
    const heard: unknown[] = [];
    const { computer } = crossing(
      {
        onQueryTasks: () => ({ rows: [], total: 0 }),
        onReadTasks: (read) => {
          heard.push(read);
          return "No tasks match.";
        },
      },
      EVERY_CHANGE,
    );
    const tool = served(computer);
    await tool.run({ since: "2026-12-14" });
    await tool.run({ since: "2", until: "someday" });
    expect(heard).toEqual([
      { since: new Date(2026, 11, 14).toISOString(), until: "2026-12-30T18:00:00.000Z" },
      { since: "2026-12-28T18:00:00.000Z", until: "someday" },
    ]);
  });

  // The home keeps each conversation's lists to continue, each with every
  // matching id, so it keeps the ones read last and says when one is gone.
  it("keeps the lists read last to continue, and says when an older one is gone", async () => {
    const { query } = record();
    const read = tasksReadWords(query);
    const first = async (text: string) =>
      /next "([^"]+)"/.exec(await read({ text, limit: 1 }))?.[1] ?? "";
    const left = await first("meter");
    const used = await first("label");
    for (let index = 0; index < KEPT_LISTS; index += 1) {
      expect(await read({ next: used, limit: 1 })).not.toBe(LIST_PAGING_RESTART);
      await first(`Release note${" ".repeat(index)}`);
    }
    expect(await read({ next: used, limit: 1 })).not.toBe(LIST_PAGING_RESTART);
    expect(await read({ next: left, limit: 1 })).toBe(LIST_PAGING_RESTART);
  });
});
