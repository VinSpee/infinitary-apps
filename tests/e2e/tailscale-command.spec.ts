import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimLink } from "@core/devices/dial";
import { expect, test } from "@playwright/test";
import { linkAddresses, parsePairingLink } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { phoneCodeModules } from "@shared/phoneCode";
import electronPath from "electron";
import { LINK_WORDS, terminalCode } from "../../src/main/linkCommand";
import { RUN_WORDS } from "../../src/main/runCommand";
import { TAILSCALE_USAGE } from "../../src/main/tailscaleCommand";
import { claimedPort } from "../helpers/claimedPort";
import { connectClient } from "../helpers/connectionClient";
import { scratchDir } from "../helpers/scratchDirs";
import { writeTailscaleStandIn } from "../helpers/tailscaleStandIn";
import { builtAppDir, defaultClaudeStubDir, hermeticEnv } from "./launch";
import { writeMockClaudeClient } from "./mockClaudeClient";

/**
 * Promised result: someone at a server's terminal turns built-in Tailscale on
 * with `infinitary tailscale on`, signs in on the page it prints, and their
 * phone joins with `infinitary link --phone`'s code over the Tailscale
 * address; a policy that turned remote access off refuses it. Data: the real
 * built app started by a command in a disposable HOME and data folder, with a
 * stand-in for the Tailscale helper, whose peer listener carries the phone's
 * connection; no Tailscale account. Completion: each command's exit and
 * output, and the phone's own connection. Linux needs Xvfb for the run, not
 * for these commands.
 */
const PAGE = "https://login.tailscale.com/a/standin-auth";
const AT = "100.64.0.42";
const children: { child: ChildProcessWithoutNullStreams; exited: Promise<number | null> }[] = [];
test.afterEach(async () => {
  for (const { child, exited } of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});

async function environment(more: Record<string, string>) {
  const data = scratchDir("tailscale-command-data-");
  const {
    DISPLAY: _display,
    WAYLAND_DISPLAY: _wayland,
    // A person's own shell: one that carries a task's key is refused (src/main/tailscaleCommand.ts).
    INFINITARY_AXI_KEY: _key,
    FM3000_AXI_KEY: _olderKey,
    ...env
  } = hermeticEnv({
    userDataDir: data,
    homeDir: scratchDir("tailscale-command-home-"),
    loopbackPort: String(await claimedPort()),
  });
  return {
    ...env,
    INFINITARY_CLAUDE_CLI: writeMockClaudeClient(defaultClaudeStubDir(data)),
    ...more,
  };
}

function command(env: Record<string, string>, args: string[]) {
  const child = spawn(electronPath as unknown as string, [builtAppDir(), ...args], {
    env,
    cwd: scratchDir("tailscale-command-cwd-"),
  });
  let out = "";
  let error = "";
  child.stdout.on("data", (chunk) => {
    out += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    error += String(chunk);
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  children.push({ child, exited });
  /** Its output once it holds `line`, or its end. */
  const says = async (line: string) => {
    await expect
      .poll(() => (child.exitCode !== null ? `ended: ${error}` : out.includes(line)))
      .toBe(true);
    return out;
  };
  return { child, exited, says, out: () => out, error: () => error };
}

async function ran(env: Record<string, string>, args: string[], code: number) {
  const asked = command(env, args);
  expect(await asked.exited, `${asked.out()}${asked.error()}`).toBe(code);
  return { out: asked.out(), error: asked.error() };
}

const printedLink = (out: string) =>
  out.split("\n").find((line) => line.startsWith("infinitary://")) ?? "";

test("tailscale on puts a computer with no window on the network, and a phone joins over it with link --phone's code", async () => {
  const scratch = scratchDir("tailscale-command-stand-in-");
  const signedIn = join(scratch, "signed-in.flag");
  const peerListenFile = join(scratch, "peer-listen.txt");
  const env = await environment({
    INFINITARY_TAILSCALE_BIN: writeTailscaleStandIn(scratch, {
      initialState: "NeedsLogin",
      signInTriggerFile: signedIn,
      peerListenFile,
      tailscaleIPs: [AT],
      authUrl: PAGE,
    }),
  });
  expect((await ran(env, ["tailscale", "status"], 1)).error).toBe(
    `${LINK_WORDS.notRunning.join("\n")}\n`,
  );
  expect((await ran(env, ["tailscale", "up"], 2)).error).toContain(TAILSCALE_USAGE[0]);

  const running = command(env, ["run"]);
  await running.says(RUN_WORDS.started);
  expect((await ran(env, ["tailscale", "status"], 0)).out).toContain(m.tailscaleIsOff());

  // Before: the phone's code says a phone away cannot reach here, and what starts it at boot is missing.
  const before = (await ran(env, ["link", "--phone"], 0)).out;
  expect(before).toMatch(/ tailscale on\n/);
  expect(before).toMatch(/ start-at-boot\n/);
  expect(before.indexOf("tailscale on")).toBeLessThan(before.indexOf(printedLink(before)));

  // The page prints as a link and as its code, and the command waits for the sign-in.
  const on = command(env, ["tailscale", "on"]);
  const page = await on.says(m.tailscaleWaits());
  expect(page.split("\n")).toContain(PAGE);
  for (const line of terminalCode(phoneCodeModules(PAGE))) expect(page).toContain(line);
  expect(on.child.exitCode).toBeNull();
  expect((await ran(env, ["tailscale", "status"], 0)).out).toContain(m.tailscaleSignInLeft());
  writeFileSync(signedIn, "ok");
  expect(await on.exited, on.error()).toBe(0);
  expect(on.out()).toContain(m.tailscaleIsOn({ name: "infinitary-studio.tail1234.ts.net" }));

  // The phone scans the code, which now names the Tailscale address, joins there and connects.
  const phone = (await ran(env, ["link", "--phone"], 0)).out;
  expect(phone).not.toMatch(/ tailscale on\n/);
  const link = printedLink(phone);
  expect(linkAddresses(parsePairingLink(link)).some((at) => at.startsWith(`${AT}:`))).toBe(true);
  await expect.poll(() => existsSync(peerListenFile)).toBe(true);
  const peer = readFileSync(peerListenFile, "utf8").trim();
  const grant = await claimLink(
    link,
    { kind: "mac", name: "Test iPhone", system: "ios" },
    { target: { address: peer } },
  );
  const connected = await connectClient({ ...grant, at: peer });
  await connected.close();

  // Off again: the network is left, and a new code says so.
  expect((await ran(env, ["tailscale", "off"], 0)).out).toBe(`${m.tailscaleIsOff()}\n`);
  expect((await ran(env, ["link", "--phone"], 0)).out).toMatch(/ tailscale on\n/);
});

test("tailscale on is refused where the organization turned remote access off", async () => {
  const policy = scratchDir("tailscale-command-policy-");
  writeFileSync(join(policy, "managed-policy.json"), '{"disableRemoteAccess":true}');
  const started = join(scratchDir("tailscale-command-stand-in-"), "pid");
  const env = await environment({
    INFINITARY_MANAGED_POLICY_DIR: policy,
    INFINITARY_TAILSCALE_BIN: writeTailscaleStandIn(scratchDir("tailscale-command-stand-in-"), {
      pidFile: started,
    }),
  });
  const running = command(env, ["run"]);
  await running.says(RUN_WORDS.started);
  const refused = await ran(env, ["tailscale", "on"], 1);
  expect(refused.error).toContain(m.settingsPolicyRemoteOff());
  expect(refused.out).toBe("");
  expect(existsSync(started)).toBe(false);
});
