import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { arch } from "node:os";
import { join, win32 } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Launch, Launcher } from "../../lib/client.ts";
import { EnvironmentError, type Platform, providerFailed, refused } from "../../lib/protocol.ts";
import type {
  Found,
  NewContainer,
  Output,
  RuntimeEnv,
  RuntimeHost,
} from "../container/runtimes.ts";
import { call, lastLine } from "../container/runtimes.ts";
import { qcow2ToVhd, streamToVhd } from "./disk.ts";
import { NO_CONNECTION, type WindowsRuntime } from "./exec.ts";
import { isoDisc } from "./iso.ts";
import { foundIn, KeptFolders } from "./kept.ts";
import { powershell } from "./powershell.ts";
import { type Image, Images } from "./registry.ts";
import {
  type For,
  guestCommand,
  guestScripts,
  imageRoot,
  NAME_SERVERS,
  RUN,
  settingsOf,
  shell,
} from "./root.ts";
import { ARCHIVE_END } from "./tar.ts";

/** What each machine starts from: Debian 13 as its own project builds it for a cloud, by that project's checksums. */
const BUILD = "20261217-2695";
const SYSTEM: Record<Platform["arch"], string> = {
  amd64:
    "95353a3ba8480eb3560ccbb6cff82738d9d0fb066cc30fff9ce8d6978468f8cb82d5b935b8f150d3f481f33dba62be6b2236e7a79111e33569762269867a2e42",
  arm64:
    "d9edec26f04bb196caa6d49e351be5b2b1e34db01cfb954b4a70da605b4c64e2128b7520c8ca25e226da2c504ca56c35df186c3ee62368aa62b5a615c283135c",
};
/** The switch every Windows that is no server makes with Hyper-V, whose network reaches the world and hands out addresses. */
const DEFAULT_SWITCH = "c08cb7b8-9b3c-408e-8e30-5e16a3aeb444";
/** What the machine's own Linux needs beside an environment's memory. */
const OWN_MIB = 512;
/** Of the computer's memory, what one machine may ask for. */
const USABLE = 0.9;
/** The most an environment's files can come to. The disk takes only the room of what is in it. */
const DISK_BYTES = 64 * 2 ** 30;
/** A first start also unpacks the image. */
const START_MS = 240_000;
const REMOVE_SECONDS = 120;
const SSH_PORT = 2222;
/** How long a machine that Hyper-V says is running may leave ssh unanswered: one that turns itself off is off by then. */
const ANSWER_MS = 30_000;
/** Names the file by which a command's own end is told from a lost connection (guest/exec.pl). */
const END = "WORKENV_V_END";

/** Marks the driver's own machines, since names are not unique here. */
const NOTE = "Made by the workenv driver";
/** Get-VM fails for all when one of them is removed as it reads. */
const LOOK = `Get-VMHost | Out-Null
function Look([scriptblock]$is) {
  for ($i = 1; ; $i++) {
    try { return @(Get-VM | Where-Object $is) } catch { if ($i -ge 10) { throw } }
    Start-Sleep -Milliseconds 200
  }
}`;
const FIND = `${LOOK}
$found = @(Look { $_.Name -eq $given.name -and $_.Notes -eq $given.note })`;

/** The field of the failure that only a person can end, by letting this account use Hyper-V. */
export const NEEDS_ACCESS = "access";

/** The field of the failure of a computer without Git for Windows, or one installed without its own OpenSSH. */
export const NEEDS_GIT = "git";

/**
 * `Get-VM` finds nothing for an account without the right to look, so the host is asked first. Its refusal
 * comes with no category of its own and in Windows' language, so what this sign-in may use tells it from
 * a failure: only administrators and the Hyper-V Administrators are let in.
 */
const HOST = `if (!(Get-Command Get-VMHost -ErrorAction SilentlyContinue)) { '{"off":true}'; exit 0 }
try { $of = Get-VMHost } catch {
  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  $let = 'S-1-5-32-544', 'S-1-5-32-578' | Where-Object { $me.IsInRole([Security.Principal.SecurityIdentifier]$_) }
  if (!$let) { '{"denied":true}'; exit 0 }
  throw
}
$networks = @(Get-VMSwitch | Where-Object { $_.Id -eq $given.network -or $_.Name -eq $given.network })
@{ cpus = $of.LogicalProcessorCount; memory = $of.MemoryCapacity; network = ($networks.Count -gt 0) } | ConvertTo-Json`;

const MAKE = `New-VHD -Path $given.system -ParentPath $given.systemFrom -Differencing -SizeBytes $given.size | Out-Null
New-VHD -Path $given.image -ParentPath $given.imageFrom -Differencing | Out-Null
$vm = New-VM -Name $given.name -Generation 2 -MemoryStartupBytes $given.memory -VHDPath $given.system -Path $given.folder
Set-VM -VM $vm -Notes $given.note -StaticMemory -ProcessorCount $given.cpus -CheckpointType Disabled -AutomaticStartAction Nothing -AutomaticStopAction ShutDown
$first = Get-VMHardDiskDrive -VM $vm
Set-VMFirmware -VM $vm -SecureBootTemplate MicrosoftUEFICertificateAuthority -FirstBootDevice $first
Add-VMHardDiskDrive -VM $vm -Path $given.image
Add-VMDvdDrive -VM $vm -Path $given.disc
if ($given.network) {
  $to = Get-VMSwitch | Where-Object { $_.Id -eq $given.network -or $_.Name -eq $given.network } | Select-Object -First 1
  Get-VMNetworkAdapter -VM $vm | Connect-VMNetworkAdapter -VMSwitch $to
} else { Get-VMNetworkAdapter -VM $vm | Remove-VMNetworkAdapter }
$vm.Id.ToString()`;

/** One that is turning itself off, as it does when its lease ends, takes neither step until it is off. */
const REMOVE = `${FIND}
$until = (Get-Date).AddSeconds($given.seconds)
foreach ($vm in $found) {
  $id = $vm.Id
  while (Look { $_.Id -eq $id }) {
    try {
      Stop-VM -VM $vm -TurnOff -Force -WarningAction SilentlyContinue
      Remove-VM -VM $vm -Force
    } catch {
      if ((Get-Date) -gt $until) { throw }
      Start-Sleep -Milliseconds 500
    }
  }
}`;

type More = { network: "none" | "open"; vm: string };

/**
 * A word as the shell at the other end of ssh reads it back. Git's ssh takes
 * two backslashes on its command line for one, so quotes part them.
 */
export const shellWord = (word: string) =>
  `'${word.replaceAll("'", "'\\''").replace(/\\(?=\\)/g, "\\''")}'`;

/**
 * Git for Windows' ssh, by the search path that leads to its git, where the
 * program that makes its keys is beside it. Never Windows' own: when input
 * arrives just as a command ends, that one can wait for good for a read that
 * nothing will end (OpenSSH_for_Windows 9.5, `syncio_close`).
 */
export function gitSsh(
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  // A copy of Windows' environment keeps its names' own case, and there it is Path.
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  return path
    .split(win32.delimiter)
    .filter((folder) => win32.isAbsolute(folder) && exists(win32.join(folder, "git.exe")))
    .flatMap((folder) => ["..", "..\\.."].map((up) => win32.join(folder, up, "usr\\bin\\ssh.exe")))
    .find((ssh) => exists(ssh) && exists(keygenBeside(ssh)));
}

export const keygenBeside = (ssh: string) => win32.join(win32.dirname(ssh), "ssh-keygen.exe");

/** Git's programs take two backslashes on their command line for one. */
const gitPath = (path: string) => path.replaceAll("\\", "/");

/**
 * How a command starts in a machine: through ssh, over the socket Hyper-V has
 * between Windows and each machine, so that one with no network has a way in
 * and no other computer has.
 */
export function sshLaunch(
  { ssh, vm, key }: { ssh: string; vm: string; key: string },
  windows: string,
  words: readonly string[],
  given: Readonly<Record<string, string>> = {},
): Launch {
  const options = {
    // Quoted by this ssh's own rules, since a mark in a folder's name would steer how it splits its command line.
    IdentityFile: `"${gitPath(key).replaceAll("%", "%%")}"`,
    BatchMode: "yes",
    ConnectTimeout: "10",
    // A machine that turns off need not end its connections, and ssh then waits for good. This ends it with
    // `NO_CONNECTION` after three unanswered asks, long enough for a machine that is only busy to answer one.
    ServerAliveInterval: "15",
    ServerAliveCountMax: "3",
    IdentitiesOnly: "yes",
    LogLevel: "ERROR",
    // Hyper-V alone decides which machine answers, and a new one's key is known to nobody.
    StrictHostKeyChecking: "no",
    UserKnownHostsFile: "/dev/null",
    GlobalKnownHostsFile: "/dev/null",
    // At its end Git's ssh tells this program to hang up. Were that a program of Windows, the hangup would
    // reach every program whose parent had its number before it, and all they started (the MSYS2 runtime's
    // `exit_process_tree`). So a shell that ignores it stands between.
    ProxyCommand: `/usr/bin/sh -c 'trap "" HUP; "${gitPath(windows)}/System32/hvc.exe" nc -t vsock ${vm} ${SSH_PORT}; :'`,
    SendEnv: "WORKENV_V_*",
  };
  return {
    command: ssh,
    args: [
      ...["-F", "none", "-T"],
      ...Object.entries(options).flatMap(([name, value]) => ["-o", `${name}=${value}`]),
      "root@workenv",
      `exec ${words.map(shellWord).join(" ")}`,
    ],
    env: given,
  };
}

export class HyperV implements WindowsRuntime {
  readonly name = "hyperv";
  readonly isolation = "vm";
  readonly wholeCpus = true;
  readonly shares = false;
  readonly #folder: string;
  readonly #guest: URL;
  readonly #env: RuntimeEnv;
  readonly #images: Images;
  readonly #kept: KeptFolders<More>;

  /** `folder` is the driver's record, beside which each machine's disks are kept. */
  constructor(folder: string, guest: URL, env: RuntimeEnv = () => process.env) {
    this.#folder = folder;
    this.#guest = guest;
    this.#env = env;
    this.#images = new Images(join(folder, "images"));
    this.#kept = new KeptFolders(folder);
  }

  #ssh(): string {
    const ssh = gitSsh(this.#env());
    if (ssh) return ssh;
    throw new EnvironmentError({
      kind: "provider",
      field: NEEDS_GIT,
      message: "Git for Windows with its own OpenSSH is not installed, and Hyper-V needs its ssh",
      retry: false,
    });
  }

  get #windows(): string {
    // Not from `#env`: a copy of Windows' environment tells its names' letters apart, and only this one does not.
    return process.env.SystemRoot ?? "C:\\Windows";
  }

  /** A server has no default switch, and its owner can name another whose network hands out addresses. */
  get #network(): string {
    return this.#env().WORKENV_HYPERV_SWITCH || DEFAULT_SWITCH;
  }

  #ask(script: string, given: object = {}): Promise<string> {
    return powershell(script, given, this.#env);
  }

  async host(): Promise<RuntimeHost> {
    const of = JSON.parse(await this.#ask(HOST, { network: this.#network }));
    if (of.off) throw providerFailed("Hyper-V is not turned on", false);
    if (of.denied) {
      throw new EnvironmentError({
        kind: "provider",
        field: NEEDS_ACCESS,
        message: "this account is not one of the Hyper-V Administrators",
        retry: false,
      });
    }
    // Before a machine is made that nothing could then reach.
    this.#ssh();
    return {
      arch: arch() === "arm64" ? "arm64" : "amd64",
      cpus: of.cpus,
      memoryMiB: Math.floor((of.memory / 2 ** 20) * USABLE) - OWN_MIB,
      limitsCpus: true,
      limitsMemory: true,
      hasNetwork: of.network,
    };
  }

  /** A disk every machine of its kind starts from and none changes, made once. */
  async #disk(name: string, write: (path: string) => Promise<void>): Promise<string> {
    const folder = join(this.#folder, "disks");
    const disk = join(folder, `${name}.vhdx`);
    if (await stat(disk).catch(() => undefined)) return disk;
    await mkdir(folder, { recursive: true });
    const draft = join(folder, `draft-${randomUUID()}`);
    try {
      await write(`${draft}.vhd`);
      await this.#ask("Convert-VHD -Path $given.from -DestinationPath $given.to -VHDType Dynamic", {
        from: `${draft}.vhd`,
        to: `${draft}.vhdx`,
      });
      await rename(`${draft}.vhdx`, disk).catch(async (error) => {
        // Another process made the same one first, and Windows replaces none that is open.
        if (!(await stat(disk).catch(() => undefined))) throw error;
      });
      return disk;
    } finally {
      for (const kind of ["vhd", "vhdx"]) await rm(`${draft}.${kind}`, { force: true });
    }
  }

  #systemDisk(of: Platform["arch"]): Promise<string> {
    const file = `debian-13-genericcloud-${of}-${BUILD}`;
    return this.#disk(file, async (path) => {
      const url = `https://cloud.debian.org/images/cloud/trixie/${BUILD}/${file}.qcow2`;
      const image = await this.#images.file(url, `sha512:${SYSTEM[of]}`);
      await qcow2ToVhd(image, path);
      await rm(image, { force: true });
    });
  }

  #imageDisk(image: Image): Promise<string> {
    const archive = async function* () {
      yield* imageRoot(image);
      yield ARCHIVE_END;
    };
    return this.#disk(image.id.replace(":", "-"), (path) =>
      streamToVhd(archive(), path).catch((error: Error) => {
        throw "failure" in error ? error : refused("base.image", error.message);
      }),
    );
  }

  async create(container: NewContainer): Promise<void> {
    const { name, labels, network } = container;
    const image = await this.#images.get(container.image, container.arch);
    const [system, files, scripts] = await Promise.all([
      this.#systemDisk(container.arch),
      this.#imageDisk(image),
      guestScripts(this.#guest),
    ]);
    const at = (file: string) => this.#kept.at(name, join("disk", file));
    const make = async (): Promise<More> => {
      const key = at("key");
      const words = ["-q", "-t", "ed25519", "-N", "", "-C", "workenv", "-f", gitPath(key)];
      const made = await call(keygenBeside(this.#ssh()), words, this.#env);
      if (made.code !== 0) throw providerFailed(`ssh-keygen: ${lastLine(made.stderr)}`, true);
      const settings = settingsOf(container, image, "machine");
      await writeFile(
        at("first.iso"),
        await this.#disc(name, network, {
          ...Object.fromEntries(scripts.map(({ path, text }) => [baseName(path), String(text)])),
          settings,
          authorized_keys: await readFile(`${key}.pub`, "utf8"),
        }),
      );
      const vm = await this.#ask(MAKE, {
        name,
        note: NOTE,
        folder: at("."),
        system: at("system.vhdx"),
        systemFrom: system,
        size: DISK_BYTES,
        image: at("image.vhdx"),
        imageFrom: files,
        disc: at("first.iso"),
        cpus: container.cpus,
        memory: Math.ceil((container.memoryMiB + OWN_MIB) / 2) * 2 * 2 ** 20,
        network: network === "open" ? this.#network : "",
      });
      return { network, vm };
    };
    await this.#kept.make(name, labels, make, () => this.#clear(name));
  }

  /** The disc a new machine reads its first steps from, in the form cloud-init looks for. */
  async #disc(name: string, network: "none" | "open", files: Record<string, string>) {
    const folder = "/run/workenv-disc";
    const online = network === "open" ? "network-online.target" : "";
    const first = `mkdir -p ${folder} && mount -o ro -L cidata ${folder} && sh ${folder}/first.sh ${folder} ${online}`;
    const cards = { all: { match: { name: "e*" }, dhcp4: true } };
    return isoDisc("cidata", {
      ...files,
      "first.sh": await readFile(new URL("first.sh", this.#guest), "utf8"),
      // Local, so that a machine with no network is set up before the system waits for one.
      "meta-data": JSON.stringify({
        "instance-id": name,
        "local-hostname": "workenv",
        dsmode: "local",
      }),
      "user-data": `#cloud-config\n${JSON.stringify({ bootcmd: [["sh", "-c", first]] })}`,
      "network-config": JSON.stringify(
        network === "open" ? { version: 2, ethernets: cards } : { config: "disabled" },
      ),
    });
  }

  async #clear(name: string): Promise<void> {
    await this.#ask(REMOVE, { name, note: NOTE, seconds: REMOVE_SECONDS });
  }

  /** What Hyper-V says of the machine, or nothing when it has none. */
  async #state(vm: string): Promise<string | undefined> {
    const script = `${LOOK}
$vm = Look { $_.Id -eq $given.vm }
if ($vm) { $vm.State.ToString() }`;
    return (await this.#ask(script, { vm })) || undefined;
  }

  async inspect(name: string): Promise<Found | undefined> {
    const kept = await this.#kept.read(name);
    if (!kept) {
      await this.#kept.clearHalfMade(name, () => this.#clear(name));
      return undefined;
    }
    const startedAt = await this.#kept.startedAt(name);
    const running = startedAt !== undefined && (await this.#answers(name, kept.more));
    // Someone can remove a machine with Hyper-V's own tools.
    if (!running && !(await this.#state(kept.more.vm))) return undefined;
    return foundIn(name, kept.labels, running, startedAt);
  }

  /** Whether its environment runs. A machine that runs and cannot be reached says nothing of it, so it is no stopped one. */
  async #answers(name: string, more: More): Promise<boolean> {
    const deadline = Date.now() + ANSWER_MS;
    for (;;) {
      const { code } = await this.#run(name, more, "root", "exit 0");
      if (code !== NO_CONNECTION) return code === 0;
      if ((await this.#state(more.vm)) !== "Running") return false;
      if (Date.now() > deadline) return true;
      await setTimeout(250);
    }
  }

  async list(label: string, value: string): Promise<Found[]> {
    const names = await this.#kept.labelled(label, value);
    const found = await Promise.all(names.map((name) => this.inspect(name)));
    return found.filter((one) => one !== undefined);
  }

  async #more(name: string): Promise<More> {
    const kept = await this.#kept.read(name);
    if (!kept) throw providerFailed("the virtual machine was removed", false);
    return kept.more;
  }

  /**
   * One that is just turning itself off is on again once it did. A first boot
   * that was cut off leaves its files half written, and no work, so the next
   * one has a new disk. Its file has a new name too: Hyper-V lets a machine at
   * a disk's file as it is given that one, not by its name.
   */
  #turnOn(name: string, vm: string): Promise<string> {
    const script = `$vm = Get-VM -Id $given.vm
if ($vm.State -eq 'Stopping') { for ($i = 0; $i -lt 100 -and $vm.State -ne 'Off'; $i++) { Start-Sleep -Milliseconds 200; $vm = Get-VM -Id $given.vm } }
if ($vm.State -eq 'Off' -and !(Test-Path -LiteralPath $given.started)) {
  $drive = Get-VMHardDiskDrive -VM $vm -ControllerNumber 0 -ControllerLocation 0
  $old = Get-VHD -Path $drive.Path
  New-VHD -Path $given.anew -ParentPath $old.ParentPath -Differencing -SizeBytes $old.Size | Out-Null
  Set-VMHardDiskDrive -VMHardDiskDrive $drive -Path $given.anew
  Remove-Item -LiteralPath $old.Path -ErrorAction SilentlyContinue
}
if ($vm.State -ne 'Running') { Start-VM -VM $vm -WarningAction SilentlyContinue }`;
    const given = {
      vm,
      started: this.#kept.at(name, "started"),
      anew: this.#kept.at(name, join("disk", `system-${randomUUID()}.vhdx`)),
    };
    // Alone, so that nobody else has turned it on between the look and the new disk.
    return this.#kept.alone(name, () => this.#ask(script, given));
  }

  async start(name: string): Promise<void> {
    const more = await this.#more(name);
    await this.#turnOn(name, more.vm);
    const deadline = Date.now() + START_MS;
    for (let look = 1; ; look++) {
      const { code, stderr } = await this.#run(name, more, "root", "exit 0");
      if (code === 0) break;
      if (code !== NO_CONNECTION) await this.#refuseFailed(name, more);
      if (Date.now() > deadline) {
        throw providerFailed(`the start: ${lastLine(stderr) || "it never answered"}`, true);
      }
      // It can have been on its way off, with its last environment, as it was turned on.
      if (look % 10 === 0) await this.#turnOn(name, more.vm);
      await setTimeout(250);
    }
    if (more.network === "open") {
      const { stdout } = await this.#reached(name, more, [
        "grep",
        "^nameserver",
        "/etc/resolv.conf",
      ]);
      await this.run(name, NAME_SERVERS, [stdout.trim()], true);
    }
    await this.#kept.markStarted(name);
  }

  /** Whether the machine is up and its environment could not start, which it then says in its log. */
  async #refuseFailed(name: string, more: More): Promise<void> {
    const { stdout } = await this.#outside(name, more, ["cat", "/run/workenv.log"]);
    const why = /^failed (.*)$/m.exec(stdout)?.[1];
    if (!why) return;
    await this.#ask("Stop-VM -VM (Get-VM -Id $given.vm) -TurnOff -Force", { vm: more.vm });
    if (why.includes("/bin/sh")) throw refused("base.image", why);
    throw providerFailed(`the start: ${why}`, true);
  }

  #launch(name: string, { vm }: More, words: readonly string[], given?: Record<string, string>) {
    const key = this.#kept.at(name, join("disk", "key"));
    return sshLaunch({ ssh: this.#ssh(), vm, key }, this.#windows, words, given);
  }

  /** Runs a command of the machine's own Linux, around the environment. */
  #outside(name: string, more: More, words: readonly string[]): Promise<Output> {
    const { command, args } = this.#launch(name, more, words);
    return call(command, args, this.#env);
  }

  /** The same, and fails when the command's end never came, which ssh tells with an exit code alone. */
  async #reached(name: string, more: More, words: readonly string[]): Promise<Output> {
    const launch = this.#launch(name, more, words, { [END]: randomUUID() });
    const ran = await call(launch.command, launch.args, () => ({
      ...this.#env(),
      ...launch.env,
    }));
    if (ran.code === NO_CONNECTION && !(await this.endedItself(name, launch))) {
      throw providerFailed(`ssh: ${lastLine(ran.stderr) || "the connection was lost"}`, true);
    }
    return ran;
  }

  #run(
    name: string,
    more: More,
    whose: For,
    script: string,
    args: readonly string[] = [],
  ): Promise<Output> {
    return this.#outside(name, more, guestCommand(whose, shell(script, args)).words);
  }

  async run(
    name: string,
    script: string,
    args: readonly string[] = [],
    asKeeper = false,
  ): Promise<Output> {
    const { words } = guestCommand(asKeeper ? "root" : "driver", shell(script, args));
    return this.#reached(name, await this.#more(name), words);
  }

  async opened(name: string): Promise<Launcher> {
    const more = await this.#more(name);
    return (command, values) => {
      const { words, given } = guestCommand("task", command, values);
      return this.#launch(name, more, words, { ...given, [END]: randomUUID() });
    };
  }

  /** `rm` fails for a file that is not there. */
  async endedItself(name: string, { env }: Launch): Promise<boolean> {
    const mark = `${RUN}/end-${env[END]}`;
    const { code } = await this.#outside(name, await this.#more(name), ["rm", mark]);
    return code === 0;
  }

  remove(name: string): Promise<void> {
    return this.#kept.remove(name, () => this.#clear(name));
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
