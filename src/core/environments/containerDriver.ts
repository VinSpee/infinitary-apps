import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type ContainerRuntime, isWindowsRuntime, type WindowsRuntime } from "@shared/runsIn";
import {
  ContainerDriver,
  DEFAULT_CPUS,
  DEFAULT_MEMORY_MIB,
  OWNER,
} from "../../../worker-environments/drivers/container/driver.ts";
import { FileLedger, ledgerFolder } from "../../../worker-environments/drivers/container/ledger.ts";
import {
  type Questions,
  RUNTIMES,
  type Runtime,
  type Size,
} from "../../../worker-environments/drivers/container/runtimes.ts";
import { SIZES, Tart } from "../../../worker-environments/drivers/tart/tart.ts";
import { WindowsExec } from "../../../worker-environments/drivers/windows/exec.ts";
import { KeptFolders } from "../../../worker-environments/drivers/windows/kept.ts";
import { WINDOWS_RUNTIMES } from "../../../worker-environments/drivers/windows/runtimes.ts";
import type { Platform } from "../../../worker-environments/lib/protocol.ts";
import type { Handlers } from "../../../worker-environments/lib/serve.ts";
import { hostEnv } from "../hostEnv";
import { type Connection, DriverHost, type DriverHostOptions } from "./driverHost";
import { enterScript, windowsEnterScript } from "./enterScript";

type Program = {
  /** The command on the search path, and the name of its driver's folder of records. */
  command: string;
  /** The driver's folder, under `worker-environments/drivers`. */
  driver: string;
  /** The guest's system, for a virtual machine. */
  os?: Platform["os"];
  /** What one gets that asks for no size, and the least it starts with. */
  size: { usual: Size; least?: Size };
  runtime: (records: string, questions?: Questions) => Runtime;
};

const inContainers = (command: keyof typeof RUNTIMES): Program => ({
  command,
  driver: "container",
  size: { usual: { cpus: DEFAULT_CPUS, memoryMiB: DEFAULT_MEMORY_MIB } },
  runtime: (_records, questions) => RUNTIMES[command](() => hostEnv(), questions),
});

const inGuests = (os: "linux" | "macos"): Program => ({
  command: "tart",
  driver: "tart",
  os,
  size: SIZES[os],
  runtime: (records, questions) => new Tart(records, OWNER, () => hostEnv(), questions),
});

const onWindows = (command: WindowsRuntime): Program => ({
  command,
  driver: "windows",
  size: { usual: { cpus: DEFAULT_CPUS, memoryMiB: DEFAULT_MEMORY_MIB } },
  // What Windows is asked ends by itself.
  runtime: (records) => WINDOWS_RUNTIMES[command](records, () => hostEnv()),
});

/** The program and the driver behind each choice of Runs in. Both kinds of guest share Tart's. */
export const PROGRAMS: Readonly<Record<ContainerRuntime, Program>> = {
  docker: inContainers("docker"),
  podman: inContainers("podman"),
  container: inContainers("container"),
  "tart-linux": inGuests("linux"),
  "tart-macos": inGuests("macos"),
  wsl: onWindows("wsl"),
  hyperv: onWindows("hyperv"),
};

export type ContainerHostOptions = {
  runtime: ContainerRuntime;
  /** Where the driver keeps its record of each id, shared by its two faces. */
  stateDir: string;
  /** The `worker-environments` folder, outside the app's archive so that a shell can read it. */
  scriptsDir: string;
  owner: string;
  log?: (line: string) => void;
  /** Holds the runtime's questions, which end together (`RUNTIMES`). */
  questions?: Questions;
};

/** A driver's serve face without its process: the same methods, called here. */
export const inProcess = (driver: ContainerDriver) => handled(driver.handlers());

export function handled(handlers: Handlers): Connection {
  return {
    lost: false,
    request: (method, params) => {
      const handler = handlers[method] as (given: typeof params) => Promise<never>;
      return handler(params);
    },
    close: async () => undefined,
  };
}

type Recorded = Pick<ContainerHostOptions, "runtime" | "stateDir">;
type Kept = Recorded & Pick<ContainerHostOptions, "scriptsDir">;

const recordsOf = ({ runtime, stateDir }: Recorded) =>
  ledgerFolder(PROGRAMS[runtime].command, { WORKENV_DRIVER_STATE: stateDir });

function windowsRuntime(kept: Kept & { runtime: WindowsRuntime }) {
  const guest = pathToFileURL(join(kept.scriptsDir, "drivers", "windows", "guest/"));
  return WINDOWS_RUNTIMES[kept.runtime](recordsOf(kept), () => hostEnv(), guest);
}

/** Whether a runtime of Windows still holds an environment, by the driver's own record. */
export const holdsAny = (kept: Recorded): Promise<boolean> =>
  new KeptFolders(recordsOf(kept)).holdsAny();

const isWindows = (kept: Kept): kept is Kept & { runtime: WindowsRuntime } =>
  isWindowsRuntime(kept.runtime);

/** The text of the file that runs a command in one environment, in place of `bash` (`enterScript.ts`). */
export async function enterText(
  kept: Kept,
  id: string,
  parameters: readonly string[],
): Promise<string> {
  if (isWindows(kept)) {
    const face = new WindowsExec(windowsRuntime(kept), new FileLedger(recordsOf(kept)));
    return windowsEnterScript(await face.open(id), parameters);
  }
  return enterScript({ face: execFace(kept.runtime, kept), id, parameters });
}

/**
 * Where a choice's exec face is: its script, and the two words it takes first.
 * WSL and Hyper-V have none, since Windows cannot run one (`WindowsExec`).
 */
export function execFace(
  runtime: ContainerRuntime,
  { scriptsDir, stateDir }: Pick<ContainerHostOptions, "scriptsDir" | "stateDir">,
): readonly [script: string, command: string, records: string] {
  const { command, driver } = PROGRAMS[runtime];
  return [
    join(scriptsDir, "drivers", driver, "exec.sh"),
    command,
    recordsOf({ runtime, stateDir }),
  ];
}

/**
 * The container, Tart and Windows drivers behind the same host as any other.
 * Their serve face runs in this process, since the packaged app can start no
 * Node program. Their exec face is the shell script each driver itself uses,
 * or for WSL and Hyper-V the face that is called.
 */
export function containerHost(options: ContainerHostOptions): DriverHost {
  const records = recordsOf(options);
  const ledger = new FileLedger(records);
  let made: Runtime;
  let face: DriverHostOptions["driver"];
  if (isWindows(options)) {
    const windows = windowsRuntime(options);
    made = windows;
    face = new WindowsExec(windows, ledger);
  } else {
    made = PROGRAMS[options.runtime].runtime(records, options.questions);
    face = { command: "/bin/sh", args: execFace(options.runtime, options) };
  }
  const driver = new ContainerDriver(made, ledger);
  return new DriverHost({
    driver: face,
    owner: options.owner,
    ...(options.log ? { log: options.log } : {}),
    connect: () => inProcess(driver),
  });
}
