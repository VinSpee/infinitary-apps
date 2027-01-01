import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FileLedger, nameOf } from "../../worker-environments/drivers/container/ledger.ts";
import { WindowsExec } from "../../worker-environments/drivers/windows/exec.ts";
import { Wsl } from "../../worker-environments/drivers/windows/wsl.ts";
import { scratchDir } from "../helpers/scratchDirs";

// Intent: the plan's "a command that could not run is told apart from one that failed", and a task's
// work is never called gone while it is there (worker-environments/README.md, "The exec face"). Found on
// a Windows machine: while WSL makes or removes one distribution, a look for another one by its name, or
// for the list, fails with the words below, 26 times in 2,958 commands, and none of them ran.
// Not reached: WSL itself, which the conformance kit runs against.

// Integration budget (docs/test-cohorts.md): some 40 short real processes.
vi.setConfig({ testTimeout: 30_000 });

const ID = "5a1c0e7b-3f0d-4b52-9d3e-6c1f0a2b4d18";
const SAID = [
  "There is no distribution with the supplied name.",
  "Error code: Wsl/Service/ReadDistroConfig/WSL_E_DISTRO_NOT_FOUND",
].join("\r\n");

/** A WSL that is busy for its next `busy` looks at every distribution, and never for one asked by its id. */
const WSL = `#!/bin/sh
case "$1" in
--version) echo "WSL version: 2.6.1.0"; exit 0 ;;
--distribution-id) [ "$2" = "${ID}" ] && exit 0; exit 255 ;;
esac
left=$(cat "$FAKE/busy")
if [ "$left" -gt 0 ]; then
  echo $((left - 1)) >"$FAKE/busy"
  cat "$FAKE/said"
  exit 255
fi
[ "$1" = --list ] && cat "$FAKE/running"
exit 0
`;

function oneRunning(busy: number) {
  const folder = scratchDir("wsl-busy-");
  const bin = join(folder, "bin");
  const records = join(folder, "records");
  const id = "task";
  const name = nameOf(id);
  mkdirSync(bin);
  mkdirSync(join(records, name, "disk"), { recursive: true });
  writeFileSync(join(bin, "wsl.exe"), WSL);
  chmodSync(join(bin, "wsl.exe"), 0o755);
  writeFileSync(join(folder, "busy"), String(busy));
  writeFileSync(join(folder, "said"), `${SAID}\r\n`);
  writeFileSync(join(folder, "running"), `Ubuntu\r\n${name}\r\n`);
  writeFileSync(join(records, name, "disk", "ext4.vhdx"), "");
  writeFileSync(join(records, name, "started"), "");
  const more = { network: "none", id: ID };
  writeFileSync(join(records, name, "kept.json"), JSON.stringify({ labels: { task: "1" }, more }));
  const env = () => ({
    ...process.env,
    FAKE: folder,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  });
  const wsl = new Wsl(records, new URL("file:///none/"), env);
  return { wsl, id, name, records, folder };
}

describe.skipIf(process.platform === "win32")("a WSL that is busy with other distributions", () => {
  it("does not make a running environment look stopped or gone", async () => {
    const { wsl, name } = oneRunning(3);
    expect((await wsl.inspect(name))?.running).toBe(true);
  });

  it("does not make a stopped environment look gone", async () => {
    const { wsl, name, folder } = oneRunning(3);
    writeFileSync(join(folder, "running"), "");
    expect((await wsl.inspect(name))?.running).toBe(false);
  });

  it("still tells an environment somebody removed with WSL's own command", async () => {
    const { wsl, name, folder, records } = oneRunning(0);
    writeFileSync(join(folder, "running"), "");
    rmSync(join(records, name, "disk", "ext4.vhdx"));
    expect(await wsl.inspect(name)).toBeUndefined();
  });

  it("does not keep a command from starting", async () => {
    const { wsl, name, folder } = oneRunning(1);
    const launch = (await wsl.opened(name))(["true"], {});
    const env = { ...process.env, ...launch.env, FAKE: folder };
    const { status } = spawnSync(join(folder, "bin", launch.command), launch.args, { env });
    expect(status).toBe(0);
  });
});

const NO_LAUNCH = { command: "wsl.exe", args: [], env: {} };

describe.skipIf(process.platform === "win32")("whose failure a command's end was", () => {
  it.each([
    ["wsl.exe's own end is the provider's, and the same command may work later", 2 ** 32 - 1, true],
    ["a command's own 255 is not", 255, undefined],
  ])("%s", async (_, code, retry) => {
    const { wsl, id, records } = oneRunning(0);
    const ledger = new FileLedger(records);
    await ledger.mark(id, "made");
    const failure = await new WindowsExec(wsl, ledger).failure(id, code, NO_LAUNCH);
    expect(failure?.retry).toBe(retry);
    expect(failure?.kind).toBe(retry && "provider");
  });
});
