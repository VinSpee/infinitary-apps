import { z } from "zod";

/** What gives a Windows PC a Linux for each task: a WSL distribution, or a virtual machine of Hyper-V. */
const windowsRuntimeSchema = z.enum(["wsl", "hyperv"]);

/**
 * Where a project's crewmates run their commands (docs/worker-environments.md):
 * `null` is a working copy on the computer, the default, and each other name is
 * what holds an environment for each task: a local program with a container, a
 * virtual machine or a Linux of its own, or a cloud sandbox at whichever
 * connected provider takes the task (`cloudSandboxes.ts`).
 */
export const containerRuntimeSchema = z.enum([
  "docker",
  "podman",
  "container",
  "tart-linux",
  "tart-macos",
  ...windowsRuntimeSchema.options,
]);
export type ContainerRuntime = z.infer<typeof containerRuntimeSchema>;
export type WindowsRuntime = z.infer<typeof windowsRuntimeSchema>;

/** A machine that costs money. Only the first mate's computer, which keeps the providers' keys, reaches one. */
export const CLOUD = "cloud";

/** A task's cloud sandbox where a move names the place it leaves, in the English agents and the wire read. */
// i18n-exempt: the English a saved line keeps; a window draws its own word (`movePlace`)
export const ITS_SANDBOX = "its cloud sandbox";

export const environmentKindSchema = z.enum([...containerRuntimeSchema.options, CLOUD]);
export type EnvironmentKind = z.infer<typeof environmentKindSchema>;

export const runsInSchema = environmentKindSchema.nullable();
export type RunsIn = z.infer<typeof runsInSchema>;

export const WINDOWS_RUNTIMES = windowsRuntimeSchema.options;
export const CONTAINER_RUNTIMES = containerRuntimeSchema.options;

export const isWindowsRuntime = (runtime: ContainerRuntime): runtime is WindowsRuntime =>
  windowsRuntimeSchema.safeParse(runtime).success;

/** Whether it is one of Tart's, which hold a Linux or a macOS on a Mac. */
export const isGuest = (runtime: ContainerRuntime) =>
  runtime === "tart-linux" || runtime === "tart-macos";

/** Whether it holds a task in a virtual machine, and not in a container. */
export const isVirtualMachine = (runtime: ContainerRuntime) =>
  isGuest(runtime) || runtime === "hyperv";

/** The program a person installs or turns on for each. */
// i18n-exempt: product names, the same in every language
export const RUNTIME_APPS: Readonly<Record<ContainerRuntime, string>> = {
  docker: "Docker",
  podman: "Podman",
  container: "Apple container",
  "tart-linux": "Tart",
  "tart-macos": "Tart",
  wsl: "WSL",
  hyperv: "Hyper-V",
};

/** Each choice's own name. */
// i18n-exempt: product names, the same in every language
export const RUNTIME_NAMES: Readonly<Record<ContainerRuntime, string>> = {
  docker: "Docker",
  podman: "Podman",
  container: "Apple container",
  "tart-linux": "Tart (Linux)",
  "tart-macos": "Tart (macOS)",
  wsl: "WSL",
  hyperv: "Hyper-V",
};

/**
 * A saved value as read back. One this build does not know throws: read as a
 * working copy, it would run on the computer what its project keeps off it.
 * A row keeps the value as saved and this is asked where a command would run,
 * so one such task stops itself alone and never the whole list.
 */
export function savedRunsIn(value: unknown): RunsIn {
  return runsInSchema.parse(value ?? null);
}

/** What a computer says of one runtime it could hold a task in. */
export const runtimeFactSchema = z.object({
  runtime: containerRuntimeSchema,
  /**
   * `stopped`: installed, and its engine or service does not answer; for WSL and Hyper-V, Windows did not answer.
   * `needs-access`: Windows lets only a member of its Hyper-V Administrators use it.
   * `needs-git`: Hyper-V is reached with the ssh of Git for Windows, which is not there.
   * `unsupported`: a computer it cannot run on.
   */
  state: z.enum(["ready", "stopped", "missing", "needs-access", "needs-git", "unsupported"]),
});
export type RuntimeFact = z.infer<typeof runtimeFactSchema>;

/**
 * Asks for the virtual machine apps too, and for WSL and Hyper-V: a side from
 * before either could not read them (`tart-guests.md`, `windows-linux.md`).
 */
export const guestsTooSchema = z.object({
  guests: z.literal(true),
  windows: z.literal(true).optional(),
});
export type GuestsToo = z.infer<typeof guestsTooSchema>;

/** The order that asks a computer that runs work how its container apps are now (`container-app-states.md`). */
export const CONTAINER_APPS_ORDER = "inf:computer:container-apps";
export const containerAppOrders = {
  [CONTAINER_APPS_ORDER]: {
    effect: "read",
    request: z.tuple([guestsTooSchema.optional()]),
    response: z.array(runtimeFactSchema),
  },
} as const;

const TOOL_PREFIX = "container-runtime.";

/**
 * The required program that stands for a runtime ready to hold a task,
 * when a home compares computers (`PlacementFacts.tools`). A computer from
 * before that runtime finds no program of this name, so it answers that it has
 * none, which is right of it.
 */
export function runtimeTool(runtime: ContainerRuntime): string {
  return `${TOOL_PREFIX}${runtime}`;
}

export function runtimeOfTool(tool: string): ContainerRuntime | undefined {
  if (!tool.startsWith(TOOL_PREFIX)) return undefined;
  return containerRuntimeSchema.safeParse(tool.slice(TOOL_PREFIX.length)).data;
}

/** A required program as a person reads it. */
export function toolName(tool: string): string {
  const runtime = runtimeOfTool(tool);
  return runtime ? RUNTIME_NAMES[runtime] : tool;
}
