import { execFile, spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { TAILSCALE_COMMAND_PATH } from "@shared/connection";
import { REMOTE_KINDS, type RemotePolicy } from "@shared/remoteAccess";
import {
  type TailscaleCommandAnswer,
  type TailscaleStatus,
  tailscaleCommandAnswerSchema,
} from "@shared/tailscale";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeHost, quotaFixture } from "../../../tests/helpers/bootedCore";
import { requestDeadlinesOnLoadClock, unitLoadClock } from "../../../tests/helpers/budgets";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startConnection } from "../connection/connection";
import { readLocalDoor } from "../connection/localDoor";
import { type Core, startCore } from "../index";
import { catalogRefreshesSettled } from "../pi/modelRuntime";
import type { CallerReading } from "../placed/loopbackCaller";
import { TAILSCALE_COMMAND, tailscaleDoor } from "./tailscaleDoor";

/**
 * Formal verification (bounded check), from the ask that `infinitary
 * tailscale` "uses the running app's own requests and the same refusals,
 * organization policy included" and "is a person's command: the crew's
 * programs are refused as infinitary-axi refuses them".
 *
 * The rules: a program of the crew's, or one the app cannot name, never reads
 * or changes built-in Tailscale by the command; and no word turns it on, or
 * off, while the organization's policy allows neither phones nor computers
 * that run work.
 *
 * Every reading of who asked, every word, every state and every policy runs
 * through the real door and the real core's requests; the helper that joins
 * the network, the policy's source and the reading of who asked stand in.
 */

let core: Core;
let policy: RemotePolicy;
let status: TailscaleStatus;
const asked: string[] = [];

beforeAll(async () => {
  quotaFixture("infinitary-tailscale-door-quota-");
  process.env.PI_OFFLINE = "1";
  core = await startCore(fakeHost(scratchDir("infinitary-tailscale-door-")).host);
  const { services } = core;
  const real = services.policy.current.bind(services.policy);
  vi.spyOn(services.policy, "current").mockImplementation(() => {
    const now = real();
    return { ...now, effective: { ...now.effective, ...policy } } as ReturnType<typeof real>;
  });
  vi.spyOn(services.tailscale, "status").mockImplementation(() => {
    asked.push("read");
    return status;
  });
  vi.spyOn(services.tailscale, "setEnabled").mockImplementation(async (enabled) => {
    asked.push(enabled ? "on" : "off");
    status = { enabled, state: enabled ? "needs-login" : "off", available: true, ips: [] };
    return status;
  });
}, 90_000);

beforeEach(() => {
  requestDeadlinesOnLoadClock(unitLoadClock());
  asked.length = 0;
  policy = { disableRemoteAccess: false, allowRemoteAccess: null };
  status = { enabled: false, state: "off", available: true, ips: [] };
});

afterAll(async () => {
  vi.restoreAllMocks();
  await core?.dispose();
  await catalogRefreshesSettled();
  delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
});

/** One request through the door, from a caller read as `reading`. */
async function through(reading: CallerReading | "fails", body: string) {
  const door = tailscaleDoor(core, {
    caller: async () => {
      if (reading === "fails") throw new Error("ps failed");
      return reading;
    },
  });
  const server = createServer(door);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    return await new Promise<TailscaleCommandAnswer>((resolve, reject) => {
      const sent = httpRequest(
        { method: "POST", host: "127.0.0.1", port: (server.address() as AddressInfo).port },
        (response) => {
          let text = "";
          response.on("data", (chunk) => {
            text += String(chunk);
          });
          response.on("end", () => resolve(tailscaleCommandAnswerSchema.parse(JSON.parse(text))));
        },
      );
      sent.on("error", reject);
      sent.end(body);
    });
  } finally {
    server.close();
  }
}

const READINGS: readonly { reading: CallerReading | "fails"; person: boolean }[] = [
  { reading: { status: "checked", crew: false }, person: true },
  // A system that names no caller leaves the door's key as the check, as infinitary-axi does.
  { reading: { status: "unsupported" }, person: true },
  { reading: { status: "checked", crew: true }, person: false },
  { reading: { status: "unreadable" }, person: false },
  { reading: { status: "unreadable", hidden: true }, person: false },
  { reading: "fails", person: false },
];
const WORDS = ["on", "off", "status"] as const;
const STATES: readonly TailscaleStatus[] = [
  { enabled: false, state: "off", available: true, ips: [] },
  { enabled: true, state: "starting", available: true, ips: [] },
  { enabled: true, state: "needs-login", available: true, ips: [] },
  {
    enabled: true,
    state: "needs-login",
    available: true,
    ips: [],
    authUrl: "https://login.tailscale.com/a/one",
  },
  { enabled: true, state: "running", available: true, ips: ["100.64.0.42"] },
  { enabled: true, state: "error", available: true, ips: [], error: "no" },
];
/** The switch, and every list an organization can write of the remote kinds. */
const POLICIES: readonly RemotePolicy[] = [
  { disableRemoteAccess: true, allowRemoteAccess: null },
  { disableRemoteAccess: false, allowRemoteAccess: null },
  ...Array.from({ length: 2 ** REMOTE_KINDS.length }, (_, bits) => ({
    disableRemoteAccess: false,
    allowRemoteAccess: REMOTE_KINDS.filter((_kind, at) => bits & (1 << at)),
  })),
];

describe("infinitary tailscale at the local door", () => {
  it("answers a person alone, and changes nothing the organization keeps off, for every caller, word, state and policy", async () => {
    let cases = 0;
    for (const { reading, person } of READINGS)
      for (const word of WORDS)
        for (const state of STATES)
          for (const each of POLICIES) {
            cases += 1;
            asked.length = 0;
            policy = each;
            status = state;
            const answer = await through(reading, JSON.stringify({ ask: word }));
            const at = JSON.stringify({ reading, word, state: state.state, each });
            if (!person) {
              expect(asked, at).toEqual([]);
              expect("refused" in answer, at).toBe(true);
              continue;
            }
            const list = each.allowRemoteAccess;
            const open =
              !each.disableRemoteAccess &&
              (!list || list.includes("phones") || list.includes("work-computers"));
            const changes = asked.filter((one) => one !== "read");
            if (word === "status") expect(changes, at).toEqual([]);
            // Turning on what already runs would cut off whoever is connected through it, and
            // again while a sign-in page stands would end the page someone may be signing in on.
            else if (word === "on" && (state.state === "running" || state.authUrl)) {
              expect(changes, at).toEqual([]);
              expect(answer, at).toEqual({ status: state });
            } else if (open) expect(changes, at).toEqual([word]);
            else {
              expect(changes, at).toEqual([]);
              expect("refused" in answer && answer.refused, at).toMatch(/organization/i);
            }
          }
    expect(cases).toBe(6 * 3 * 6 * 18);
  }, 120_000);

  it("names the command in its refusal, and refuses a request that is no word of its own", async () => {
    const crew = await through({ status: "checked", crew: true }, '{"ask":"on"}');
    expect(crew).toEqual({
      refused: `${TAILSCALE_COMMAND} is for you, never for the crew, and a program Infinitary started asked, so nothing was sent.`,
    });
    for (const body of [
      "",
      "{}",
      '{"ask":"logout"}',
      '{"ask":"on","deviceId":"d"}',
      "x".repeat(600),
    ])
      expect(await through({ status: "checked", crew: false }, body)).toHaveProperty("refused");
    expect(asked).toEqual([]);
  });

  // The system's own process list tells the two apart, through the real connection's local door.
  it.skipIf(process.platform === "win32")(
    "refuses a program the app started and answers one the person started, on the connection's local door",
    async () => {
      const app = spawn("/bin/sh", ["-s"], { stdio: "pipe" });
      const connection = startConnection({
        dispatch: core.dispatch,
        events: core.events,
        devices: core.services.devices,
        port: await claimedPort(),
        localDoor: core.paths.localDoorDir,
        tailscale: tailscaleDoor(core, { appPid: app.pid as number }),
      });
      try {
        await connection.settled();
        const door = readLocalDoor(core.paths.localDoorDir);
        if (!door) throw new Error("the connection opened no local door");
        const line = `curl -sk -m 30 -H 'x-infinitary-local-key: ${door.key}' -d '{"ask":"status"}' https://${door.address}${TAILSCALE_COMMAND_PATH}`;
        const person = await new Promise<string>((done, fail) =>
          execFile("/bin/sh", ["-c", line], (error, out) => (error ? fail(error) : done(out))),
        );
        expect(JSON.parse(person)).toEqual({ status });
        asked.length = 0;
        const crew = await new Promise<string>((done) => {
          let out = "";
          app.stdout.on("data", (chunk) => {
            out += String(chunk);
            if (out.includes("\nended")) done(out.split("\nended")[0] ?? "");
          });
          app.stdin.write(`${line}; printf '\\nended'\n`);
        });
        expect(JSON.parse(crew).refused).toContain(`${TAILSCALE_COMMAND} is for you`);
        expect(asked).toEqual([]);
        const keyless = await new Promise<string>((done, fail) =>
          execFile(
            "/bin/sh",
            ["-c", line.replace(door.key, "0".repeat(door.key.length))],
            (error, out) => (error ? fail(error) : done(out)),
          ),
        );
        expect(keyless).not.toContain("status");
        expect(asked).toEqual([]);
      } finally {
        app.kill();
        await connection.close();
      }
    },
  );
});
