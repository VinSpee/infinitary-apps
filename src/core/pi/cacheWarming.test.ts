import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { COPILOT_PROVIDER_ID } from "@shared/providers";
import { expect, it } from "vitest";
import { cacheWarmingSetting } from "./cacheWarming";

it("keeps Pi's cache warming on for GitHub Copilot and every provider but a custom connection", () => {
  const mode = (provider: string | undefined) =>
    SettingsManager.inMemory(cacheWarmingSetting(provider)).getCacheWarmingMode();
  expect(mode(COPILOT_PROVIDER_ID)).toBe("idle");
  expect(mode("anthropic")).toBe("idle");
  expect(mode(undefined)).toBe("idle");
  expect(mode("fm-custom-0123456789abcdef")).toBe("off");
});
