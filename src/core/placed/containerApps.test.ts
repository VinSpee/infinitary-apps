import type { ContainerRuntime, GuestsToo, RuntimeFact } from "@shared/runsIn";
import { describe, expect, it } from "vitest";
import { CONTAINER_APP_STATES, containerAppsOf } from "./containerApps";

/**
 * Settings asks the project's chosen computer how its container apps are, and
 * shows no state for one that cannot say (the captain's answer to INF-19653's
 * review question, INF-18976).
 */
const HOME_STATES: Record<ContainerRuntime, RuntimeFact["state"]> = {
  docker: "ready",
  podman: "missing",
  container: "stopped",
  "tart-linux": "ready",
  "tart-macos": "ready",
  wsl: "unsupported",
  hyperv: "unsupported",
};
const PC: RuntimeFact[] = [
  { runtime: "docker", state: "unsupported" },
  { runtime: "podman", state: "unsupported" },
  { runtime: "container", state: "unsupported" },
  { runtime: "wsl", state: "ready" },
  { runtime: "hyperv", state: "needs-access" },
];
const THERE: RuntimeFact[] = [
  { runtime: "docker", state: "missing" },
  { runtime: "podman", state: "ready" },
  { runtime: "container", state: "missing" },
];

function asked(
  deviceId: string | null,
  there: {
    more?: GuestsToo;
    inReach?: boolean;
    changes?: string[];
    answer?: () => Promise<unknown>;
  } = {},
) {
  const asks: unknown[][] = [];
  const answer = containerAppsOf(deviceId, {
    ...(there.more && { more: there.more }),
    fact: async (runtime) => ({ runtime, state: HOME_STATES[runtime] }),
    work: {
      inReach: () => there.inReach ?? true,
      version: () => ({ changes: there.changes ?? [CONTAINER_APP_STATES] }),
      ask: (...args: unknown[]) => {
        asks.push(args);
        return (there.answer ?? (async () => THERE))();
      },
    } as never,
    timeoutMs: 20,
  });
  return { answer, asks };
}

describe("a computer's container apps", () => {
  it("are the home's own for null, with no other computer asked", async () => {
    const { answer, asks } = asked(null);
    expect(await answer).toEqual([
      { runtime: "docker", state: "ready" },
      { runtime: "podman", state: "missing" },
      { runtime: "container", state: "stopped" },
    ]);
    expect(asks).toEqual([]);
  });

  it("are what the named computer says, never the home's", async () => {
    const { answer, asks } = asked("mini");
    expect(await answer).toEqual(THERE);
    expect(asks).toEqual([["mini", "inf:computer:container-apps", []]]);
  });

  // INF-18978 and INF-18979: a project may run in a virtual machine, WSL or Hyper-V, and a side from
  // before each reads a list with one in it as no answer at all (docs/contract.md, "The version rule":
  // a new member of a closed set).
  it("name what came later only to an asker that knows it, and ask only a computer that does", async () => {
    const containers = ["docker", "podman", "container"];
    const guests = ["tart-linux", "tart-macos"];
    const names = async (more?: GuestsToo) =>
      (await asked(null, { ...(more && { more }) }).answer)?.map(({ runtime }) => runtime);
    expect(await names()).toEqual(containers);
    expect(await names({ guests: true })).toEqual([...containers, ...guests]);
    const all = { guests: true, windows: true } as const;
    expect(await names(all)).toEqual([...containers, ...guests, "wsl", "hyperv"]);
    const orders = async (...changes: string[]) => {
      const { answer, asks } = asked("mini", {
        more: all,
        changes: [CONTAINER_APP_STATES, ...changes],
      });
      await answer;
      return asks.map((ask) => ask[2]);
    };
    expect(await orders()).toEqual([[]]);
    expect(await orders("tart-guests")).toEqual([[{ guests: true }]]);
    expect(await orders("tart-guests", "windows-linux")).toEqual([[all]]);
  });

  it("carry what a Windows PC says of WSL and Hyper-V", async () => {
    const { answer } = asked("pc", { answer: async () => PC });
    expect(await answer).toEqual(PC);
  });

  it("are not asked of a computer out of reach or from before the read", async () => {
    for (const there of [{ inReach: false }, { changes: [] }]) {
      const { answer, asks } = asked("mini", there);
      expect(await answer).toBeNull();
      expect(asks).toEqual([]);
    }
  });

  it("are unknown where the answer is late, refused or in a form this build does not know", async () => {
    for (const answer of [
      () => new Promise(() => {}),
      () => Promise.reject(new Error("the connection closed")),
      async () => [{ runtime: "docker", state: "asleep" }],
    ])
      expect(await asked("mini", { answer }).answer).toBeNull();
  });
});
