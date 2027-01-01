import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import * as m from "../shared/i18n/messages.generated";
import { REMOTE_ACCESS_DISABLED } from "../shared/managedPolicy";
import { phoneCodeModules } from "../shared/phoneCode";
import type { TailscaleStatus } from "../shared/tailscale";
import { LINK_WORDS, terminalCode } from "./linkCommand";
import {
  APPROVAL_AFTER_MS,
  askTailscale,
  CREW_SHELL_REFUSED,
  runTailscaleCommand,
  SIGN_IN_WAIT_MS,
  type TailscaleAnswer,
  tailscale,
  tailscaleAsked,
  tailscaleCommand,
} from "./tailscaleCommand";

/**
 * `infinitary tailscale on`, `off` and `status` (docs/run.md, "Tailscale by
 * command"): what each prints and how it ends for what the running app
 * answers. tests/e2e/tailscale-command.spec.ts holds the built command beside
 * a real run, and src/core/axi/tailscaleDoor.integration.test.ts its refusals.
 */

const PAGE = "https://login.tailscale.com/a/one";
const off: TailscaleStatus = { enabled: false, state: "off", available: true, ips: [] };
const starting: TailscaleStatus = { enabled: true, state: "starting", available: true, ips: [] };
const signIn = (authUrl?: string): TailscaleStatus => ({
  ...starting,
  state: "needs-login",
  ...(authUrl ? { authUrl } : {}),
});
const running: TailscaleStatus = {
  ...starting,
  state: "running",
  dnsName: "server.tail1234.ts.net",
  account: "alex@example.com",
  ips: ["100.64.0.42"],
};

/** Runs one word against each answer in turn, the last one again for as long as it is asked. */
async function ran(ask: "on" | "off" | "status", answers: (TailscaleStatus | TailscaleAnswer)[]) {
  const asks: string[] = [];
  const out: string[] = [];
  const error: string[] = [];
  let now = 0;
  const code = await tailscale(ask, {
    ask: async (each) => {
      asks.push(each);
      const next = (answers.length > 1 ? answers.shift() : answers[0]) as TailscaleStatus;
      return "enabled" in next ? { status: next } : next;
    },
    say: (lines) => void out.push(...lines),
    fail: (lines) => void error.push(...lines),
    command: (words) => `infinitary ${words}`,
    wait: async (ms) => {
      now += ms;
    },
    now: () => now,
  });
  return { code, asks, out, error, took: now };
}

describe("infinitary tailscale", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("refuses a shell that carries a task's key, before it reads the door", async () => {
    const data = scratchDir("infinitary-tailscale-crew-");
    let error = "";
    vi.spyOn(process.stderr, "write").mockImplementation(((text: string, done: () => void) => {
      error += text;
      done();
      return true;
    }) as typeof process.stderr.write);
    for (const key of ["INFINITARY_AXI_KEY", "FM3000_AXI_KEY"]) {
      vi.stubEnv("INFINITARY_AXI_KEY", "");
      vi.stubEnv(key, "/channel/t1.key");
      for (const word of ["on", "off", "status"]) {
        error = "";
        expect(await runTailscaleCommand([word], data, (words) => words)).toBe(1);
        expect(error, `${key} ${word}`).toBe(`${CREW_SHELL_REFUSED}\n`);
      }
      vi.unstubAllEnvs();
    }
    // The person's own shell is asked on: no app runs on this folder.
    vi.stubEnv("INFINITARY_AXI_KEY", "");
    vi.stubEnv("FM3000_AXI_KEY", "");
    error = "";
    expect(await runTailscaleCommand(["status"], data, (words) => words)).toBe(1);
    expect(error).toBe(`${LINK_WORDS.notRunning.join("\n")}\n`);
  });

  it("takes one word, on, off or status", () => {
    expect(tailscaleCommand(["Infinitary", "--no-sandbox", "tailscale", "on"], false)).toEqual([
      "on",
    ]);
    expect(tailscaleCommand(["Infinitary", "link"], false)).toBeNull();
    for (const word of ["on", "off", "status"]) expect(tailscaleAsked([word])).toBe(word);
    for (const words of [[], ["up"], ["on", "off"], ["--on"]])
      expect(tailscaleAsked(words), words.join(" ")).toBeNull();
  });

  it("on prints the sign-in page once, as a link and as its code, and ends once the computer is on the network", async () => {
    const said = await ran("on", [starting, signIn(PAGE), signIn(PAGE), starting, running]);
    expect(said.code).toBe(0);
    expect(said.asks).toEqual(["on", "status", "status", "status", "status"]);
    expect(said.out).toEqual([
      m.settingsDevicesTailscaleStarting(),
      m.tailscaleSignInPage(),
      m.tailscaleNoAccount(),
      "",
      ...terminalCode(phoneCodeModules(PAGE)),
      "",
      PAGE,
      "",
      m.tailscaleWaits(),
      m.tailscaleIsOn({ name: "server.tail1234.ts.net" }),
      "",
      m.tailscalePhoneNext(),
      "  infinitary link --phone",
    ]);
  });

  it("on prints a new page when Tailscale's first one ends", async () => {
    const next = "https://login.tailscale.com/a/two";
    const { out } = await ran("on", [signIn(PAGE), signIn(next), running]);
    expect(out.filter((line) => line === PAGE || line === next)).toEqual([PAGE, next]);
  });

  it("on names the network's own approval once a signed-in computer has stood ten seconds off the network", async () => {
    const said = await ran("on", [signIn(PAGE), starting]);
    expect(said.out.slice(-2)).toEqual([
      m.settingsDevicesTailscaleStarting(),
      m.tailscaleApproval(),
    ]);
    const soon = await ran("on", [starting, signIn(PAGE), starting, starting, running]);
    expect(soon.out).not.toContain(m.tailscaleApproval());
    expect(APPROVAL_AFTER_MS).toBe(10_000);
  });

  it("on says it waits for Tailscale's page while none came", async () => {
    const said = await ran("on", [signIn()]);
    expect(said.out).toEqual([m.settingsDevicesTailscaleSignInWaiting()]);
  });

  it("on stops waiting after half an hour and says how to go on", async () => {
    const said = await ran("on", [signIn(PAGE)]);
    expect(said.code).toBe(1);
    expect(said.took).toBe(SIGN_IN_WAIT_MS);
    expect(said.error).toEqual([m.tailscaleStillWaits()]);
  });

  it("on ends when Tailscale is turned off elsewhere, or the app stops, while it waits", async () => {
    const turnedOff = await ran("on", [signIn(PAGE), off]);
    expect([turnedOff.code, turnedOff.error]).toEqual([1, [m.tailscaleIsOff()]]);
    const stopped = await ran("on", [signIn(PAGE), { none: "not-running" }]);
    expect([stopped.code, stopped.error]).toEqual([1, [...LINK_WORDS.notRunning]]);
  });

  it("off says it is off", async () => {
    expect(await ran("off", [off])).toMatchObject({ code: 0, out: [m.tailscaleIsOff()] });
  });

  it("status says where it stands and the command to go on with", async () => {
    const on = "  infinitary tailscale on";
    for (const [status, lines] of [
      [off, [m.tailscaleIsOff(), m.tailscaleToTurnOn(), on]],
      [starting, [m.settingsDevicesTailscaleStarting(), m.tailscaleApproval()]],
      [signIn(PAGE), [m.tailscaleSignInLeft(), on]],
      [
        running,
        [
          m.tailscaleIsOn({ name: "server.tail1234.ts.net" }),
          m.settingsDevicesTailscaleAccount({ account: "alex@example.com" }),
        ],
      ],
    ] as const)
      expect(await ran("status", [status])).toMatchObject({ code: 0, out: lines, error: [] });
  });

  it("prints a refusal on its error output and ends with 1, for every word", async () => {
    for (const word of ["on", "off", "status"] as const) {
      const crew = await ran(word, [{ refused: "It is for you.", help: "Ask" }]);
      expect(crew).toMatchObject({ code: 1, out: [], error: ["It is for you.", "Ask"] });
      const policy = await ran(word, [{ refused: REMOTE_ACCESS_DISABLED }]);
      expect(policy.code).toBe(1);
      expect(policy.error.join("\n")).toContain(m.settingsPolicyRemoteOff());
      const controls = await ran(word, [{ none: "controls" }]);
      expect(controls.error).toEqual([LINK_WORDS.controls[0], m.tailscaleControls()]);
    }
  });

  it("reads why no app answers from the data folder", async () => {
    const data = scratchDir("infinitary-tailscale-command-");
    expect(await askTailscale(data, "status")).toEqual({ none: "not-running" });
    symlinkSync(`a-mac-${process.pid}`, join(data, "SingletonLock"));
    expect(await askTailscale(data, "status")).toEqual({ none: "no-answer" });
    mkdirSync(join(data, "joined"));
    writeFileSync(join(data, "joined", "home.json"), "{}");
    expect(await askTailscale(data, "status")).toEqual({ none: "controls" });
  });
});
