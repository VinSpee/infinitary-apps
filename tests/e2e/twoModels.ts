import { join } from "node:path";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import type { LaunchOptions } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { seedQuotaFixture } from "./quotaFixtures";
import { starterFor } from "./starters";

/**
 * One xAI key and two of its models the quota reading offers, so started work
 * can switch from one to the other.
 *
 * @journey-area src/core/orchestrator/switchOptions.ts
 */

const GROK = starterFor("xai", "medium");
// A second model the stand-in catalog below offers beside the starter.
const HEAVY = `${GROK}-heavy`;
/** The model work starts on, and the other one, by key and by name. */
export const RUNNING = { key: `xai/${GROK}`, name: "Mock Grok" };
export const PICK = { key: `xai/${HEAVY}`, name: "Mock Grok Heavy" };

/** Saves the key and the quota reading in `userDataDir`, and answers what a launch on it needs. */
export function seedTwoModels(userDataDir: string): Pick<
  LaunchOptions,
  "userDataDir" | "withMockProvider" | "modelsJson"
> & {
  env: Record<string, string>;
} {
  process.env.PI_OFFLINE = "1";
  seedAccountStore(userDataDir, "xai", "acct_crew");
  seedAccountAuth(userDataDir, "xai", "acct_crew", {
    xai: { type: "api_key", key: "disposable-key" },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: "acct_crew",
      providerId: "xai",
      kind: "api_key",
      label: "Crew",
      enabled: true,
      createdAt: 1,
    },
  ]);
  const quota = join(userDataDir, "quota");
  const generatedAt = new Date().toISOString();
  seedQuotaFixture(
    quota,
    { generatedAt, providers: [] },
    {
      generatedAt,
      models: [
        { provider: "grok", id: GROK, label: RUNNING.name, effectivePercentRemaining: 80 },
        { provider: "grok", id: HEAVY, label: PICK.name, effectivePercentRemaining: 80 },
      ],
    },
  );
  return {
    userDataDir,
    withMockProvider: true,
    modelsJson: (port) => {
      const config = JSON.parse(mockModelsJson(port));
      config.providers.xai = {
        ...config.providers[MOCK_PROVIDER_ID],
        models: [
          { id: GROK, name: RUNNING.name, input: ["text", "image"] },
          { id: HEAVY, name: PICK.name, input: ["text", "image"] },
        ],
      };
      return JSON.stringify(config);
    },
    env: { INFINITARY_QUOTA_FIXTURE_DIR: quota },
  };
}
