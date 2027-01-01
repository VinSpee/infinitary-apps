import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type DraftRun, DraftRuns } from "./draftRuns";

// Intent: outside issue #3747's "What a fix must hold": the wait "survives a restart", and a merge
// rests on what was kept. When it waits is `checkReads.draftReady.bounded.test.ts`'s.

const VERSION = "github.com/repos/octo/meter#42 8dfa51b3d36a02be894955b0a33b802474155655";
const READY: DraftRun = {
  runs: [30433642, 30433643],
  ready: {
    at: Date.parse("2026-12-30T18:00:00Z"),
    starts: [
      {
        path: ".github/workflows/ci.yml",
        event: "pull_request",
        name: "ci",
        late: false,
        leftOut: false,
        skipped: true,
      },
    ],
  },
};

describe("the runs a pull request version had as a draft", () => {
  const file = () => join(scratchDir("fm-draft-runs-"), "forges", "draft-runs.json");

  it("are the same after the app starts again", async () => {
    const at = file();
    await new DraftRuns(at).keep(VERSION, READY);
    expect(await new DraftRuns(at).of(VERSION)).toEqual(READY);
  });

  it("are refused where the file cannot be written, and written by the next try once it can", async () => {
    const at = file();
    const kept = new DraftRuns(at);
    // A plain file stands where its folder belongs.
    mkdirSync(dirname(dirname(at)), { recursive: true });
    writeFileSync(dirname(at), "");
    await expect(kept.keep(VERSION, READY)).rejects.toThrow();
    await expect(kept.keep(VERSION, READY)).rejects.toThrow();
    rmSync(dirname(at));
    await kept.keep(VERSION, READY);
    expect(await new DraftRuns(at).of(VERSION)).toEqual(READY);
  });

  it("keep every version kept at the same moment", async () => {
    const at = file();
    const kept = new DraftRuns(at);
    const versions = ["#42 8dfa51b", "#43 60d9c1e", "#44 2f4c77a"];
    await Promise.all(versions.map((version) => kept.keep(version, READY)));
    const later = new DraftRuns(at);
    for (const version of versions) expect(await later.of(version)).toEqual(READY);
  });

  it("are none for an entry that is not one, and for a file cut short", async () => {
    const at = file();
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, JSON.stringify({ [VERSION]: { runs: "all" }, other: { runs: [7] } }));
    expect(await new DraftRuns(at).of(VERSION)).toBeUndefined();
    expect(await new DraftRuns(at).of("other")).toEqual({ runs: [7] });
    writeFileSync(at, `{"${VERSION}":{"runs":[3`);
    expect(await new DraftRuns(at).of(VERSION)).toBeUndefined();
  });
});
