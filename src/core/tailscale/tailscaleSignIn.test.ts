import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleStatus } from "@shared/tailscale";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_OWED,
  CONTROL_REFUSED,
  NO_LINK_YET,
  WITH_LINK,
} from "../../../tests/fixtures/tailscale-status/needsLoginLines";
import { writeTailscaleStandIn } from "../../../tests/helpers/tailscaleStandIn";
import { TailscaleService } from "./tailscaleService";

/**
 * Outside issue #2113: with Tailscale's control service out of reach, built-in
 * Tailscale waits for sign-in with no link. The service carries what Tailscale
 * said of why from the helper's real status lines, so Settings -> Devices says
 * the sign-in service was not reached, and its Try again turns it on again.
 */
describe("built-in Tailscale sign-in with no link", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function serviceReplaying(lines: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "inf-ts-sign-in-"));
    dirs.push(dir);
    const pidFile = join(dir, "helper.pid");
    let on = false;
    const svc = new TailscaleService({
      userDataDir: join(dir, "userdata"),
      binaryPath: writeTailscaleStandIn(dir, { statusLines: lines, pidFile }),
      listenPort: 0,
      computerName: () => "Lab PC",
      readEnabled: () => on,
      writeEnabled: (enabled) => {
        on = enabled;
      },
    });
    const seen: TailscaleStatus[] = [];
    svc.subscribe((status) => seen.push(status));
    return { svc, seen, helperPid: () => readFileSync(pidFile, "utf8") };
  }

  it("carries Tailscale's login error while no link came, and drops it once a line brings the link", async () => {
    const { svc, seen } = serviceReplaying([NO_LINK_YET, CONTROL_REFUSED, WITH_LINK]);
    await svc.setEnabled(true);
    await expect.poll(() => svc.status().authUrl).toBe(JSON.parse(WITH_LINK).authUrl);

    const signIn = seen
      .filter((status) => status.state === "needs-login")
      .map(({ authUrl, error }) => ({ authUrl, error }));
    expect(signIn).toEqual([
      { authUrl: undefined, error: undefined },
      { authUrl: undefined, error: JSON.parse(CONTROL_REFUSED).loginError },
      { authUrl: JSON.parse(WITH_LINK).authUrl, error: undefined },
    ]);
    await svc.close();
  });

  it("names no page once signed in to a network that has yet to approve this computer", async () => {
    const { svc, seen } = serviceReplaying([WITH_LINK, APPROVAL_OWED]);
    await svc.setEnabled(true);
    await expect.poll(() => seen.some((status) => status.authUrl !== undefined)).toBe(true);
    await expect.poll(() => svc.status().state).toBe("starting");
    expect(JSON.parse(APPROVAL_OWED).authUrl).toBe(JSON.parse(WITH_LINK).authUrl);
    expect(svc.status().authUrl).toBeUndefined();
    await svc.close();
  });

  it("turned on again while the sign-in service was not reached, it starts the helper over", async () => {
    const { svc, seen, helperPid } = serviceReplaying([CONTROL_REFUSED]);
    await svc.setEnabled(true);
    await expect.poll(() => svc.status().error).toBe(JSON.parse(CONTROL_REFUSED).loginError);
    const first = helperPid();
    const before = seen.length;

    await svc.setEnabled(true);
    await expect.poll(() => svc.status().error).toBe(JSON.parse(CONTROL_REFUSED).loginError);
    expect(helperPid()).not.toBe(first);
    expect(seen.slice(before).map(({ state, error }) => ({ state, error }))).toEqual([
      { state: "starting", error: undefined },
      { state: "needs-login", error: JSON.parse(CONTROL_REFUSED).loginError },
    ]);
    await svc.close();
  });
});
