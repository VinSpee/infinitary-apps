import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NO_POLICY } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import { handWatches } from "../../../tests/helpers/handWatches";
import { joined } from "../../../tests/helpers/helperSignIns";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

// The approved enterprise controls plan (docs/managed-policy.md, "On every
// computer"): a computer that runs work says its administrator's policy to
// its home when it reaches it and on every change, so the home reads each
// computer's policy through the computer port. Here a real helper says it
// over the real connection to a home's own dispatcher.

describe("a computer that runs work tells its home its policy", () => {
  it("on reaching the home, at once on a change, and again after the home restarts", async () => {
    const policyDir = scratchDir("infinitary-helper-policy-");
    writeFileSync(join(policyDir, "managed-policy.json"), '{"disableBrowser": true}');
    vi.stubEnv("INFINITARY_MANAGED_POLICY_DIR", policyDir);
    const watches = handWatches();
    const world = await joined();
    const heard = () => world.policies().of(world.deviceId)?.effective ?? null;

    await expect.poll(heard).toEqual({
      ...NO_POLICY,
      disableBrowser: true,
      disableRemoteAccess: false,
    });

    writeFileSync(join(policyDir, "managed-policy.json"), '{"disableBrowser": false}');
    await watches.tell(policyDir, "managed-policy.json");
    await expect.poll(heard).toEqual(NO_POLICY);
    const dropIn = join(policyDir, "managed-policy.d");
    mkdirSync(dropIn);
    writeFileSync(join(dropIn, "20-browser.json"), '{"disableBrowser": true}');
    await watches.tell(policyDir, "managed-policy.d");
    await expect.poll(heard).toEqual({ ...NO_POLICY, disableBrowser: true });

    // A home that restarted starts with nothing heard; the computer says it whole on reaching it
    // again, which may be before the restart returns here.
    const before = world.policies();
    await world.restartHome();
    expect(world.policies()).not.toBe(before);
    await expect.poll(heard).toEqual({ ...NO_POLICY, disableBrowser: true });

    writeFileSync(join(dropIn, "20-remote.json"), '{"disableRemoteAccess": true}');
    await watches.tell(dropIn, "20-remote.json");
    await expect.poll(() => world.work.inReach(world.deviceId)).toBe(false);
    expect(heard()).toEqual({ ...NO_POLICY, disableBrowser: true });
  }, 20_000);
});
