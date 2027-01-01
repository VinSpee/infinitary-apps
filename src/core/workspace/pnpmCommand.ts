import { hostPlatform } from "../platform";
import { onSearchPathLater } from "../userBin";

/**
 * The words a dependency install starts pnpm with, as a search path offers
 * it: the person's own pnpm, else pnpm through corepack, which runs the
 * version the project's `package.json` names in `packageManager`. A Node
 * that ships corepack has no pnpm on the path until someone runs
 * `corepack enable`, so a newly installed Node leaves only corepack there.
 * Null when the path holds neither.
 *
 * The words are bare names, looked up again by the spawn itself on the
 * same path, so `taskpolicy` (`../utilityQos.ts`) and Windows find the
 * program as they always did.
 */
export async function pnpmCommand(
  env: NodeJS.ProcessEnv,
  platform: string = hostPlatform(),
): Promise<PnpmCommand | null> {
  if (await onSearchPathLater("pnpm", env, platform)) return ["pnpm"];
  if (await onSearchPathLater("corepack", env, platform)) return ["corepack", "pnpm"];
  return null;
}

/** A program and the words it starts pnpm with, before pnpm's own arguments. */
export type PnpmCommand = readonly [program: string, ...words: string[]];

/** Why an install did not start, when the search path holds no pnpm and no corepack. */
// i18n-exempt: a failure reason in the tool's own words, in the place pnpm's own error lines fill (installText.ts)
export const PNPM_NOT_FOUND = "pnpm not found";

/**
 * The first two are what CI=true turned off in pnpm, by name: with no
 * terminal it fails rather than replace a node_modules laid out another way,
 * and packages linked from a folder outside the copy would stop the next
 * task's install (`linkOutOf`). The third is `PNPM_WHOLE_INSTALL`'s, for 11.
 */
export const PNPM_UNATTENDED = [
  "--config.confirm-modules-purge=false",
  "--config.enable-global-virtual-store=false",
  "--config.optimistic-repeat-install=false",
];

/**
 * Makes every attempt a whole install that runs the project's own scripts.
 * pnpm 11 and 12 otherwise find nothing to do in a kept node_modules and run
 * none, and what those scripts made outside it, Git hooks among it, went with
 * the closed task (#2875); 12 also takes an offline attempt whose script
 * failed for a finished one. The second setting is there because the first
 * does nothing for 12 in a project that turned on pnpm's shared package folder.
 * 12's command line ignores both without a word, so they go in the environment.
 * Deleting pnpm's own records does the same but loses what only they hold, such
 * as the dependency builds it blocked.
 */
export const PNPM_WHOLE_INSTALL = {
  PNPM_CONFIG_MODULES_CACHE_MAX_AGE: "0",
  PNPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE: "false",
};
