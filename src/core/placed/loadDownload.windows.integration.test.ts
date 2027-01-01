import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel } from "../axi/channel";
import { hostEnv } from "../hostEnv";
import { windowsBash } from "../pi/windowsBash";
import { forkChildProcess } from "../sql/forkChildProcess";
import { LoadLine } from "./loadLine";

// A hosted Windows machine can stall every program it starts for seconds (loadCancel.windows.integration.test.ts).
vi.setConfig({ testTimeout: 120_000 });

// On Windows only Git Bash starts its own programs, so a download's relay serves beside the
// program instead of starting it (docs/paced-downloads.md, "Starting one").
// Fixture: the real launcher and wrapper under Git Bash, the real task channel, and a stand-in
// relay that gives one variable and says when its input closed.
// Failure: a program that starts without the relay's variables, loses its arguments, input or exit
// status, or leaves the relay running behind it.

const windows = process.platform === "win32";
const AXI_BIN = resolve(__dirname, "../../../resources/axi-bin");
const LAUNCHER = join(AXI_BIN, "infinitary-load-axi").replace(/\\/g, "/");
let entry: string;
const stops: (() => unknown)[] = [];
beforeAll(async () => {
  if (windows) entry = await bundleAxiProcess();
}, 120_000);
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const RELAY = `#!/bin/sh
[ "$1" = pace ] && [ "$#" = 2 ] || exit 90
printf 'INFINITARY_DOWNLOAD_PACED=1\\nhttps_proxy=http://a b\\n\\n'
cat > /dev/null
echo closed > "\${0%/*}/ended"
`;

describe.skipIf(!windows)("a download that gives way on Windows", () => {
  it.each([
    { kind: "a native program", program: process.execPath, file: "payload.js" },
    { kind: "a Git Bash script", program: "/usr/bin/bash", file: "payload.sh" },
  ])("runs $kind beside its relay, which ends with it", async ({ program, file }) => {
    const bash = windowsBash();
    if (!bash) throw new Error("this Windows has no Git Bash");
    const dir = scratchDir("infinitary-windows-download-");
    const relay = join(dir, "relay");
    writeFileSync(relay, RELAY);
    const payload = join(dir, file).replace(/\\/g, "/");
    writeFileSync(
      payload,
      file.endsWith(".js")
        ? "let said='';process.stdin.on('data',(d)=>{said+=d}).on('end',()=>{console.log(process.env.https_proxy,process.argv[2],said.trim());process.exitCode=6})"
        : 'read -r said\necho "$https_proxy $1 $said"\nexit 6\n',
    );
    const line = new LoadLine({
      stateFile: join(dir, "load.json"),
      downloads: { relay: () => relay, away: () => false },
    });
    stops.push(() => line.dispose());
    const channel = await AxiChannel.open({
      spawner: forkChildProcess(entry),
      binDir: AXI_BIN,
      version: "9.9.9-test",
      keysDir: join(dir, "keys"),
    });
    stops.push(() => channel.close());
    const shell = channel.grant("download", { load: line.forTask("download") });
    const child = spawn(bash, [LAUNCHER, "run", "--download", "--", program, payload, "c d"], {
      cwd: dir,
      env: hostEnv(shell.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      errors += chunk.toString();
    });
    child.stdin.end("typed\n");
    const [code] = await once(child, "close");
    expect([code, output.trim(), errors]).toEqual([6, "http://a b c d typed", ""]);
    expect(existsSync(join(dir, "ended"))).toBe(true);
    expect(readFileSync(join(dir, "downloads", "presence"), "utf8")).toMatch(/^in-use \d+\n$/);
    expect(line.snapshot().runs).toEqual([]);
  });
});
