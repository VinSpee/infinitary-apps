import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { TerminalReader } from "@shared/terminalReader";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { readyNodePty } from "../../../scripts/ready-node-pty";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { startStepTerminal } from "./stepTerminal";
import { Terminals } from "./terminals";

// A step's command in a real pseudoterminal of this system's, on each of the
// three the app runs on (docs/terminals.md, "A step in its card").

beforeAll(() => readyNodePty());

const windows = process.platform === "win32";

function step(
  posix: string,
  powershell: string,
  extra: { folder?: string; version?: string } = {},
) {
  return {
    run: {
      runId: randomUUID(),
      task: "t1",
      generation: 1,
      title: "Rebuild",
      command: windows ? powershell : posix,
      ...extra,
    },
    cols: 80,
    rows: 10,
  };
}

async function started(ask: ReturnType<typeof step>) {
  const terminals = new Terminals();
  const answer = await startStepTerminal(terminals, ask, hostEnv({ SHELL: "/bin/sh" }));
  const { runId } = ask.run;
  const reader = new TerminalReader(ask);
  let seen = "";
  const until = async (words: string) => {
    expect(answer).toEqual({ status: "started" });
    for (let reads = 0; reads < 200 && !seen.includes(words); reads++) {
      const next = await terminals.read(reader.next(runId, 500));
      if (next.state === "gone") break;
      seen += reader.take(next)?.data ?? "";
    }
    expect(seen).toContain(words);
  };
  return { terminals, answer, runId, until, seen: () => seen };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("a step's command in a terminal of the app's own", () => {
  it("answers a hidden prompt, and returns the exit status and output without what was typed", async () => {
    const folder = scratchDir("infinitary-terminal-");
    const { terminals, runId, until } = await started(
      step(
        `printf 'Password: '; stty -echo; read -r p; stty echo; echo; printf 'Name: '; read -r n; echo "got \${#p} in $(pwd)"; exit 3`,
        `$p = Read-Host -AsSecureString 'Password'; $n = Read-Host 'Name'; Write-Output "got $($p.Length) in $(Get-Location)"; exit 3`,
        { folder },
      ),
    );
    await until("Password: ");
    terminals.type(runId, "hunter2hunter2\r");
    await until("Name: ");
    terminals.type(runId, "ferdinand\r");
    await until("got 14 in ");
    const end = await terminals.ended(runId);
    expect(end).toMatchObject({ status: "ran", exit: 3 });
    const { output } = end as { output: string };
    expect(output).toContain("got 14 in ");
    expect(output).toContain("Name:");
    expect(output).not.toMatch(/hunter2|ferdinand/);
  }, 60_000);

  it("stops a command on Control+C and reports it failed", async () => {
    const { terminals, runId, until } = await started(
      step("echo ready; sleep 60", "Write-Output ready; Start-Sleep 60"),
    );
    await until("ready");
    terminals.type(runId, "\x03");
    const end = await terminals.ended(runId);
    expect(end.status).toBe("ran");
    expect(end).not.toHaveProperty("exit", 0);
  }, 60_000);

  it("tells the command the size a window chose", async () => {
    const { terminals, runId, until } = await started(
      step("read -r _; stty size; exit 0", '$null = Read-Host; "$([Console]::WindowWidth) wide"'),
    );
    terminals.resize(runId, { cols: 61, rows: 17 });
    terminals.type(runId, "\r");
    await until(windows ? "61 wide" : "17 61");
    expect(await terminals.ended(runId)).toMatchObject({ status: "ran", exit: 0 });
  }, 60_000);

  it("is heard and read from the moment it is asked, and runs once however often it is", async () => {
    const folder = scratchDir("infinitary-terminal-");
    const ask = step("echo ran >> receipt; echo done", "Add-Content receipt ran; 'done'", {
      folder,
    });
    const terminals = new Terminals();
    const start = () => startStepTerminal(terminals, ask, hostEnv({ SHELL: "/bin/sh" }));
    // A link that drops now parts the first start from its answer: what follows cannot wait for it.
    const first = start();
    const read = terminals.read(new TerminalReader(ask).next(ask.run.runId, 0));
    const ended = terminals.ended(ask.run.runId);
    expect(await Promise.all([start(), first])).toEqual([
      { status: "started" },
      { status: "started" },
    ]);
    expect((await read).state).not.toBe("gone");
    expect(await ended).toMatchObject({ status: "ran", exit: 0, output: "done" });
    expect(readFileSync(join(folder, "receipt"), "utf8").trim()).toBe("ran");
  }, 60_000);

  it("ends a live command as the app quits, starting no program to do it", async () => {
    // The module object itself, which node-pty reads `fork` from.
    const fork = vi.spyOn(createRequire(import.meta.url)("node:child_process"), "fork");
    const { terminals, until, seen } = await started(
      step('echo "pid <$$>"; sleep 600', 'Write-Output "pid <$PID>"; Start-Sleep 600'),
    );
    await until(">");
    const pid = Number(/pid <(\d+)>/.exec(seen())?.[1]);
    terminals.dispose();
    await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false);
    expect(fork).not.toHaveBeenCalled();
    fork.mockRestore();
  }, 60_000);

  it("starts nothing where the step's folder is missing or at another version", async () => {
    const folder = scratchDir("infinitary-terminal-");
    writeFileSync(join(folder, "kept"), "");
    const missing = await started(step("touch ran", "echo", { folder: join(folder, "none") }));
    expect(missing.answer).toMatchObject({ status: "not-run", reason: "folder-missing" });
    const other = await started(step("touch ran", "echo", { folder, version: "0".repeat(40) }));
    expect(other.answer).toMatchObject({ status: "not-run", reason: "folder-version" });
    expect(await other.terminals.ended(other.runId)).toEqual(other.answer);
  });
});
