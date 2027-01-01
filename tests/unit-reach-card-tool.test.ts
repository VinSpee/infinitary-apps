import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// card tool's tests and journeys before cardTool.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/pi/";
const OWNERS = ["cardEffects.ts", "cardParamWords.ts", "emittedCard.ts", "mergeCardFacts.ts"];
/** Drive the tool itself, or a caller of what it answers. */
const READERS = [
  "src/core/orchestrator/cardActions.browser.test.ts",
  "src/core/orchestrator/crewmateCards.emit.test.ts",
  `${DIR}cardTool.actionFields.bounded.test.ts`,
  `${DIR}cardTool.test.ts`,
  "tests/crewmate-fixed-context.test.ts",
].sort();
/** What imports alone select, whatever the committed read ledger holds (docs/testing/import-only-pins.md). */
const noReads = ledgerFromReports([], undefined, () => true, READERS);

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

describe("the card tool's tests", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root, "", noReads)).toEqual(READERS);
  });
});

describe("the card tool's journeys", () => {
  const tool = journeys("cardTool.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    expect(tool).toContain("tests/e2e/task-browser-handoff.spec.ts");
    expect(journeys(owner)).toEqual(expect.arrayContaining(tool));
  });
});
