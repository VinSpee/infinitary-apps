import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// core dispatcher's tests and journeys before dispatcher.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/dispatcher/";
const OWNERS = [
  "deviceSignInHandlers.ts",
  "modelHandlers.ts",
  "presenceHandlers.ts",
  "repoHandlers.ts",
  "retentionHandlers.ts",
  "signInPrompts.ts",
];
/** Ask the owners through the dispatcher, most of them through a whole core. */
const READERS = [
  "src/core/core.connection.test.ts",
  "src/core/core.projectAccountChoices.integration.test.ts",
  "src/core/core.projects.test.ts",
  "src/core/core.settings.test.ts",
  "src/core/dispatcher.owners.test.ts",
  "src/core/dispatcher.placement.test.ts",
  `${DIR}signInActions.test.ts`,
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

describe("the core dispatcher's tests", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root)).toEqual(READERS);
  });
});

describe("the core dispatcher's journeys", () => {
  const dispatcher = journeys("src/core/dispatcher.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    expect(dispatcher).toContain("tests/e2e/run-work.spec.ts");
    expect(journeys(`${DIR}${owner}`)).toEqual(expect.arrayContaining(dispatcher));
  });
});
