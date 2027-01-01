import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the project
// registry's tests and journeys before adding a project left repoRegistry.ts still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/workspace/";
/** Add projects through the registry itself. */
const READERS = [
  `${DIR}firstCommitSigning.bounded.test.ts`,
  `${DIR}projectAddress.bounded.test.ts`,
  `${DIR}repoRegistry.addBack.test.ts`,
  `${DIR}repoRegistry.folderElsewhere.test.ts`,
  `${DIR}repoRegistry.test.ts`,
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

describe("the project registry's tests", () => {
  it.each(["repoSetup.ts", "folderArrivals.ts"])("stay selected for a change to %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root, "", noReads)).toEqual(READERS);
  });
});

describe("the project registry's journeys", () => {
  it("stay requested for a change to adding a project", () => {
    const registry = journeys("repoRegistry.ts");
    expect(registry).toContain("tests/e2e/project-setup-card.spec.ts");
    expect(journeys("repoSetup.ts")).toEqual(expect.arrayContaining(registry));
  });

  it.each(["clone.ts", "firstCommit.ts", "folderArrivals.ts", "heldReads.ts"])(
    "stay requested for a change to %s, which adding a project reads",
    (module) => {
      expect(journeys(module)).toEqual(
        expect.arrayContaining([
          "tests/e2e/batch-panel-restart.spec.ts",
          "tests/e2e/batch-start-from-fit.spec.ts",
          "tests/e2e/project-folder-follow.spec.ts",
        ]),
      );
    },
  );
});
