import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContainerRuntime, EnvironmentKind, RuntimeFact } from "@shared/runsIn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { NEEDS_ACCESS, NEEDS_GIT } from "../../../worker-environments/drivers/windows/hyperv.ts";
import { EnvironmentError } from "../../../worker-environments/lib/protocol.ts";
import { refuseUncontained, runtimeFact, runtimeRefusal } from "./runtimeFacts";

// INF-18976's goal: every computer reports "its runtimes as typed facts", a missing runtime
// "refuses the start, says what passes", and Antigravity's crewmates are refused "by name".
// INF-18979's goal: WSL and Hyper-V are for "a project on a Windows PC", and Hyper-V "needs
// membership of Hyper-V Administrators, which only the person can give".

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An environment whose search path holds these runtimes' programs and nothing else. */
function installed(...names: string[]) {
  const dir = scratchDir("runtime-facts-");
  for (const name of names) {
    writeFileSync(join(dir, name), "#!/bin/sh\n");
    chmodSync(join(dir, name), 0o755);
  }
  return { PATH: dir };
}

describe("what a container runtime says of itself", () => {
  it("is ready when it answers, stopped when it fails or never answers, and missing with no program", async () => {
    const podman = installed("podman");
    expect(await runtimeFact("podman", async () => ({}), podman)).toEqual({
      runtime: "podman",
      state: "ready",
    });
    const failed = async () => {
      throw new Error("Cannot connect to Podman");
    };
    expect((await runtimeFact("podman", failed, podman)).state).toBe("stopped");
    vi.useFakeTimers();
    const hung = runtimeFact("podman", () => new Promise(() => {}), podman);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await hung).state).toBe("stopped");
    vi.useRealTimers();
    const asked = vi.fn(async () => ({}));
    expect((await runtimeFact("container", asked, installed())).state).toBe("missing");
    expect(asked).not.toHaveBeenCalled();
  });

  it("is of its own system alone, and a Windows one says what the person has yet to do", async () => {
    const fails = (failure: { field?: string; retry: boolean }) => async () => {
      throw new EnvironmentError({ kind: "provider", message: "no", ...failure });
    };
    const on = async (
      platform: NodeJS.Platform,
      runtime: ContainerRuntime,
      ask: () => Promise<unknown> = async () => ({}),
    ) => (await runtimeFact(runtime, ask, installed(), platform)).state;
    expect(await on("darwin", "wsl")).toBe("unsupported");
    expect(await on("win32", "docker")).toBe("unsupported");
    expect(await on("win32", "wsl")).toBe("ready");
    expect(await on("win32", "wsl", fails({ retry: false }))).toBe("missing");
    expect(await on("win32", "wsl", fails({ retry: true }))).toBe("stopped");
    const refused = fails({ field: NEEDS_ACCESS, retry: false });
    expect(await on("win32", "hyperv", refused)).toBe("needs-access");
    const noSsh = fails({ field: NEEDS_GIT, retry: false });
    expect(await on("win32", "hyperv", noSsh)).toBe("needs-git");
  });

  // INF-18978's goal: "a Linux or macOS guest on a Mac with Apple silicon".
  it("holds a virtual machine only on a Mac with Apple silicon that has Tart", async () => {
    const tart = installed("tart");
    const answers = async () => ({});
    const on = async (system: NodeJS.Platform, processor: string, path = tart) =>
      (await runtimeFact("tart-macos", answers, path, system, processor)).state;
    expect(await on("darwin", "arm64")).toBe("ready");
    expect(await on("darwin", "arm64", installed())).toBe("missing");
    expect(await on("darwin", "x64")).toBe("unsupported");
    expect(await on("linux", "arm64")).toBe("unsupported");
  });
});

describe("a start whose commands run in a container", () => {
  const facts = (state: RuntimeFact["state"]) => ({
    refusal: async (runtime: EnvironmentKind) =>
      runtimeRefusal({ runtime: runtime as ContainerRuntime, state }, null),
  });
  type Refuse = Parameters<typeof refuseUncontained>;
  const refusal = (...input: [Refuse[0], Refuse[1], Refuse[2]]) =>
    refuseUncontained(...input, "t-1").then(
      () => undefined,
      (error: Error) => error.message,
    );

  it("goes on only with a ready runtime and a provider whose commands can enter it", async () => {
    expect(await refusal("docker", "anthropic-claude", facts("ready"))).toBeUndefined();
    expect(await refusal("docker", "openai-codex", facts("ready"))).toBeUndefined();
    for (const state of ["missing", "stopped", "unsupported"] as const)
      expect(await refusal("docker", "openai-codex", facts(state)), state).toMatch(
        state === "unsupported" ? /Windows/ : /Docker/,
      );
    expect(await refusal("docker", "google-antigravity", facts("ready"))).toMatch(/Antigravity/);
    // Claude's own file tools read the computer, which shares no file with a Linux on Windows.
    expect(await refusal("wsl", "anthropic-claude", facts("ready"))).toMatch(/Claude.*WSL/);
    expect(await refusal("hyperv", "anthropic-claude", undefined)).toMatch(/Claude.*Hyper-V/);
    expect(await refusal("wsl", "openai-codex", facts("ready"))).toBeUndefined();
    // Each names the command that lets it start.
    expect(await refusal("wsl", "openai-codex", facts("missing"))).toMatch(/wsl --install/);
    // One command does all that needs an administrator, and what ends by asking to restart comes last.
    expect(await refusal("hyperv", "openai-codex", facts("missing"))).toMatch(
      /S-1-5-32-578.*Microsoft-Hyper-V/,
    );
    expect(await refusal("hyperv", "openai-codex", facts("needs-git"))).toMatch(/git-scm\.com/);
    // Neither is an app that a person starts.
    expect(await refusal("wsl", "openai-codex", facts("stopped"))).toMatch(
      /Windows did not answer/,
    );
    expect(await refusal("hyperv", "openai-codex", facts("needs-access"))).toMatch(/S-1-5-32-578/);
    expect(await refusal("wsl", "openai-codex", facts("unsupported"))).toMatch(/Windows/);
    // Another computer answers for its own runtime, but the provider is known here.
    expect(await refusal("docker", "google-antigravity", undefined)).toMatch(/Antigravity/);
    expect(await refusal("docker", "openai-codex", undefined)).toBeUndefined();
    // Claude's own file tools work in there too (INF-18981), so a guest takes its crewmates.
    expect(await refusal("tart-linux", "anthropic-claude", facts("ready"))).toBeUndefined();
    expect(await refusal("tart-linux", "google-antigravity", undefined)).toMatch(/Antigravity/);
    expect(await refusal("tart-linux", "openai-codex", facts("ready"))).toBeUndefined();
    expect(await refusal("tart-linux", "openai-codex", facts("missing"))).toMatch(/Tart is not/);
    expect(await refusal("tart-linux", "openai-codex", facts("unsupported"))).toMatch(/silicon/);
  });

  // INF-24120's goal: "a Claude crewmate can take a task whose project runs in a cloud sandbox",
  // and "Antigravity stays refused by name".
  it("goes to a cloud provider with every model but Antigravity's", async () => {
    const open = { refusal: async () => undefined };
    for (const provider of ["openai-codex", "anthropic-claude"])
      expect(await refusal("cloud", provider, open), provider).toBeUndefined();
    expect(await refusal("cloud", "google-antigravity", open)).toMatch(
      /^Antigravity .* cloud sandbox/,
    );
  });
});
