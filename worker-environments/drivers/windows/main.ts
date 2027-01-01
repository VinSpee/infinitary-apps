import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { startThrough } from "../../lib/client.ts";
import { EnvironmentError, type Failure, refused } from "../../lib/protocol.ts";
import { serve } from "../../lib/serve.ts";
import { ContainerDriver } from "../container/driver.ts";
import { FileLedger, ledgerFolder } from "../container/ledger.ts";
import { WindowsExec } from "./exec.ts";
import { WINDOWS_RUNTIMES, type WindowsRuntimeName } from "./runtimes.ts";

const USAGE = `node main.ts --runtime wsl|hyperv serve
node main.ts --runtime wsl|hyperv exec [--env NAME]... [--failure-file PATH] ID -- COMMAND...`;

function usage(): never {
  console.error(USAGE);
  process.exit(64);
}

const [flag, name = "", face, ...rest] = process.argv.slice(2);
if (flag !== "--runtime" || !Object.hasOwn(WINDOWS_RUNTIMES, name)) usage();
const folder = ledgerFolder(name);
const runtime = WINDOWS_RUNTIMES[name as WindowsRuntimeName](folder);
const ledger = new FileLedger(folder);

if (face === "serve") {
  await serve(new ContainerDriver(runtime, ledger).handlers(), process.stdin, process.stdout);
} else if (face === "exec") {
  const split = rest.indexOf("--");
  const command = rest.slice(split + 1);
  if (split < 0 || command.length === 0) usage();
  const { values, positionals } = parseArgs({
    args: rest.slice(0, split),
    options: {
      env: { type: "string", multiple: true, default: [] },
      "failure-file": { type: "string" },
    },
    allowPositionals: true,
  });
  const [id, ...others] = positionals;
  if (!id || others.length > 0) usage();
  process.exitCode = await exec(id, command, values.env, values["failure-file"]);
} else usage();

async function exec(id: string, command: string[], names: string[], file?: string) {
  const tell = (failure: Failure): number => {
    const text = JSON.stringify(failure);
    if (file) writeFileSync(file, text);
    else console.error(text);
    return 125;
  };
  try {
    const { child, ended } = await startThrough(
      new WindowsExec(runtime, ledger),
      process.env,
      id,
      command,
      () => valuesOf(names),
      "inherit",
    );
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      process.on(signal, () => child.kill(signal));
    }
    const { code, failure } = await ended;
    return failure ? tell(failure) : (code ?? 1);
  } catch (error) {
    if (error instanceof EnvironmentError) return tell(error.failure);
    throw error;
  }
}

function valuesOf(names: readonly string[]): Record<string, string> {
  const seen = new Set<string>();
  return Object.fromEntries(
    names.map((name) => {
      // To Windows these are one variable, so one of the two would get the other's value.
      if (seen.has(name.toUpperCase())) {
        throw refused(
          `env.${name}`,
          "Windows cannot tell it from another variable of this command",
        );
      }
      seen.add(name.toUpperCase());
      const value = process.env[name];
      if (value === undefined) throw refused(`env.${name}`, "it has no value here");
      return [name, value];
    }),
  );
}
