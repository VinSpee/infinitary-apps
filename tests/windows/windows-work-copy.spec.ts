import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:https";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { WORK_DOWNLOAD_ORDER, type WorkDownloadAnswer } from "@shared/workUpdate";
import { startConnection } from "../../src/core/connection/connection";
import type { WorkDeviceVersion } from "../../src/core/connection/connectionTypes";
import { thisDeviceUser } from "../../src/core/devices/deviceUser";
import { joinCommand } from "../../src/core/devices/joinCommand";
import { JoinedHome } from "../../src/core/devices/joinedHome";
import { DevicePairing } from "../../src/core/devices/pairing";
import type { CoreDispatch } from "../../src/core/dispatcher";
import { CoreEventBus } from "../../src/core/events";
import { serviceLabel } from "../../src/core/helper/background";
import { trialPathOf } from "../../src/core/helper/updateTrial";
import { helperWords } from "../../src/core/helper/words";
import { onlyOwnerReaches, readAccessList } from "../../src/core/storage/ownerOnly";
import { promptInput } from "../e2e/prompt";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { type InstalledApp, launchInstalled } from "../installed/installedApp";
import { makeFeedCertificate, removeFeedCertificate, trustSystemStore } from "./updateFeed";
import { installerName, zipName } from "./updateVersions";
import {
  consoleText,
  openConsole,
  ps,
  psList,
  removalEntries,
  runTask,
  screenshot,
  stillRunning,
  topAppProcesses,
  typeInConsole,
  uninstallerOf,
} from "./windowsMachine";

/**
 * A Windows PC's own copy on a fresh Windows PC (docs/helper.md, "A
 * Windows PC's own copy"; docs/windows.md, "The update check"), after the
 * update journey left the newer test version installed. The PC joins a
 * stand-in home with the Devices line for another Windows user, so its work
 * runs the installed app through Task Scheduler, while the installed app's
 * window holds words not yet sent. The home's download order then:
 *
 * 1. keeps that version's published zip, unpacked by Windows' own tar.exe,
 *    as the work's first copy in an owner-only folder under %LOCALAPPDATA%,
 *    registers the entry again to start it, and once the copy reached the
 *    home ends the trial, the window and its words untouched;
 * 2. keeps a copy whose program exits at start, which never reaches the
 *    home: the watcher puts the entry back on the first copy, starts it and
 *    takes the new folder away, and the next hello says the update failed;
 * 3. then the installed version's installer runs as the window's follow
 *    runs it, and the work's copy goes on running through it;
 * 4. removing the PC takes the entry and every copy away, the running
 *    copy's folder once its run ended.
 *
 * The home's orders are the test's own; it never connects to a real home.
 */

const installers = process.env.INFINITARY_UPDATE_INSTALLERS ?? "";
const evidence = process.env.INFINITARY_INSTALLED_EVIDENCE;
const keep = (name: string, text: string) => {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, name), text);
};

test.skip(
  !process.env.INFINITARY_UPDATE_CHANNEL,
  "windows.yml's update check names the channel it checks",
);

/**
 * Read in pieces: the stand-in home shares this process, and a zip of some
 * hundred megabytes read at once holds its connections still long enough for
 * the PC's heartbeat and download to give up on it.
 */
async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Runs a program without holding this process, which also runs the stand-in home. */
function runAside(program: string, args: string[], timeoutMs: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: "ignore", timeout: timeoutMs });
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
}

/** The installed copy's version, as its removal entry in Windows Settings names it. */
function installedVersion(): string | null {
  return ps<string | null>(`
    $entry = Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'Infinitary*' } | Select-Object -First 1
    if ($entry) { [string]$entry.DisplayVersion } else { $null }`);
}

/** Each running `work run`, by the program it runs from, as Windows lists it. */
function workRuns(): { readonly pid: number; readonly path: string }[] {
  return psList<{ pid: number; path: string }>(`
    Get-CimInstance Win32_Process | Where-Object { ([string]$_.CommandLine) -match '\\swork"?\\s+"?run' } | ForEach-Object {
      [pscustomobject]@{ pid = [int]$_.ProcessId; path = [string]$_.ExecutablePath }
    }`);
}

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/** A home on this PC's loopback standing in another Windows account's Infinitary, as the installer check's does. */
async function standInHome() {
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(scratchDir("infinitary-windows-home-"), "devices"),
    onProblem: () => {},
    interfaces: () => ({}),
    port,
    ownSid: () => "S-1-5-21-1000000000-1000000000-1000000000-1999",
  });
  const connection = startConnection({
    dispatch: (async (channel) => {
      throw new Error(`Rejected ${channel}`);
    }) as CoreDispatch,
    events: new CoreEventBus(),
    devices: pairing,
    port,
    name: () => "MacBook Pro",
  });
  const reached: string[] = [];
  const inReach = new Set<string>();
  connection.onWorkDevice((contact) => {
    if (contact.contact === "in-reach") {
      reached.push(contact.deviceId);
      inReach.add(contact.deviceId);
    } else inReach.delete(contact.deviceId);
  });
  const versions: WorkDeviceVersion[] = [];
  connection.onWorkVersion((_deviceId, version) => {
    if (version) versions.push(version);
  });
  await connection.settled();
  return {
    port,
    pairing,
    reached,
    inReach,
    versions,
    connection,
    close: async () => {
      await connection.close();
      pairing.dispose();
    },
  };
}

/** Serves each named file over HTTPS on this PC's loopback, with the feed's certificate. */
async function serveFiles(pfx: Buffer, passphrase: string, files: Record<string, string>) {
  const port = await claimedPort();
  const asked: string[] = [];
  const server: Server = createServer({ pfx, passphrase }, (request, response) => {
    const path = new URL(request.url ?? "/", "https://localhost").pathname.slice(1);
    asked.push(`${request.method} /${path}`);
    const file = files[path];
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Length": String(statSync(file).size),
    });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => done());
  });
  return {
    url: (name: string) => `https://localhost:${port}/${name}`,
    asked,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

const within = async (done: () => boolean) => {
  await expect.poll(done, { timeout: 60_000, intervals: [500] }).toBe(true);
};

function closeProcessTree(pid: number): void {
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
}

test("a Windows PC's work keeps its own copy of the home's version, goes back from one that does not start, and the installer leaves it running", async () => {
  test.setTimeout(40 * 60_000);
  const appData = process.env.APPDATA as string;
  const localAppData = process.env.LOCALAPPDATA as string;
  const dataDir = join(appData, "infinitary");
  const workDir = join(dataDir, "work");
  const copiesRoot = join(localAppData, "InfinitaryWork");
  const label = serviceLabel("release");
  const left: string[] = [];
  let removed = false;
  let executable = "";
  let version = "";
  let thumbprint = "";
  let restoreTrust: (() => void) | undefined;
  let files: Awaited<ReturnType<typeof serveFiles>> | undefined;
  let home: Awaited<ReturnType<typeof standInHome>> | undefined;
  let launched: InstalledApp | undefined;
  let openedAt = 0;
  let consolePid = 0;
  let deviceId = "";
  let firstCopy = "";
  let brokenZip = "";
  const unsent = `Words not yet sent ${randomUUID()}`;
  const download = async (name: string, file: string): Promise<WorkDownloadAnswer> =>
    (await home?.connection.ask(
      deviceId,
      WORK_DOWNLOAD_ORDER,
      [{ url: files?.url(name) ?? "", sha256: await sha256(file) }],
      { anyVersion: true },
    )) as WorkDownloadAnswer;
  /** The window opened before the work's updates still runs and still holds its unsent words. */
  const windowGoesOn = async () => {
    const pid = launched?.process.pid ?? 0;
    expect(stillRunning([pid], openedAt)).toEqual([pid]);
    await expect(promptInput((launched as InstalledApp).page)).toHaveValue(unsent);
  };

  try {
    await test.step("the installed app and its zip, served over HTTPS this person trusts, before the work starts", async () => {
      const [entry] = removalEntries();
      if (!entry) throw new Error("no removal entry");
      executable = join(dirname(uninstallerOf(entry)), "Infinitary.exe");
      process.env.INFINITARY_INSTALLED_APP = executable;
      version = installedVersion() ?? "";
      expect(version).not.toBe("");
      const zip = join(installers, zipName(version));
      expect(existsSync(zip)).toBe(true);
      // A copy whose program exits at start, never reaching the home: Windows' own
      // whoami.exe, which refuses the work's arguments.
      const broken = scratchDir("windows-broken-copy-");
      copyFileSync(
        join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"),
        join(broken, "Infinitary.exe"),
      );
      brokenZip = join(scratchDir("windows-broken-zip-"), "broken.zip");
      execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), [
        "-a",
        "-c",
        "-f",
        brokenZip,
        "-C",
        broken,
        "Infinitary.exe",
      ]);
      const work = scratchDir("infinitary-work-copy-feed-");
      const passphrase = randomUUID();
      const made = await makeFeedCertificate(join(work, "feed.pfx"), passphrase, within);
      thumbprint = made.thumbprint;
      // Before the join: Task Scheduler gives the work this person's environment.
      restoreTrust = trustSystemStore();
      files = await serveFiles(made.pfx, passphrase, {
        [zipName(version)]: zip,
        "broken.zip": brokenZip,
      });
    });

    await test.step("the window opens and holds words not yet sent", async () => {
      for (const { pid } of topAppProcesses()) closeProcessTree(pid);
      await expect.poll(() => topAppProcesses().length, { timeout: 30_000 }).toBe(0);
      launched = await launchInstalled({ ownDataDir: dataDir });
      openedAt = Date.now();
      const input = promptInput(launched.page);
      await input.click();
      await input.fill(unsent);
      await expect(input).toHaveValue(unsent);
    });

    await test.step("it joins a home with the Devices line for another Windows user, and Task Scheduler runs the installed app's work", async () => {
      home = await standInHome();
      const { link } = home.pairing.invite({ kind: "work", at: `127.0.0.1:${home.port}` });
      const line = joinCommand({
        for: "another-user",
        link,
        homeName: "MacBook Pro",
        launcher: { executable, args: [] },
        version: "",
        windows: { localAppData },
      });
      consolePid = openConsole(line);
      await expect
        .poll(() => consoleText(consolePid), { timeout: 120_000, intervals: [1_000] })
        .toContain(helperWords.prompt.trim());
      expect(typeInConsole(consolePid, "yes")).toBe(true);
      await expect.poll(() => new JoinedHome(workDir).read(), { timeout: 120_000 }).not.toBeNull();
      const [device] = home.pairing.list();
      deviceId = device?.id ?? "";
      expect(deviceId).not.toBe("");
      await expect.poll(() => home?.reached.includes(deviceId), { timeout: 180_000 }).toBe(true);
      const task = runTask(label);
      keep("work-copy-task-installed.json", JSON.stringify(task, null, 2));
      expect(same(task?.execute, executable)).toBe(true);
      await expect
        .poll(() => workRuns().map((run) => run.path.toLowerCase()), { timeout: 60_000 })
        .toEqual([executable.toLowerCase()]);
      await windowGoesOn();
    });

    await test.step("the home's download order keeps its version's zip as the work's first copy, in an owner-only folder under %LOCALAPPDATA%, and Task Scheduler starts it", async () => {
      const reachedBefore = home?.reached.length ?? 0;
      const answer = await download(zipName(version), join(installers, zipName(version)));
      keep("work-copy-first-answer.json", JSON.stringify(answer, null, 2));
      expect(answer).toMatchObject({ restarts: true });
      const task = runTask(label);
      keep("work-copy-task-first.json", JSON.stringify(task, null, 2));
      firstCopy = task?.execute ?? "";
      expect(firstCopy.toLowerCase().startsWith(`${copiesRoot.toLowerCase()}\\`)).toBe(true);
      expect(firstCopy.toLowerCase()).not.toContain("\\programs\\infinitary");
      expect(task?.arguments).toBe("work run --background");
      const installed = JSON.parse(readFileSync(join(workDir, "installed.json"), "utf8"));
      keep("work-copy-installed-first.json", JSON.stringify(installed, null, 2));
      expect(same(installed.app, firstCopy)).toBe(true);
      const me = await thisDeviceUser({ platform: "win32" });
      if (!me || !("sid" in me)) throw new Error("Windows did not say which user this is");
      const sddl = ps<string>("(Get-Acl -LiteralPath $env:COPIES).Sddl", { COPIES: copiesRoot });
      keep("work-copy-folder-access.txt", sddl);
      expect(onlyOwnerReaches(readAccessList(sddl), me.sid)).toBe(true);
      // The new copy reaches the home, which ends its trial; what was set aside goes.
      await expect
        .poll(() => workRuns().map((run) => run.path.toLowerCase()), { timeout: 180_000 })
        .toEqual([firstCopy.toLowerCase()]);
      await expect
        .poll(() => home?.reached.length ?? 0, { timeout: 180_000 })
        .toBeGreaterThan(reachedBefore);
      await expect.poll(() => existsSync(trialPathOf(workDir)), { timeout: 120_000 }).toBe(false);
      await expect
        .poll(() => existsSync(join(workDir, "app", "before-update")), { timeout: 120_000 })
        .toBe(false);
      await windowGoesOn();
      if (evidence) screenshot(join(evidence, "work-copy-first-window.png"));
    });

    await test.step("a copy whose program exits at start never reaches the home: the watcher puts the entry back on the first copy, starts it, takes the new folder away, and the next hello says the update failed", async () => {
      const answer = await download("broken.zip", brokenZip);
      keep("work-copy-broken-answer.json", JSON.stringify(answer, null, 2));
      expect(answer).toMatchObject({ restarts: true });
      const broken = runTask(label)?.execute ?? "";
      keep("work-copy-task-broken.json", JSON.stringify(runTask(label), null, 2));
      expect(broken.toLowerCase().startsWith(`${copiesRoot.toLowerCase()}\\`)).toBe(true);
      expect(same(broken, firstCopy)).toBe(false);
      // The trial's wait, three minutes, then the watcher's own steps.
      await expect
        .poll(() => runTask(label)?.execute ?? "", { timeout: 8 * 60_000, intervals: [5_000] })
        .toBe(firstCopy);
      keep("work-copy-task-back.json", JSON.stringify(runTask(label), null, 2));
      await expect.poll(() => existsSync(dirname(broken)), { timeout: 120_000 }).toBe(false);
      const installed = JSON.parse(readFileSync(join(workDir, "installed.json"), "utf8"));
      expect(same(installed.app, firstCopy)).toBe(true);
      await expect
        .poll(() => home?.versions.some((seen) => seen.failedUpdate === true), { timeout: 180_000 })
        .toBe(true);
      keep("work-copy-versions.json", JSON.stringify(home?.versions, null, 2));
      await expect
        .poll(() => workRuns().map((run) => run.path.toLowerCase()), { timeout: 120_000 })
        .toEqual([firstCopy.toLowerCase()]);
      await windowGoesOn();
    });

    await test.step("the installed version's installer, as the window's follow runs it, leaves the work's copy running", async () => {
      const [run] = workRuns();
      if (!run) throw new Error("no work run");
      const seen = Date.now();
      const setup = join(installers, installerName(version));
      expect(await runAside(setup, ["/S"], 10 * 60_000)).toBe(0);
      expect(stillRunning([run.pid], seen)).toEqual([run.pid]);
      expect(same(runTask(label)?.execute, firstCopy)).toBe(true);
      expect(installedVersion()).toBe(version);
      await expect.poll(() => home?.inReach.has(deviceId), { timeout: 120_000 }).toBe(true);
      keep(
        "work-copy-after-installer.json",
        JSON.stringify({ runs: workRuns(), task: runTask(label) }, null, 2),
      );
    });

    await test.step("removing the PC takes its work's entry and every copy away, the running one's once its run ends", async () => {
      if (!home || !deviceId) throw new Error("no joined PC");
      home.pairing.remove(deviceId);
      removed = true;
      await expect.poll(() => runTask(label), { timeout: 120_000 }).toBe(null);
      await expect.poll(() => workRuns().length, { timeout: 180_000, intervals: [2_000] }).toBe(0);
      // The running copy's folder goes from a script that waits for its run to end.
      await expect
        .poll(() => (existsSync(copiesRoot) ? readdirSync(copiesRoot) : []), {
          timeout: 180_000,
          intervals: [2_000],
        })
        .toEqual([]);
      keep("work-copy-removed.json", JSON.stringify({ copiesRoot, left: existsSync(copiesRoot) }));
    });
  } finally {
    if (home && deviceId && !removed) {
      home.pairing.remove(deviceId);
      try {
        await expect.poll(() => runTask(label), { timeout: 120_000 }).toBe(null);
      } catch {
        left.push("the work's Task Scheduler entry");
      }
    }
    for (const run of workRuns()) closeProcessTree(run.pid);
    if (consolePid) closeProcessTree(consolePid);
    await launched?.close().catch(() => undefined);
    await home?.close();
    await files?.close();
    rmSync(copiesRoot, { recursive: true, force: true });
    if (existsSync(copiesRoot)) left.push(copiesRoot);
    restoreTrust?.();
    if (thumbprint) {
      try {
        await removeFeedCertificate(thumbprint, within);
      } catch (error) {
        left.push(`the feed's certificate: ${String(error)}`);
      }
    }
    keep("work-copy-asked.txt", (files?.asked ?? []).join("\n"));
  }
  expect(left).toEqual([]);
});
