import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// command table's tests and journeys while one file held every command still does.
const root = resolve(import.meta.dirname, "..");
// docs/testing/import-only-pins.md: the committed ledger would change the answer as tests read more.
const noReads = ledgerFromReports([], undefined, () => true, unitFiles(root));
const TABLE = "src/shared/keyboardCommands.ts";
const PARTS = ["src/shared/keyboardCardCommands.ts", "src/shared/keyboardMessageCommands.ts"];
/** Read the table's commands. */
const READERS = [
  "src/core/call/calls.test.ts",
  "src/renderer/src/app/commandRows.test.ts",
  "src/renderer/src/call/voiceMove.test.ts",
  "src/renderer/src/settings/keyboardLayers.test.ts",
  "src/shared/keyboard.test.ts",
];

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
  ...requested(select({ changed: [file], sourceDiff: "", specs, read })).keys(),
];

describe("the command table's tests", () => {
  it.each(PARTS)("stay selected for a change to its part %s", (part) => {
    expect(directUnitReach([part], READERS, root, "", noReads)).toEqual(READERS);
  });
});

describe("the command table's journeys", () => {
  const table = journeys(TABLE);

  it.each(PARTS)("stay requested for a change to its part %s", (part) => {
    expect(table).toContain("tests/e2e/keyboard-settings.spec.ts");
    expect(journeys(part)).toEqual(expect.arrayContaining(table));
  });
});
