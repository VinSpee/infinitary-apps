import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requested, select } from "../scripts/affected-journeys.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change that selected the
// account vault's tests and journeys before accountVault.ts split along its owners still does.
const root = resolve(import.meta.dirname, "..");
const DIR = "src/core/pi/";
const OWNERS = ["accountVaultCutOffs.ts", "accountVaultModelPool.ts", "accountVaultSettings.ts"];
/** Drive the vault itself, or a caller of what it answers. */
const READERS = [
  "src/core/accounts/claudeAccounts.test.ts",
  "src/core/accounts/openCodeGoCredits.bounded.test.ts",
  "src/core/placed/placedCutOff.test.ts",
  "src/core/quota/allowanceReader.property.test.ts",
  "tests/account-eval.test.ts",
  `${DIR}accountVault.comingSoon.test.ts`,
  `${DIR}accountVault.cutOff.test.ts`,
  `${DIR}accountVault.learnedCredits.test.ts`,
  `${DIR}accountVault.owners.test.ts`,
  `${DIR}accountVault.test.ts`,
  `${DIR}openRouterRefusal.test.ts`,
].sort();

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

describe("the account vault's tests", () => {
  it.each(OWNERS)("stay selected for a change to its owner %s", (owner) => {
    expect(directUnitReach([`${DIR}${owner}`], READERS, root)).toEqual(READERS);
  });
});

describe("the account vault's journeys", () => {
  const vault = journeys("accountVault.ts");

  it.each(OWNERS)("stay requested for a change to its owner %s", (owner) => {
    // One the fixtures ask for, and one only the row of FALLBACKS does.
    expect(vault).toEqual(
      expect.arrayContaining(["tests/e2e/answer-task.spec.ts", "tests/e2e/device-setup.spec.ts"]),
    );
    expect(journeys(owner)).toEqual(expect.arrayContaining(vault));
  });
});
