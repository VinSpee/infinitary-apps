import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing/reviewed-publication-reach.md: a split loses no test, so a change that selected the
// cases of a reviewed publication while changePublication.test.ts held them still selects them.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/orchestrator/";
const OPENING = `${DIR}changePublication.test.ts`;
const REVIEWED = `${DIR}changePublication.reviewed.test.ts`;
// Empty for the reason docs/testing/import-only-pins.md gives.
const noReads = ledgerFromReports([], undefined, () => true, unitFiles(root));

describe("the publication tests a change selects", () => {
  it.each([
    [`${DIR}changePublication.ts`, REVIEWED],
    // What the publication imports: a prerequisite's approval and its draft marked ready.
    ["src/core/tasks/liveValidation.ts", REVIEWED],
    [`${DIR}draftReadiness.ts`, REVIEWED],
    // What its context imports: the approval a moved version waits on.
    [`${DIR}mergeAuthorization.ts`, REVIEWED],
    ["src/shared/batchBranchName.ts", REVIEWED],
    ["src/shared/checkSnapshot.ts", REVIEWED],
    ["src/shared/i18n/current.ts", REVIEWED],
    ["tests/helpers/scratchDirs.ts", REVIEWED],
    ["src/core/workspace/workspaceRefs.ts", OPENING],
  ])("a change to %s selects %s", (changed, test) => {
    expect(directUnitReach([changed], [test], root, "", noReads)).toEqual([test]);
  });
});
