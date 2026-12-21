import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { FreezeIncident, FreezeLine } from "./freezeRecorder";
import { FreezeTally } from "./freezeTally";

// INF-3044, the captain's ask: "i want the "once per version" alert to cover
// all freezses that happened from that app version". Their chosen plan: one
// summary when the app first starts on the next version, covering every
// stall of the old one, with every location by its count and time, most
// time first.

const OLD = "0.6.3-alpha.280";
const NEXT = "0.6.3-alpha.281";
const build = (version: string) => ({
  computer: "a Mac",
  version,
  commit: "c1e941529438207bf1cca34c437df3c2e9d80477",
  mutable: false,
});

/** INF-2971's audit of alpha.280: its two busiest call paths and the rest. */
const FEED = [
  { name: "listFeed", file: "index.js", line: 52_310, column: 11 },
  { name: "recentFeed", file: "index.js", line: 61_022, column: 7 },
];
const TASK_NAME = [{ name: "resolveKey", file: "index.js", line: 40_118, column: 5 }];
const OTHER = [{ name: "drainWakes", file: "index.js", line: 41_510, column: 9 }];

function stall(index: number, frames: FreezeLine["frames"], wallMs: number): FreezeLine {
  return {
    incidentId: `fz-${index}`,
    status: "completed",
    at: new Date(Date.parse("2026-11-07T08:00:00.000Z") + index * 20_000).toISOString(),
    build: build(OLD),
    wallMs,
    cpuMs: wallMs - 10,
    frames,
    ...(index % 50 === 0 ? { uncertain: "waited" as const } : {}),
  };
}

describe("the per-version freeze tally", () => {
  it("summarizes all of a version's stalls over its runs once, when the next version first starts", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-"), "freeze-tally.json");
    // Two runs of the old version, 600 stalls between them: more than the
    // 500-line record keeps.
    let index = 0;
    for (const run of [300, 300]) {
      const tally = new FreezeTally(path, OLD, build(OLD));
      tally.startRun();
      tally.ran(3 * 60 * 60_000);
      for (let n = 0; n < run; n += 1, index += 1) {
        const frames = index % 3 === 0 ? FEED : index % 3 === 1 ? TASK_NAME : OTHER;
        tally.add(stall(index, frames, frames === FEED ? 180 : frames === TASK_NAME ? 120 : 60));
      }
      tally.stop();
    }

    // The next version's first start: a force-quit stall the old version
    // left unfinished is recovered first and still counts for it.
    const next = new FreezeTally(path, NEXT, build(NEXT));
    next.startRun();
    const unfinished: FreezeIncident = {
      incidentId: "fz-force-quit",
      status: "interrupted",
      at: "2026-11-07T14:00:00.000Z",
      interruptedAt: "2026-11-07T14:05:00.000Z",
      build: build(OLD),
    };
    next.add(unfinished);
    const summaries = await next.takeEarlier();
    next.stop();
    expect(summaries).toHaveLength(1);
    const [summary] = summaries;
    if (!summary) throw new Error("no summary");
    expect(summary).toMatchObject({
      version: OLD,
      build: build(OLD),
      runs: 2,
      runningMs: 6 * 60 * 60_000,
      stalls: 600,
      stallMs: 200 * (180 + 120 + 60),
      interrupted: 1,
      example: { incidentId: "fz-0", wallMs: 180 },
    });
    expect(summary.locations.reduce((sum, location) => sum + location.stalls, 0)).toBe(600);
    expect(summary.locations.map((location) => location.frames)).toEqual([FEED, TASK_NAME, OTHER]);
    expect(summary.locations[0]).toMatchObject({
      stalls: 200,
      stallMs: 200 * 180,
      cpuMs: 200 * 170,
      longestMs: 180,
      firstAt: "2026-11-07T08:00:00.000Z",
      waited: 4,
      late: 0,
    });

    const again = new FreezeTally(path, NEXT, build(NEXT));
    again.startRun();
    expect(await again.takeEarlier()).toEqual([]);
    again.stop();
  });

  it("keeps the current version's stalls across its own restarts", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-same-"), "freeze-tally.json");
    const first = new FreezeTally(path, OLD, build(OLD));
    first.startRun();
    first.add(stall(0, FEED, 180));
    first.stop();
    const second = new FreezeTally(path, OLD, build(OLD));
    second.startRun();
    expect(await second.takeEarlier()).toEqual([]);
    second.add(stall(1, FEED, 200));
    second.stop();
    const next = new FreezeTally(path, NEXT);
    const [summary] = await next.takeEarlier();
    next.stop();
    expect(summary).toMatchObject({ runs: 2, stalls: 2, stallMs: 380 });
    expect(summary?.locations).toHaveLength(1);
  });

  it("answers nothing for a version that ran without a stall", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-quiet-"), "freeze-tally.json");
    const quiet = new FreezeTally(path, OLD, build(OLD));
    quiet.startRun();
    quiet.stop();
    const next = new FreezeTally(path, NEXT);
    expect(await next.takeEarlier()).toEqual([]);
    next.stop();
  });

  // INF-14038, the captain's pick: alpha.202's stalls with no JavaScript
  // frames held 25.5 s, and the tally could not say how much of it was
  // garbage collection. Each location sums its stalls' collection time.
  it("sums each location's garbage collection time from its stalls' collections", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-gc-"), "freeze-tally.json");
    const tally = new FreezeTally(path, OLD, build(OLD));
    tally.startRun();
    tally.add({ ...stall(1, [], 412), gc: { ms: 96, fullMs: 88, count: 3 } });
    tally.add({ ...stall(2, [], 301), gc: { ms: 41, fullMs: 0, count: 2 } });
    tally.add(stall(3, [], 260));
    tally.add(stall(4, FEED, 180));
    tally.stop();
    const next = new FreezeTally(path, NEXT);
    const [summary] = await next.takeEarlier();
    next.stop();
    expect(summary?.locations).toMatchObject([
      { frames: [], stalls: 3, stallMs: 973, gcMs: 137 },
      { frames: FEED, stalls: 1, stallMs: 180, gcMs: 0 },
    ]);
  });

  it("leaves the collection time absent on a location kept before it was counted", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-gc-old-"), "freeze-tally.json");
    writeFileSync(
      path,
      JSON.stringify({
        versions: [
          {
            version: OLD,
            runs: 1,
            runningMs: 60_000,
            stalls: 1,
            stallMs: 412,
            cpuMs: 402,
            interrupted: 0,
            locations: [
              {
                frames: [],
                stalls: 1,
                stallMs: 412,
                cpuMs: 402,
                longestMs: 412,
                firstAt: "2026-11-07T08:00:20.000Z",
                lastAt: "2026-11-07T08:00:20.000Z",
                waited: 0,
                late: 0,
              },
            ],
            example: stall(1, [], 412),
          },
        ],
      }),
    );
    const tally = new FreezeTally(path, OLD, build(OLD));
    tally.startRun();
    tally.add({ ...stall(2, [], 301), gc: { ms: 41, fullMs: 0, count: 2 } });
    tally.stop();
    const next = new FreezeTally(path, NEXT);
    const [summary] = await next.takeEarlier();
    next.stop();
    expect(summary?.locations).toHaveLength(1);
    expect(summary?.locations[0]).toMatchObject({ stalls: 2, stallMs: 713 });
    expect(summary?.locations[0]).not.toHaveProperty("gcMs");
  });

  // INF-10: alpha.221's longest stall, 62 s with 26 ms of processor time,
  // could not be diagnosed once alpha.244 started. Its summary named only
  // its times, and taking the version out dropped its paging, waits and step.
  it("keeps each ended version's counts and longest stall whole after its summary is taken", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-ended-"), "freeze-tally.json");
    const longest: FreezeLine = {
      ...stall(
        7,
        [{ name: "onStreamRead", file: "stream_base_commons", line: 171, column: 22 }],
        62_195,
      ),
      cpuMs: 26,
      uncertain: "waited",
      captureRequestedAt: "2026-11-07T08:02:20.053Z",
      capturedAt: "2026-11-07T08:03:22.166Z",
      step: { unsettled: ["project-files"] },
      scheduling: {
        loadAvg: [184.2, 120.5, 98.1],
        priority: 37,
        qos: "user-initiated",
        cpuShare: 0.0004,
      },
      paging: {
        majorFaults: 0,
        minorFaults: 412,
        rssBeforeBytes: 940_000_000,
        rssAfterBytes: 941_000_000,
      },
      waits: { fileReads: 0, voluntarySwitches: 3 },
    };
    const old = new FreezeTally(path, OLD, build(OLD));
    old.startRun();
    old.ran(60 * 60_000);
    old.add(stall(1, FEED, 180));
    old.add(longest);
    old.stop();

    const next = new FreezeTally(path, NEXT, build(NEXT));
    next.startRun();
    const [summary] = await next.takeEarlier();
    next.add({ ...stall(9, FEED, 120), build: build(NEXT) });
    next.stop();
    expect(summary?.example).toEqual(longest);

    const { ended } = JSON.parse(readFileSync(path, "utf8"));
    expect(ended).toEqual([
      expect.objectContaining({
        version: OLD,
        build: build(OLD),
        runs: 1,
        runningMs: 60 * 60_000,
        stalls: 2,
        stallMs: 180 + 62_195,
        example: longest,
      }),
    ]);
    expect(ended[0]).not.toHaveProperty("locations");
  });

  it("keeps only the newest ended versions, the newest first", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-ended-bound-"), "freeze-tally.json");
    const versions = Array.from({ length: 12 }, (_, n) => `0.6.3-alpha.${300 + n}`);
    for (const [n, version] of versions.entries()) {
      const tally = new FreezeTally(path, version, build(version));
      tally.startRun();
      await tally.takeEarlier();
      tally.add({ ...stall(n, FEED, 100 + n), build: build(version) });
      tally.stop();
    }
    const last = new FreezeTally(path, "0.6.3-alpha.400");
    await last.takeEarlier();
    last.stop();

    const { ended } = JSON.parse(readFileSync(path, "utf8"));
    expect(ended.map((one: { version: string }) => one.version)).toEqual(
      versions.slice(2).reverse(),
    );
  });

  // INF-10149, the captain's pick: written whole on the main thread every
  // minute, alpha.131's 8 MB tally held it up to 120 ms on an efficiency core.
  it("leaves the main thread out of writing the tally: its own thread writes each minute's whole file", () => {
    const path = join(scratchDir("infinitary-freeze-tally-thread-"), "freeze-tally.json");
    const serialized = vi.spyOn(JSON, "stringify");
    try {
      const tally = new FreezeTally(path, OLD, build(OLD));
      tally.startRun();
      tally.ran(60_000);
      tally.add(stall(0, FEED, 180));
      tally.flush();
      tally.stop();
      expect(
        serialized.mock.calls.filter(
          ([value]) => typeof value === "object" && value !== null && "versions" in value,
        ),
      ).toEqual([]);
    } finally {
      serialized.mockRestore();
    }
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      versions: [{ version: OLD, runs: 1, runningMs: 60_000, stalls: 1, stallMs: 180 }],
    });
  });
});
