import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { drawSmokeTasks, type SweepTable } from "../scripts/bench/smoke.ts";

/**
 * The whole-app smoke's tasks: "8 fixed-seed DeepSWE tasks across languages" (INF-9707's Layer 4),
 * drawn by a committed command so every smoke round runs the same eight (INF-13665). The draw reads
 * the committed empty-patch sweep of the pinned pool.
 */

const table = JSON.parse(
  readFileSync(new URL("../scripts/bench/data/empty-patch-sweep.json", import.meta.url), "utf8"),
) as SweepTable;

describe("the whole-app smoke's tasks", () => {
  it("are the same eight every round: one per language, then one more for the three largest", () => {
    // Pinned because each round's pairs are read beside the last round's on the same tasks.
    expect(drawSmokeTasks(table)).toEqual([
      { task: "koota-composite-trait-aspects", language: "typescript" },
      { task: "tengo-callable-instance-isolation", language: "go" },
      { task: "bandit-incremental-cache-control", language: "python" },
      { task: "testem-per-launcher-reports", language: "javascript" },
      { task: "pest-character-class-coalescing", language: "rust" },
      { task: "vitest-duration-sharding", language: "typescript" },
      { task: "helm-unified-manifest-stream", language: "go" },
      { task: "httpx-streaming-json-iteration", language: "python" },
    ]);
  });

  it("never include a task whose grade cannot tell work from no work", () => {
    const every = drawSmokeTasks(table, table.rows.length).map((drawn) => drawn.task);
    // 113 tasks, less the two whose pass-to-pass suite never ran on the empty patch.
    expect(every).toHaveLength(111);
    for (const task of table.suiteDidNotRun) expect(every).not.toContain(task);
  });
});
