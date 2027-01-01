import { arch } from "node:os";
import { type BackendId, backendEnters, backendForProvider } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import {
  CLOUD,
  type ContainerRuntime,
  type EnvironmentKind,
  isGuest,
  isVirtualMachine,
  isWindowsRuntime,
  RUNTIME_APPS,
  type RuntimeFact,
  type WindowsRuntime,
} from "@shared/runsIn";
import type { Questions } from "../../../worker-environments/drivers/container/runtimes.ts";
import { NEEDS_ACCESS, NEEDS_GIT } from "../../../worker-environments/drivers/windows/hyperv.ts";
import { failureOf } from "../../../worker-environments/lib/protocol.ts";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import { SaidError } from "../../shared/i18n/saidError";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { onSearchPath } from "../userBin";
import { PROGRAMS } from "./containerDriver";
import type { TaskEnvironments } from "./taskEnvironments";

/** How long a runtime's own program may take to say how it is before it counts as not answering. */
export const FACT_MS = 10_000;

/**
 * What a container runtime of this computer says of itself now. Podman's first
 * answer in a home makes its store there, so a late one is left to finish: ended
 * each time, it would never be ready. Only the end of the `Questions` it is among ends it.
 */
export async function runtimeFact(
  runtime: ContainerRuntime,
  ask: () => Promise<unknown>,
  env: NodeJS.ProcessEnv = hostEnv(),
  platform = hostPlatform(),
  processor: string = arch(),
): Promise<RuntimeFact> {
  const windows = isWindowsRuntime(runtime);
  const holds = isGuest(runtime)
    ? platform === "darwin" && processor === "arm64"
    : windows === (platform === "win32");
  if (!holds) return { runtime, state: "unsupported" };
  // Windows has a wsl.exe before WSL is installed, so there only the runtime's own answer says.
  if (!windows && !onSearchPath(PROGRAMS[runtime].command, env, platform))
    return { runtime, state: "missing" };
  let limit: NodeJS.Timeout | undefined;
  const late = new Promise<"stopped">((resolve) => {
    limit = setTimeout(() => resolve("stopped"), FACT_MS);
  });
  const state = await Promise.race([
    ask().then(
      () => "ready" as const,
      (error: unknown) => (windows ? unready(error) : ("stopped" as const)),
    ),
    late,
  ]);
  clearTimeout(limit);
  return { runtime, state };
}

/** How a caller asks a runtime of this computer how it is. */
export type RuntimeAsk = (runtime: ContainerRuntime) => Promise<RuntimeFact>;

/** Asks the runtimes here with no containers at hand, among `questions`. */
export const runtimeFactAmong =
  (questions: Questions): RuntimeAsk =>
  (runtime) =>
    runtimeFact(runtime, async () => {
      questions.refuseEnded();
      return PROGRAMS[runtime].runtime("", questions).host();
    });

function unready(error: unknown): RuntimeFact["state"] {
  const { field, retry } = failureOf(error);
  if (field === NEEDS_ACCESS) return "needs-access";
  if (field === NEEDS_GIT) return "needs-git";
  return retry === false ? "missing" : "stopped";
}

/**
 * What the person runs in PowerShell on their PC for a runtime that is not
 * ready, each asking Windows for an administrator by itself. Windows names
 * the Hyper-V Administrators in its own language, so the group goes by its id.
 */
// i18n-exempt: a command
const JOINS_GROUP =
  "Add-LocalGroupMember -SID S-1-5-32-578 -Member '$env:USERDOMAIN\\$env:USERNAME'";
const asAdministrator = (command: string) =>
  // i18n-exempt: a command
  `Start-Process powershell -Verb RunAs -ArgumentList "-Command ${command}"`;
// The account joins first, since the command that turns Hyper-V on ends by asking to restart.
// i18n-exempt: commands, the same in every language
const SETS_UP: Readonly<Record<WindowsRuntime, string>> = {
  wsl: "wsl --install --no-distribution; wsl --update",
  hyperv: asAdministrator(
    // i18n-exempt: a command
    `${JOINS_GROUP}; Enable-WindowsOptionalFeature -Online -All -FeatureName Microsoft-Hyper-V`,
  ),
};
const GIVES_ACCESS = asAdministrator(JOINS_GROUP);

/**
 * Refuses a task its environment cannot hold, before anything of it is made:
 * a provider that does not work there (`backendEnters`), or an environment that
 * is not ready here. Without `environments`, another computer answers for its
 * own runtime.
 */
export async function refuseUncontained(
  runtime: EnvironmentKind,
  provider: string | undefined,
  environments: Pick<TaskEnvironments, "refusal"> | undefined,
  taskId: string,
): Promise<void> {
  const backend = provider && backendForProvider(servedProviderOf(provider));
  if (backend && !backendEnters(backend, runtime))
    throw new SaidError(notEntered(runtime, backend));
  const refused = await environments?.refusal(runtime, taskId);
  if (refused) throw new SaidError(refused);
}

/** What a person reads when a backend does not work in the task's environment (`backendEnters`). */
export function notEntered(runtime: EnvironmentKind, backend: BackendId): SaidPart {
  if (runtime === CLOUD) return saidPart("crewmateCloudNoAntigravity");
  if (backend === "claude")
    return saidPart("crewmateContainerNoClaude", { runtime: RUNTIME_APPS[runtime] });
  return saidPart(
    isVirtualMachine(runtime) ? "crewmateGuestNoAntigravity" : "crewmateContainerNoAntigravity",
  );
}

/**
 * Why a task whose commands run in this runtime cannot start on a computer,
 * and what lets it; undefined where it can. `there` names another computer,
 * null is the one saying it.
 */
export function runtimeRefusal(
  { runtime: name, state }: RuntimeFact,
  there: string | null,
): SaidPart | undefined {
  const runtime = RUNTIME_APPS[name];
  const computer = there ?? "";
  switch (state) {
    case "ready":
      return undefined;
    case "missing": {
      if (isWindowsRuntime(name)) {
        const command = SETS_UP[name];
        return there === null
          ? saidPart("crewmateContainerSetUpHere", { runtime, command })
          : saidPart("crewmateContainerSetUp", { computer, runtime, command });
      }
      return there === null
        ? saidPart("crewmateContainerMissingHere", { runtime })
        : saidPart("crewmateContainerMissing", { computer, runtime });
    }
    case "needs-access":
      return there === null
        ? saidPart("crewmateContainerNeedsAccessHere", { runtime, command: GIVES_ACCESS })
        : saidPart("crewmateContainerNeedsAccess", { computer, runtime, command: GIVES_ACCESS });
    case "needs-git":
      return there === null
        ? saidPart("crewmateContainerNeedsGitHere", { runtime })
        : saidPart("crewmateContainerNeedsGit", { computer, runtime });
    case "stopped":
      // Neither of Windows' own is an app that a person starts.
      if (isWindowsRuntime(name)) {
        return there === null
          ? saidPart("crewmateContainerNoAnswerHere", { runtime })
          : saidPart("crewmateContainerNoAnswer", { computer, runtime });
      }
      return there === null
        ? saidPart("crewmateContainerStoppedHere", { runtime })
        : saidPart("crewmateContainerStopped", { computer, runtime });
    case "unsupported":
      if (isWindowsRuntime(name))
        return there === null
          ? saidPart("crewmateContainerOnlyWindowsHere", { runtime })
          : saidPart("crewmateContainerOnlyWindows", { computer, runtime });
      if (isGuest(name))
        return there === null
          ? saidPart("crewmateGuestUnsupportedHere")
          : saidPart("crewmateGuestUnsupported", { computer });
      return there === null
        ? saidPart("crewmateContainerWindowsHere")
        : saidPart("crewmateContainerWindows", { computer });
  }
}
