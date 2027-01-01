import type { RuntimeEnv } from "../container/runtimes.ts";
import type { WindowsRuntime } from "./exec.ts";
import { HyperV } from "./hyperv.ts";
import { Wsl } from "./wsl.ts";

export type WindowsRuntimeName = "wsl" | "hyperv";

/** The scripts that run inside, which a caller may keep elsewhere than beside this file. */
const GUEST = new URL("guest/", import.meta.url);

/** `folder` is the driver's own record of each environment, and where their disks are. */
export const WINDOWS_RUNTIMES: Record<
  WindowsRuntimeName,
  (folder: string, env?: RuntimeEnv, guest?: URL) => WindowsRuntime
> = {
  wsl: (folder, env, guest = GUEST) => new Wsl(folder, guest, env),
  hyperv: (folder, env, guest = GUEST) => new HyperV(folder, guest, env),
};
