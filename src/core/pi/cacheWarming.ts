import { isCustomApiProvider } from "@shared/customApi";

/**
 * Pi's cache warming setting for a session on `provider`: Pi's own default
 * for every provider but a custom connection, whose caching is the person's
 * own choice. GitHub Copilot keeps warming: on a plan billed by tokens a warm
 * costs less than reading the conversation again, and on an older plan that
 * counts premium requests a warm may spend one, which was judged worth it.
 * Every warm that goes through is on the usage ledger (docs/usage.md, "What a
 * request was").
 */
export function cacheWarmingSetting(provider: string | undefined): { cacheWarming?: "off" } {
  return provider !== undefined && isCustomApiProvider(provider) ? { cacheWarming: "off" } : {};
}
