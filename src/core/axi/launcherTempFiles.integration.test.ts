import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";

vi.setConfig({ testTimeout: 20_000 });

const bin = resolve(__dirname, "../../../resources/axi-bin");

// A run's cancel signals its whole process group (src/core/placed/loadRunCalls.ts), and the
// launcher scripts' mktemp is in that group. A stop that reached mktemp after it made its file
// but before it printed the name left a file no trap knew of: on Linux GNU mktemp names it
// tmp.XXXXXXXXXX in TMPDIR, and a test run's temp root must end empty (tests/helpers/runTempRoot.ts).
// Fixture: each real script with a stand-in mktemp ahead on its search path that makes its file,
// says so, and only then prints the name a second later, so the stop always lands in that gap.
// Failure: the file is still there after the script's group took the stop and ended.

/** Starts `argv` in a group of its own and stops the group once its mktemp has made a file. */
async function stoppedWhileMaking(argv: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const dir = scratchDir("infinitary-launcher-temp-");
  const stand = join(dir, "bin");
  const tmp = join(dir, "tmp");
  const made = join(dir, "made");
  mkdirSync(stand);
  mkdirSync(tmp);
  writeFileSync(
    join(stand, "mktemp"),
    `#!/bin/sh\nf="$TMPDIR/tmp.standin0001"\n: >"$f"\n: >"${made}"\nsleep 1\nprintf '%s\\n' "$f"\n`,
    { mode: 0o755 },
  );
  const [program, ...args] = argv;
  const childEnv = hostEnv({ ...env, TMPDIR: tmp });
  const child = spawn(program ?? "", args, {
    cwd: dir,
    detached: true,
    stdio: "ignore",
    // hostEnv sets PATH itself, so the stand-in goes ahead of the path it chose.
    env: { ...childEnv, PATH: `${stand}:${childEnv.PATH ?? ""}` },
  });
  const ended = once(child, "exit");
  await expect.poll(() => existsSync(made), { timeout: 10_000 }).toBe(true);
  process.kill(-(child.pid ?? 0), "SIGTERM");
  await ended;
  return readdirSync(tmp);
}

describe("a launcher script stopped while its mktemp makes a file", () => {
  it("removes the load wrapper's receipt answer file", async () => {
    const left = await stoppedWhileMaking(
      [
        "/bin/bash",
        join(bin, "infinitary-load-run"),
        "_receipt",
        "stand-in",
        "1",
        `${process.pid}`,
      ],
      {},
    );
    expect(left).toEqual([]);
  });

  it("removes the task command's receipt output file", async () => {
    const dir = scratchDir("infinitary-launcher-key-");
    const key = join(dir, "key");
    writeFileSync(key, "x-stand-in: 1\n", { mode: 0o600 });
    const left = await stoppedWhileMaking(
      [join(bin, "infinitary-load-axi"), "receipt", "--hold", "stand-in"],
      { INFINITARY_AXI_ADDRESS: "127.0.0.1:9", INFINITARY_AXI_KEY: key },
    );
    expect(left).toEqual([]);
  });

  it("removes the person's command header file", async () => {
    const data = scratchDir("infinitary-launcher-door-");
    const door = join(data, "local-door");
    mkdirSync(door);
    writeFileSync(join(door, "address"), "127.0.0.1:9\n");
    writeFileSync(join(door, "pin"), "c3RhbmQtaW4\n");
    writeFileSync(join(door, "key"), "stand-in\n", { mode: 0o600 });
    const left = await stoppedWhileMaking([join(bin, "infinitary-axi"), "tasks"], {
      INFINITARY_DATA: data,
      INFINITARY_AXI_KEY: undefined,
      FM3000_AXI_KEY: undefined,
    });
    expect(left).toEqual([]);
  });
});
