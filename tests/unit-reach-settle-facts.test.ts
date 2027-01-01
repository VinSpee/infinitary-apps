import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the tests
// and journeys of a merge card's facts before settleCardFacts.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/orchestrator/";
const OWNERS = [
  "settleBatchCheck.ts",
  "settleFollowups.ts",
  "settleProjectFiles.ts",
  "settleReviewState.ts",
];
/** Drive the facts themselves, or a card that shows them. */
const READERS = [
  `${DIR}cardService.settleFacts.test.ts`,
  `${DIR}settleCardFacts.localMerge.test.ts`,
  `${DIR}settleCardFacts.neverRan.test.ts`,
  `${DIR}settleCardFacts.owners.test.ts`,
  `${DIR}settleCardFacts.test.ts`,
  `${DIR}settleCardFacts.theirs.test.ts`,
];
// Empty for the reason docs/testing/import-only-pins.md gives.
const noReads = ledgerFromReports([], undefined, () => true, unitFiles(root));

const specs = readdirSync(resolve(root, "tests/e2e"))
  .filter((file) => file.endsWith(".spec.ts"))
  .map((file) => `tests/e2e/${file}`);
const texts = new Map<string, string | undefined>();
const read = (file: string) => {
  if (!texts.has(file)) {
    const path = resolve(root, file);
    texts.set(file, existsSync(path) ? readFileSync(path, "utf8") : undefined);
  }
  return texts.get(file);
};
const journeys = (file: string) => [
  ...requested(select({ changed: [`${DIR}${file}`], sourceDiff: "", specs, read })).keys(),
];

describe("the tests of a merge card's facts", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root, "", noReads)).toEqual(READERS);
  });

  it("add the filed work's own test for a change to its rows", () => {
    const own = [`${DIR}settleFollowups.test.ts`];
    expect(directUnitReach([`${DIR}settleFollowups.ts`], own, root, "", noReads)).toEqual(own);
    expect(directUnitReach([`${DIR}settleBatchCheck.ts`], own, root, "", noReads)).toEqual([]);
  });
});

describe("the journeys of a merge card's facts", () => {
  const facts = journeys("settleCardFacts.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    expect(facts).toContain("tests/e2e/check-list-card.spec.ts");
    expect(journeys(owner)).toEqual(expect.arrayContaining(facts));
  });
});
