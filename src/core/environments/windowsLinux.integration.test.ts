import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { awkwardWord } from "../../../tests/helpers/awkwardWords";
import { mulberry32 } from "../../../tests/helpers/generatedCalls";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { gitSsh, HyperV, sshLaunch } from "../../../worker-environments/drivers/windows/hyperv.ts";
import { WINDOWS_RUNTIMES } from "../../../worker-environments/drivers/windows/runtimes.ts";
import { CONTAINER_RUNTIMES, isWindowsRuntime } from "../../shared/runsIn";
import { configureGitRoute, hostEnv } from "../hostEnv";
import { containedFile } from "../pi/cardImages";
import { insidePiTools } from "../pi/insideTools";
import { windowsBash } from "../pi/windowsBash";
import { git } from "../workspace/git";
import { configureInsideCopies } from "../workspace/insideCopy";
import { makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { insidePath } from "./insidePaths";
import { DEFAULT_IMAGE } from "./projectBase";
import { type InsideTask, TaskEnvironments } from "./taskEnvironments";

/**
 * A task on a Windows PC whose commands run in a Linux, from open to close,
 * with the real runtime, Git Bash and git. INF-18979's goal: "a project on a
 * Windows PC can run a task in a Linux environment with the working copy
 * inside", where "paths differ between Windows and Linux".
 * `INFINITARY_WINDOWS_RUNTIME` names the runtime, on a computer that has it
 * (docs/worker-environments.md, "The kit on every change"). A test run is closed
 * to the network, so `WORKENV_DRIVER_STATE` names a driver's folder that already
 * holds the images, and only a task's Linux reaches out.
 */

const RUNTIME = CONTAINER_RUNTIMES.filter(isWindowsRuntime).find(
  (one) => one === process.env.INFINITARY_WINDOWS_RUNTIME,
);
const TASK = "t1";
/** A real runtime unpacks the image on the first open (docs/test-cohorts.md). */
const OPEN_MS = 8 * 60_000;
vi.setConfig({ testTimeout: 60_000, hookTimeout: OPEN_MS });

const neverFailed = (caught: unknown) => {
  throw caught;
};

describe.skipIf(process.platform !== "win32" || !RUNTIME)("a task in a Windows PC's Linux", () => {
  let root: string;
  let repo: string;
  let base: string;
  let cwd: string;
  let evidence: string;
  let temp: string;
  let here: TaskEnvironments;
  let opened: Awaited<ReturnType<TaskEnvironments["open"]>>;
  const logged: string[] = [];

  /** As a crewmate's shell command starts on Windows: Git Bash runs the file that stands in for bash. */
  async function run(command: string, folder = cwd): Promise<string> {
    const child = spawn(windowsBash() as string, [opened.enter, "-c", `{ ${command}\n} 2>&1`], {
      cwd: folder,
      env: {
        ...hostEnv(),
        GIT_AUTHOR_NAME: 'Crew "one" $HOME',
        GIT_AUTHOR_EMAIL: "crew@example.test",
        GIT_COMMITTER_NAME: "Crew",
        GIT_COMMITTER_EMAIL: "crew@example.test",
      },
      windowsHide: true,
    });
    const ended = new Promise((done) => child.once("close", done));
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)]);
    expect(await ended, out + err).toBe(0);
    return out;
  }

  beforeAll(async () => {
    root = join(realpathSync.native(scratchDir("windows-linux-")), "It's a folder");
    repo = join(root, "website");
    mkdirSync(repo, { recursive: true });
    await git(repo, ["init", "--quiet", "-b", "main"]);
    writeFileSync(join(repo, "page.html"), "<p>Before</p>\n");
    writeFileSync(join(repo, ".gitignore"), "build/\n");
    await git(repo, ["add", "-A"]);
    const me = ["-c", "user.name=Crew", "-c", "user.email=crew@example.test"];
    await git(repo, [...me, "commit", "--quiet", "-m", "base"]);
    await git(repo, ["branch", "inf/task"]);
    base = await git(repo, ["rev-parse", "main"]);
    const folder = join(root, "tasks", TASK);
    cwd = join(folder, "copy");
    mkdirSync(folder, { recursive: true });
    await makeTaskClone({ cwd, repoDir: repo, branch: "inf/task", taskId: TASK });
    evidence = join(folder, "evidence");
    temp = join(folder, "temp");
    for (const one of [evidence, temp]) mkdirSync(one);

    writeFileSync(join(root, "key"), "the-tasks-key\n");
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    await new Promise((done) => server.close(done));
    configureGitRoute({
      endpoint: `http://127.0.0.1:${port}`,
      helper: "/unused",
      hosts: () => ["github.com"],
      resetHosts: () => ["github.com"],
      taskKey: () => join(root, "key"),
      fetchKey: () => join(root, "key"),
      operationKey: () => ({ file: "", done: () => {} }),
    });
    here = new TaskEnvironments({
      stateDir: process.env.WORKENV_DRIVER_STATE || join(root, "state"),
      scriptsDir: resolve("worker-environments"),
      owner: "this-app",
      folderOf: (taskId) => join(root, "tasks", taskId),
      runsInside: () => true,
      log: (line) => logged.push(line),
    });
    configureInsideCopies((taskId) => here.copyInside(taskId));
    opened = await here.open({
      taskId: TASK,
      runtime: RUNTIME as NonNullable<typeof RUNTIME>,
      cwd,
      folders: [evidence, temp],
      lent: [temp],
    });
  }, OPEN_MS);

  afterAll(async () => {
    await here?.close(TASK).catch(() => {});
    here?.dispose();
    configureInsideCopies(undefined);
    configureGitRoute(undefined);
    if (logged.length) console.error(logged.join("\n"));
  });

  it("runs a command in Linux, in the working copy, with its words as they were written", async () => {
    expect(await run(`uname -s; pwd; printf '%s|' "a  b" 'C:\\x' /c/x "$GIT_AUTHOR_NAME"`)).toBe(
      `Linux\n${insidePath(cwd)}\na  b|C:\\x|/c/x|Crew "one" $HOME|`,
    );
    // Git Bash itself cuts the words it is started with after some 8,000 characters.
    const long = "x".repeat(7_500);
    expect(await run(`printf %s '${long}' | wc -c`)).toMatch(/^\s*7500\s*$/);
    expect(await run("pwd", join(cwd, ".git"))).toBe(`${insidePath(cwd)}/.git\n`);
  });

  // docs/worker-environments.md, "The exec face": a command's words and variables reach it as given.
  // Formal verification (property test): `launchWords.integration.test.ts` names the rule, and what
  // only Windows can show is here: how its programs join and split a command line. Seed 18979.
  it("gives a command its words and values, when Windows itself starts it", async () => {
    const rng = mulberry32(18979);
    const word = () => awkwardWord(rng);
    const inside = (await here.insideOf(TASK)) as InsideTask;
    const one = async () => {
      const values = { FIRST: word(), SECOND: word() };
      const words = Array.from({ length: 1 + Math.floor(rng() * 5) }, word);
      const said = 'printf "%s\\0" "$FIRST" "$SECOND" "$@"';
      const { child, ended } = await inside.exec(["/bin/sh", "-c", said, "me", ...words], values);
      child.stdin?.end();
      const [out] = await Promise.all([text(child.stdout as Readable), ended]);
      expect(out.split("\0").slice(0, -1)).toEqual([...Object.values(values), ...words]);
    };
    for (let turn = 0; turn < 20; turn++) await Promise.all([one(), one(), one()]);
  });

  // The standard's rule 6: a command that never ran, or whose environment went away, is never the
  // command's own failure. ssh gives 255 for a lost connection, and a command can end so by itself.
  it("tells a command's own end from a lost connection to it", async () => {
    const inside = (await here.insideOf(TASK)) as InsideTask;
    const own = await inside.exec(["/bin/sh", "-c", "exit 255"]);
    own.child.stdin?.end();
    expect(await own.ended).toEqual({ code: 255, signal: null });
    if (RUNTIME !== "hyperv") return;
    const cut = await inside.exec(["/bin/sh", "-c", "echo up; sleep 60"]);
    await new Promise((up) => cut.child.stdout?.once("data", up));
    const state = join(process.env.WORKENV_DRIVER_STATE || join(root, "state"), RUNTIME);
    const vms = readdirSync(state)
      .map((name) => join(state, name, "kept.json"))
      .filter((file) => existsSync(file))
      .map((file) => JSON.parse(readFileSync(file, "utf8")).more.vm as string);
    expect(vms).toHaveLength(1);
    // The program that carries ssh's bytes to this machine, and no other's.
    const cuts = `Get-CimInstance Win32_Process -Filter "Name='hvc.exe'" | Where-Object { $_.CommandLine -like '*${vms[0]}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`;
    execFileSync("powershell.exe", ["-NoProfile", "-Command", cuts], { env: hostEnv() });
    const { failure } = await cut.ended;
    expect(failure).toMatchObject({ kind: "provider", retry: true });
  });

  // The release note's "its commands reach none of the PC's files": a command starts as the outer
  // Linux's root, and a program inside can hold that moment open with the user list it reads.
  it("keeps the process that starts a command from the programs inside", async () => {
    const inside = (await here.insideOf(TASK)) as InsideTask;
    // Opening the pipe to write waits for that process to read, which then waits for the words.
    // The call is ptrace's PTRACE_SEIZE, with which one program takes another over.
    const looks = `mv /etc/passwd /etc/passwd.kept && mkfifo /etc/passwd && echo ready
exec 3>/etc/passwd
takes='exit(syscall($ARGV[1] eq "x86_64" ? 101 : 117, 0x4206, $ARGV[0] + 0, 0, 0) != 0)'
seen=none
for one in /proc/[0-9]*; do
  tr '\\0' '\\n' 2>/dev/null <"$one/cmdline" | grep -qx '.*/exec[.]pl' || continue
  if perl -e "$takes" "\${one#/proc/}" "$(uname -m)"; then seen=open; else seen=shut; fi
done
mv -f /etc/passwd.kept /etc/passwd
cat /etc/passwd >&3
echo "$seen"`;
    const program = await inside.exec(["/bin/sh", "-c", looks]);
    program.child.stdin?.end();
    const said = text(program.child.stdout as Readable);
    await new Promise((ready) => program.child.stdout?.once("data", ready));
    const started = await inside.exec(["true"]);
    started.child.stdin?.end();
    expect(await started.ended).toEqual({ code: 0, signal: null });
    await program.ended;
    expect(await said).toBe("ready\nshut\n");
  });

  it("has the network its project allows, with an address and a way out", async () => {
    const routes = (await run("cat /proc/net/route")).split("\n").map((row) => row.split("\t"));
    expect(routes.filter(([, to, gateway]) => to === "00000000" && gateway !== to)).toHaveLength(1);
  });

  it("reads and writes the files inside with a crewmate's file tools", async () => {
    const inside = opened.inside as NonNullable<typeof opened.inside>;
    const give = () => inside.files.give();
    const tools = insidePiTools(cwd, { start: inside.start, give }, () => []);
    const call = async (name: string, input: Record<string, unknown>) => {
      const tool = tools.find((one) => one.name === name);
      const answer = await tool?.execute("c1", input as never, undefined, undefined, {} as never);
      return (answer?.content ?? []).map((part) => ("text" in part ? part.text : "")).join("\n");
    };
    await call("write", { path: "notes/10:30.md", content: "needle\n" });
    await call("write", { path: join(cwd, "notes", "windows.md"), content: "needle two\n" });
    await call("write", { path: `${insidePath(cwd)}/notes/linux.md`, content: "none\n" });
    expect(await call("write", { path: "/home/crew.md", content: "mine\n" })).toContain(
      "to /home/crew.md",
    );
    expect(await run("cat /home/crew.md")).toBe("mine\n");
    await expect(call("read", { path: "/home/none.md" })).rejects.toThrow("/home/none.md");
    expect(await run("ls notes; cat 'notes/10:30.md'")).toBe(
      "10:30.md\nlinux.md\nwindows.md\nneedle\n",
    );
    expect(existsSync(join(cwd, "notes"))).toBe(false);
    expect(await call("read", { path: "notes/10:30.md" })).toContain("needle");
    const found = await call("grep", { pattern: "needle" });
    expect(found).toContain("notes/10:30.md:1: needle");
    expect(found).toContain("notes/windows.md:1: needle two");
    expect((await call("ls", { path: "notes" })).split("\n").sort()).toEqual([
      ...["10:30.md", "linux.md", "windows.md"],
    ]);
    await run("rm -r notes");
  });

  it("gives an app command the files it names in either form, and gives back what it writes", async () => {
    const card = `${insidePath(temp)}/card.html`;
    const picture = `${insidePath(cwd)}/build/page.png`;
    await run(
      `mkdir build; printf png >build/page.png; printf shot >"${insidePath(evidence)}/10:30.png"; printf '<img src="%s">\\n' "${picture}" >"${card}"`,
    );
    const { files } = opened.inside as NonNullable<typeof opened.inside>;
    const read = await files.around(
      JSON.stringify({ command: `infinitary-card-axi emit --body-file "${card}"` }),
      async () => {
        writeFileSync(join(temp, "log.txt"), "a log");
        return [join(temp, "card.html"), join(cwd, "build", "page.png")].map((path) =>
          readFileSync(path, "utf8"),
        );
      },
      () => `Saved to ${join(temp, "log.txt")}.`,
      neverFailed,
    );
    expect(read).toEqual([`<img src="${picture}">\n`, "png"]);
    // Windows allows no colon in a name, and shows its own letter for one.
    expect(readFileSync(join(evidence, "10\uf03a30.png"), "utf8")).toBe("shot");
    // A card's body names its picture as the crewmate's shell does.
    const shown = `${insidePath(evidence)}/10:30.png`;
    const file = await containedFile(shown, { worktree: cwd, evidence }, "Card picture refused");
    expect(readFileSync(file, "utf8")).toBe("shot");
    expect(await run(`cat "${insidePath(temp)}/log.txt"`)).toBe("a log");
  });

  it("brings the work home as a commit on the task's base, and leaves nothing after its close", async () => {
    await run(
      "echo '<p>After</p>' >page.html; git commit -qam inside; echo note >note.txt; printf '#!/bin/sh\\n' >run; chmod +x run; git add run; git commit -qm run",
    );
    expect(readFileSync(join(cwd, "page.html"), "utf8")).toContain("Before");
    await syncTaskClone(cwd);
    expect(await git(repo, ["log", "--format=%s", `${base}..inf/task`])).toBe("run\ninside");
    expect(await git(repo, ["log", "-1", "--format=%an", "inf/task"])).toBe('Crew "one" $HOME');
    expect(await git(repo, ["show", "inf/task:page.html"])).toBe("<p>After</p>");
    expect(await git(repo, ["ls-tree", "inf/task", "run"])).toMatch(/^100755 /);
    expect(await git(cwd, ["status", "--porcelain"])).toBe("?? note.txt");

    await run(`echo late >late.txt; echo proof >"${insidePath(evidence)}/proof.txt"`);
    await here.close(TASK);
    expect(readFileSync(join(evidence, "proof.txt"), "utf8")).toBe("proof\n");
    // Git for Windows ends a text file's lines as the person set it to.
    expect(readFileSync(join(cwd, "late.txt"), "utf8")).toMatch(/^late\r?\n$/);
    expect(await here.sweep(() => false)).toEqual([]);
    expect(await here.copyInside(TASK)).toBeUndefined();
  });
});

const GUEST = new URL(`${pathToFileURL(resolve("worker-environments/drivers/windows/guest"))}/`);

const newContainer = (script: string) => ({
  name: `workenv-${randomUUID().replaceAll("-", "")}`,
  image: DEFAULT_IMAGE,
  os: "linux" as const,
  arch: process.arch === "arm64" ? ("arm64" as const) : ("amd64" as const),
  cpus: 1,
  memoryMiB: 1024,
  network: "none" as const,
  mounts: [],
  env: {},
  labels: {},
  script,
  args: [],
});

// The release note's "your crew's commands reach none of your PC's files": WSL serves them all on a
// socket of Hyper-V's own kind. `refusedCalls.integration.test.ts` names every call that opens one.
it.skipIf(process.platform !== "win32" || !RUNTIME)(
  "refuses the environment's first process and a command a socket to Windows",
  async () => {
    const name = RUNTIME as "wsl" | "hyperv";
    const state = join(process.env.WORKENV_DRIVER_STATE as string, name);
    const runtime = WINDOWS_RUNTIMES[name](state, hostEnv, GUEST);
    // EPERM twice: for a socket of kind 40, and for io_uring, through which one opens unseen.
    const asks = `perl -MSocket -e 'print socket(my $s, 40, SOCK_STREAM, 0) ? 0 : $! + 0, " ", syscall(425, 1, 0) < 0 ? $! + 0 : 0, "\\n"'`;
    const made = newContainer(`${asks} >/new; mv /new /said; while :; do sleep 60; done`);
    await runtime.create(made);
    try {
      await runtime.start(made.name);
      const both = `until [ -e /said ]; do sleep 0.1; done; cat /said; ${asks}`;
      expect((await runtime.run(made.name, both)).stdout).toBe("1 1\n1 1\n");
    } finally {
      await runtime.remove(made.name);
    }
  },
  OPEN_MS,
);

// Bug: Windows' refusal of an account outside the Hyper-V Administrators read as no answer at all, so
// nobody was told the step only a person can take. `runas` at this level leaves the groups out of a program's rights.
it.skipIf(process.platform !== "win32" || RUNTIME !== "hyperv")(
  "says that an account Hyper-V refuses needs access",
  async () => {
    const folder = scratchDir("no-access-");
    const said = join(folder, "said");
    const driver = pathToFileURL(resolve("worker-environments/drivers/windows/hyperv.ts")).href;
    writeFileSync(
      join(folder, "ask.mjs"),
      `import { renameSync, writeFileSync } from "node:fs";
import { HyperV } from ${JSON.stringify(driver)};
const answer = await new HyperV("", "", () => process.env).host().catch((error) => error.failure ?? String(error));
writeFileSync("part", JSON.stringify(answer));
renameSync("part", "said");\n`,
    );
    writeFileSync(
      join(folder, "ask.cmd"),
      `@cd /d "%~dp0"\r\n@"${process.execPath}" ask.mjs 2> failed\r\n`,
    );
    execFileSync("runas.exe", ["/trustlevel:0x20000", join(folder, "ask.cmd")], { env: hostEnv() });
    await vi.waitUntil(() => existsSync(said), { timeout: 50_000, interval: 200 });
    expect(JSON.parse(readFileSync(said, "utf8"))).toMatchObject({ field: "access", retry: false });
  },
);

// Bug: as Git's ssh ended, it told its way there to hang up, and that ended every program whose
// parent once had the same number. The number is not ours to choose, so a child stands for them here.
it.skipIf(process.platform !== "win32" || RUNTIME !== "hyperv")(
  "ends no other program with a command in a Hyper-V machine",
  async () => {
    const ssh = gitSsh(hostEnv()) as string;
    const windows = scratchDir("ssh-end-");
    mkdirSync(join(windows, "System32"));
    copyFileSync(process.execPath, join(windows, "System32", "hvc.exe"));
    // Node run as `hvc.exe nc ...` starts the file `nc`. It says what no ssh server does, so ssh ends first.
    const bystander = join(windows, "bystander");
    writeFileSync(
      join(windows, "nc"),
      `const { pid } = require("node:child_process").spawn(${JSON.stringify(join(dirname(ssh), "sleep.exe"))}, ["30"], { detached: true, stdio: "ignore", windowsHide: true });
require("node:fs").writeFileSync(${JSON.stringify(bystander)}, String(pid));
setTimeout(() => process.stdout.write("\\0\\n"), 1000);
setTimeout(() => process.exit(), 4000);\n`,
    );
    const launch = sshLaunch({ ssh, vm: "none", key: join(windows, "key") }, windows, ["true"]);
    const child = spawn(launch.command, launch.args, { cwd: windows, env: hostEnv() });
    const said = text(child.stderr);
    const code = await new Promise((done) => child.once("close", done));
    const pid = Number(readFileSync(bystander, "utf8"));
    try {
      expect(code, await said).toBe(255);
      await new Promise((done) => setTimeout(done, 2_000));
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      try {
        process.kill(pid);
      } catch {}
    }
  },
);

// Bug: a power cut as a new machine lays its files left a Linux that never answered again.
it.skipIf(process.platform !== "win32" || RUNTIME !== "hyperv")(
  "starts a Hyper-V machine whose first boot was cut off",
  async () => {
    const state = join(process.env.WORKENV_DRIVER_STATE as string, "hyperv");
    const runtime = new HyperV(state, GUEST, hostEnv);
    const made = newContainer("while :; do sleep 60; done");
    const { name } = made;
    await runtime.create(made);
    try {
      const { vm } = JSON.parse(readFileSync(join(state, name, "kept.json"), "utf8")).more;
      const key = join(state, name, "disk", "key");
      const at = { ssh: gitSsh(hostEnv()) as string, vm, key };
      const looks = sshLaunch(at, process.env.SystemRoot as string, ["ls", "-d", "/env"]);
      const started = runtime.start(name);
      const laying = () =>
        new Promise<boolean>((said) => {
          const look = spawn(looks.command, looks.args, { env: hostEnv(), stdio: "ignore" });
          look.once("close", (code) => said(code === 0));
        });
      await vi.waitUntil(laying, { timeout: 120_000, interval: 200 });
      const cut = `Stop-VM -VM (Get-VM -Id ${vm}) -TurnOff -Force`;
      execFileSync("powershell.exe", ["-NoProfile", "-Command", cut], { env: hostEnv() });
      await started;
      expect((await runtime.run(name, "node -p 1+1")).stdout.trim()).toBe("2");
    } finally {
      await runtime.remove(name);
    }
  },
  OPEN_MS,
);

// Bug: a machine turned itself off as its lease ended, ssh waited for good for a word from it, and the
// close of its task waited with it.
it.skipIf(process.platform !== "win32" || RUNTIME !== "hyperv")(
  "ends a command whose Hyper-V machine turned itself off",
  async () => {
    const state = join(process.env.WORKENV_DRIVER_STATE as string, "hyperv");
    const runtime = new HyperV(state, GUEST, hostEnv);
    const made = newContainer("while :; do sleep 60; done");
    const { name } = made;
    await runtime.create(made);
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await runtime.start(name);
      const { vm } = JSON.parse(readFileSync(join(state, name, "kept.json"), "utf8")).more;
      const key = join(state, name, "disk", "key");
      const at = { ssh: gitSsh(hostEnv()) as string, vm, key };
      const off = "systemctl poweroff --force --no-block; sleep 600";
      const launch = sshLaunch(at, process.env.SystemRoot as string, ["sh", "-c", off]);
      child = spawn(launch.command, launch.args, { env: hostEnv(), stdio: "ignore" });
      let ended: number | null | undefined;
      child.once("close", (code) => (ended = code));
      await vi.waitUntil(() => ended !== undefined, { timeout: 120_000, interval: 200 });
      expect(ended).toBe(255);
      expect(await runtime.inspect(name)).toMatchObject({ running: false });
    } finally {
      child?.kill();
      await runtime.remove(name);
    }
  },
  OPEN_MS,
);
