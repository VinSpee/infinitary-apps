import type {
  PanelFoundTask,
  PanelProject,
  PanelTaskBoard,
  PanelTaskRow,
} from "@infinitary/contracts";
import { PanelExpandChevron } from "@infinitary/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Group } from "./panel";
import { type RowPresses, withRowAnswer, withRowPress } from "./rowPresses";

function task(overrides: Partial<PanelTaskRow> = {}): PanelTaskRow {
  return {
    id: "t1",
    key: "FI3-12",
    projectId: "proj-r1",
    parentId: null,
    kind: "work",
    title: "Ship the row chrome",
    goal: null,
    priority: 2,
    status: "open",
    activity: null,
    closedReason: null,
    startPolicy: "when-ready",
    flags: { blocked: false, held: false, needsYou: false, ready: true },
    blockedBy: [],
    children: { total: 0, closed: 0 },
    assignee: null,
    model: null,
    repo: null,
    outcomeSummary: null,
    waitingCardId: null,
    createdAt: 0,
    updatedAt: 1,
    startedAt: null,
    closedAt: null,
    ...overrides,
  };
}

function board(): PanelTaskBoard {
  const project: PanelProject = {
    id: "proj-r1",
    key: "FI3",
    name: "firstmate-3000",
    repo: { name: "firstmate-3000" },
    archived: false,
    counts: { needsYou: 0, waitingOnYou: 0, open: 1, active: 0, doneRecent: 0 },
  };
  return { seq: 1, at: 1, projects: [project], tasks: [task()] };
}

function group(
  name: "backlog" | "landed" | "earlier",
  open: boolean,
  row: PanelFoundTask = task(),
  litTaskId: string | null = null,
): string {
  return renderToStaticMarkup(
    <Group
      group={name}
      rows={[{ task: row, group: name, depth: 0 }]}
      board={board()}
      open={open}
      selectedTaskIds={[]}
      litTaskId={litTaskId}
      onToggle={() => {}}
      onOpen={() => {}}
    />,
  );
}

function expandChevron(html: string): string {
  const mark = html.match(/<span data-panel-expand-chevron=""[\s\S]*?<\/span>/)?.[0];
  if (!mark) throw new Error(`header has no panel expand chevron: ${html}`);
  return mark;
}

describe("the earlier group", () => {
  const earlierTask = task({
    id: "t9",
    key: "FI3-81",
    title: "Investigate idle answer-task cleanup",
    status: "done",
    closedAt: 5,
  });

  it("is labelled earlier, has no expand control, and is open", () => {
    const html = group("earlier", true, earlierTask);
    expect(html).toContain('data-now-group="earlier"');
    expect(html).toContain(">Earlier<");
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("data-now-caret");
    expect(html).toContain('data-now-row="t9"');
  });

  it("paints a row like any other: status mark, key, title and an accessible label with its status", () => {
    const html = group("earlier", true, earlierTask);
    // The status is in the name too: the keyboard and a screen reader get
    // what the pointer reads in the row's tooltip.
    expect(html).toContain(
      'aria-label="FI3-81, Investigate idle answer-task cleanup, firstmate-3000, Done"',
    );
    expect(html).toContain("data-now-dot");
    expect(html).toContain('data-now-status="done"');
  });

  // INF-8383's approved plan, part 2: "Each found row shows one muted line
  // saying where the words matched, with the snippet." The title's own match
  // is on the row already.
  it("says under the title where the words matched, and nothing for a match the title shows", () => {
    const inReport = group("earlier", true, {
      ...earlierTask,
      match: { in: "report", ref: "7", snippet: "…idle rows close themselves" },
    });
    expect(inReport).toContain(
      '<span data-now-match="">In a report <bdi>…idle rows close themselves</bdi></span>',
    );
    expect(inReport).toContain(', Done, In a report: …idle rows close themselves"');
    expect(group("earlier", true, { ...earlierTask, match: { in: "title" } })).not.toContain(
      "data-now-match",
    );
  });
});

describe("a row lit by a rest elsewhere in the window (INF-237)", () => {
  it("marks only the lit task's row, as the view hands it", () => {
    expect(group("backlog", true, task(), "t1")).toContain("data-now-lit");
    expect(group("backlog", true, task(), "t2")).not.toContain("data-now-lit");
    expect(group("backlog", true, task(), null)).not.toContain("data-now-lit");
  });
});

describe("a group that opens and closes", () => {
  it("wears the panel library's expand mark, up while closed and down while open", () => {
    const closed = renderToStaticMarkup(<PanelExpandChevron collapsed />);
    const opened = renderToStaticMarkup(<PanelExpandChevron collapsed={false} />);
    expect(expandChevron(group("backlog", false))).toBe(closed);
    expect(expandChevron(group("landed", false))).toBe(closed);
    expect(expandChevron(group("backlog", true))).toBe(opened);
  });
});

// INF-3750's option B: a collapsed Done counts the rows a board read without
// its closed rows left out beside the ones it holds.
describe("a Done group whose closed rows were left out", () => {
  it("counts them with its own rows", () => {
    const html = renderToStaticMarkup(
      <Group
        group="landed"
        rows={[{ task: task({ status: "done", closedAt: 5 }), group: "landed", depth: 0 }]}
        board={board()}
        leftOut={4}
        open={false}
        selectedTaskIds={[]}
        litTaskId={null}
        onToggle={() => {}}
        onOpen={() => {}}
      />,
    );
    expect(html).toMatch(/data-now-count="landed"[^>]*>5</);
  });
});

// primitives/predicted-changes.md: a control stands as pressed until the app answers it, and says its own refusal.
describe("two rows pressed before the first is answered", () => {
  const waits = {
    startPolicy: "on-request",
    moves: { "start-task": { ok: true } } as PanelTaskRow["moves"],
  } as const;
  const start = task({ id: "t1", ...waits });
  const pin = task({ id: "t2", key: "FI3-13", ...waits });
  const rowsWith = (presses: RowPresses) => {
    const html = renderToStaticMarkup(
      <Group
        group="backlog"
        rows={[start, pin].map((row) => ({ task: row, group: "backlog" as const, depth: 0 }))}
        board={board()}
        open
        selectedTaskIds={[]}
        litTaskId={null}
        onToggle={() => {}}
        onOpen={() => {}}
        presses={presses}
      />,
    );
    return {
      busy: /data-now-start="t1"[^>]*aria-disabled="true"/.test(html),
      says: [...html.matchAll(/data-now-refusal=""[^>]*>([^<]*)/g)].map(([, words]) => words),
    };
  };
  const press = () => ({ updatedAt: 1, refusal: null });
  const [starting, pinning] = [press(), press()];
  const both = withRowPress(withRowPress({}, start, "start", starting), pin, "pin", pinning);

  it("keeps the first Start busy once the other row's pin is answered", () => {
    expect(rowsWith(both)).toEqual({ busy: true, says: [] });
    expect(rowsWith(withRowAnswer(both, pin, "pin", pinning, null))).toEqual({
      busy: true,
      says: [],
    });
  });

  it("says each row's own refusal, and frees a Start only by its own answer", () => {
    const pinRefused = withRowAnswer(both, pin, "pin", pinning, "It was archived.");
    expect(rowsWith(pinRefused)).toEqual({ busy: true, says: ["It was archived."] });
    const answered = withRowAnswer(pinRefused, start, "start", starting, null);
    expect(rowsWith(answered)).toEqual({ busy: false, says: ["It was archived."] });
  });

  it("leaves a control pressed again to its newer press", () => {
    const again = withRowPress(both, start, "start", press());
    expect(rowsWith(withRowAnswer(again, start, "start", starting, "It moved."))).toEqual({
      busy: true,
      says: [],
    });
  });
});

/**
 * A row's pin (INF-3127) is the task's: a minimized card with no task
 * behind it lists among the tasks, but the app has no task to pin there,
 * so its row carries no pin (review of INF-3138).
 */
describe("a row's pin", () => {
  const pinned = (row: PanelTaskRow) =>
    renderToStaticMarkup(
      <Group
        group="waiting"
        rows={[{ task: row, group: "waiting", depth: 0 }]}
        board={board()}
        open
        selectedTaskIds={[]}
        litTaskId={null}
        onToggle={() => {}}
        onOpen={() => {}}
        onPin={() => {}}
      />,
    );

  it("is on a task's row", () => {
    expect(pinned(task())).toContain('data-now-pin="t1"');
  });

  it("is not on a minimized card that has no task", () => {
    const card = task({ id: "card:c1", key: "", minimizedCardId: "c1" });
    expect(pinned(card)).not.toContain("data-now-pin");
  });
});

// INF-6803's plan, with the captain's choice 1b: grouped by tag, a task
// waiting on you lists in its tag group, and a folded group keeps it listed
// under the bar with the brighter title Waiting on you gives it.
describe("a folded tag group", () => {
  it("lists only its rows waiting on you, each with the waiting row's title", () => {
    const waiting = task({ id: "tw", key: "FI3-30", waitingCardId: "card-w" });
    const html = renderToStaticMarkup(
      <Group
        group="tag:tag-b"
        label="bug"
        rows={[
          { task: waiting, group: "waiting", depth: 0 },
          { task: task({ id: "tb", key: "FI3-31" }), group: "backlog", depth: 0 },
        ]}
        board={board()}
        open={false}
        selectedTaskIds={[]}
        litTaskId={null}
        onToggle={() => {}}
        onOpen={() => {}}
      />,
    );
    expect(html).toContain('data-now-row="tw"');
    expect(html).toMatch(/data-now-row="tw" data-now-row-group="waiting"/);
    expect(html).not.toContain('data-now-row="tb"');
    expect(html).toContain('data-now-count="tag:tag-b">2<');
  });
});

// INF-11097's plan: a priority group's heading is the level's mark beside
// its word, normal with no mark, as a normal row has none; folded, it says
// its count and still lists its rows waiting on you.
describe("a priority group's heading", () => {
  const heading = (level: "urgent" | "normal" | "low", label: string) =>
    renderToStaticMarkup(
      <Group
        group={`priority:${level}`}
        label={label}
        rows={[
          {
            task: task({ id: "pw", key: "FI3-40", waitingCardId: "card-p" }),
            group: "waiting",
            depth: 0,
          },
          { task: task({ id: "pq", key: "FI3-41" }), group: "queued", depth: 0 },
        ]}
        board={board()}
        open={false}
        selectedTaskIds={[]}
        litTaskId={null}
        onToggle={() => {}}
        onOpen={() => {}}
      />,
    );

  it("draws the level's mark, hidden from assistive technology, before its word", () => {
    const html = heading("urgent", "Urgent");
    expect(html).toMatch(
      /<span aria-hidden="true" data-task-priority="urgent"[^>]*>[\s\S]*?<\/span><span class="label" data-now-group-label="" data-now-priority-group="urgent">Urgent</,
    );
    expect(heading("low", "Low")).toContain('data-task-priority="low"');
  });

  it("draws no mark for normal", () => {
    const html = heading("normal", "Normal");
    expect(html).not.toContain("data-task-priority");
    expect(html).toContain(">Normal<");
  });

  it("folded, says its count and lists only its rows waiting on you", () => {
    const html = heading("normal", "Normal");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-now-count="priority:normal">2<');
    expect(html).toContain('data-now-row="pw"');
    expect(html).not.toContain('data-now-row="pq"');
  });
});
