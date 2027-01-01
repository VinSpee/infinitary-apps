import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { arch, cpus, homedir, totalmem } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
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
import { NO_START, type WindowsRuntime } from "./exec.ts";
import { foundIn, KeptFolders } from "./kept.ts";
import { powershell } from "./powershell.ts";
import { Images } from "./registry.ts";
import {
  type For,
  guestCommand,
  guestScripts,
  imageRoot,
  NAME_SERVERS,
  OURS,
  outerRoot,
  ownFiles,
  SETTINGS,
  START,
  settingsOf,
  shell,
} from "./root.ts";
import { ARCHIVE_END } from "./tar.ts";

/** What each distribution's own files are: a small Linux with the Perl the driver's two scripts run on. */
const OUTER =
  "docker.io/library/debian@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979";
/** Gives an environment a network of its own. Version 1.3.8, by its project's own checksums. */
const NETWORK: Record<Platform["arch"], { url: string; digest: string }> = {
  amd64: {
    url: "https://github.com/rootless-containers/slirp4netns/releases/download/v1.3.8/slirp4netns-x86_64",
    digest: "sha256:ceb1be636223078d3f7bac59ac65dc316b4d8b04291ba2781553c52b8199309a",
  },
  arm64: {
    url: "https://github.com/rootless-containers/slirp4netns/releases/download/v1.3.8/slirp4netns-aarch64",
    digest: "sha256:10e7e8e39dd0a88b6d867b3167a98b5fb84209ba5262ad4e33ba49a389ae8d05",
  },
};
/** Where slirp4netns answers for names, always. */
const NAME_SERVER = "10.0.2.3";

/** WSL gives its machine half the memory unless told otherwise, and that machine's Linux keeps some. */
const MEMORY_SHARE = 0.5;
const USABLE = 0.9;
/** The first published with its source, which says how it takes a distribution by its id. */
const OLDEST = [2, 6];
const START_MS = 60_000;
/** Where WSL keeps this account's distributions, each under its id. */
const REGISTRY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
/**
 * Every look at more than one distribution, by a name or for a list, fails
 * with this while WSL makes or removes another one, so it says nothing about
 * the one asked for. Its words are in the person's language, and this is not.
 */
const BUSY = /\bWSL_E_DISTRO_NOT_FOUND\b/;
/** WSL ends every failure it says with its code, but not the one of having no distribution at all. */
const CODED = /\bWsl\/\S+/;

/**
 * The distribution keeps nothing of Windows: no drive, no Windows program and
 * no Windows search path. systemd would take the machine's groups for its own.
 */
const WSL_CONF = `[automount]
enabled=false
mountFsTab=false
[interop]
enabled=false
appendWindowsPath=false
[network]
generateHosts=false
[boot]
systemd=false
[gpu]
enabled=false
[user]
default=root
`;

/** How a command starts in a distribution, by its id: a look for its name can fail (`BUSY`). */
export function wslLaunch(id: string, whose: For, ...rest: Parameters<Launcher>): Launch {
  const { words, given } = guestCommand(whose, ...rest);
  return {
    command: "wsl.exe",
    args: ["--distribution-id", id, "--cd", "/", "--exec", ...words],
    // WSLENV names what crosses, with no flag, so each value crosses as it is.
    env: { ...given, WSLENV: Object.keys(given).join(":"), WSL_UTF8: "1" },
  };
}

type More = { network: "none" | "open"; id: string };

/** Between two looks at a WSL that is busy, and the most looks at whether one distribution runs. */
const PAUSE_MS = 50;
const LOOKS = 20;

/** WSL's own word for what went wrong, or else the first line of what it said. */
const reasonIn = (said: string) => CODED.exec(said)?.[0] ?? said.trim().split(/\r?\n/)[0] ?? "";

const namesIn = ({ stdout }: Pick<Output, "stdout">) =>
  stdout.split(/\r?\n/).map((line) => line.trim());

export class Wsl implements WindowsRuntime {
  readonly name = "wsl";
  readonly isolation = "container";
  readonly wholeCpus = false;
  readonly shares = false;
  readonly #guest: URL;
  readonly #env: RuntimeEnv | undefined;
  readonly #images: Images;
  readonly #kept: KeptFolders<More>;

  /** `folder` is the driver's record, beside which each distribution's disk is kept. */
  constructor(folder: string, guest: URL, env?: RuntimeEnv) {
    this.#guest = guest;
    this.#env = env;
    this.#images = new Images(join(folder, "images"));
    this.#kept = new KeptFolders(folder);
  }

  #spawnEnv(more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...(this.#env?.() ?? process.env), WSL_UTF8: "1", ...more };
  }

  #call(args: readonly string[]): Promise<Output> {
    return call("wsl.exe", args, () => this.#spawnEnv());
  }

  async host(): Promise<RuntimeHost> {
    // WSL answers in the person's language, so only the number is read.
    const { code, stdout } = await this.#call(["--version"]);
    const version = /\d+(?:\.\d+)+/.exec(stdout)?.[0].split(".").map(Number);
    if (code !== 0 || !version) throw providerFailed("WSL is not installed", false);
    const [major = 0, minor = 0] = version;
    const [oldMajor = 0, oldMinor = 0] = OLDEST;
    if (major < oldMajor || (major === oldMajor && minor < oldMinor)) {
      throw providerFailed(
        `WSL ${major}.${minor} is too old; wsl --update brings a newer one`,
        false,
      );
    }
    const own = await readFile(join(homedir(), ".wslconfig"), "utf8").catch(() => "");
    const size = wslSize(own, { cpus: cpus().length, memoryMiB: totalmem() / 2 ** 20 });
    return {
      arch: arch() === "arm64" ? "arm64" : "amd64",
      ...size,
      limitsCpus: true,
      limitsMemory: true,
    };
  }

  async create(container: NewContainer): Promise<void> {
    const { name, labels, network } = container;
    const program = NETWORK[container.arch];
    const [outer, image, slirp, scripts] = await Promise.all([
      this.#images.get(OUTER, container.arch),
      this.#images.get(container.image, container.arch),
      this.#images.file(program.url, program.digest),
      guestScripts(this.#guest),
    ]);
    const files = [
      { path: SETTINGS, text: settingsOf(container, image, network), mode: 0o600 },
      { path: "/etc/wsl.conf", text: WSL_CONF, mode: 0o644 },
      { path: `${OURS}/slirp4netns`, text: await readFile(slirp), mode: 0o700 },
      ...scripts,
    ];
    const archive = async function* () {
      yield* outerRoot(outer);
      yield* ownFiles(files);
      yield* imageRoot(image);
      yield ARCHIVE_END;
    };
    const make = async () => {
      await this.#import(name, this.#kept.at(name, "disk"), archive);
      return { network, id: await this.#idOf(name) };
    };
    await this.#kept.make(name, labels, make, () => this.#unregister(name));
  }

  /** WSL looks through every distribution for the name before it reads the archive. */
  async #import(name: string, disk: string, archive: () => AsyncIterable<Buffer>): Promise<void> {
    const deadline = Date.now() + START_MS;
    while (!(await this.#importOnce(name, disk, archive()))) {
      if (Date.now() > deadline) throw providerFailed("wsl --import: WSL stayed busy", true);
      await setTimeout(PAUSE_MS);
    }
  }

  /** False when WSL was busy with another distribution, and made nothing. */
  async #importOnce(name: string, disk: string, archive: AsyncIterable<Buffer>): Promise<boolean> {
    const child = spawn("wsl.exe", ["--import", name, disk, "-", "--version", "2"], {
      env: this.#spawnEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let said = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (said += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (said += text));
    const ended = new Promise<number>((resolve, reject) => {
      child.once("error", (error) => reject(providerFailed(`wsl.exe: ${error.message}`, false)));
      child.once("close", (code) => resolve(code ?? 1));
    });
    const [code, sent] = await Promise.all([
      ended,
      pipeline(Readable.from(archive), child.stdin).then(
        () => undefined,
        (error: Error) => {
          child.kill();
          return error;
        },
      ),
    ]);
    if (code === 0 && !sent) return true;
    if (sent instanceof EnvironmentError) throw sent;
    // A pipe that closed early is WSL's own refusal, which it says in words.
    const closed =
      sent && "code" in sent && ["EPIPE", "EOF", "ECONNRESET"].includes(`${sent.code}`);
    if (sent && !closed) throw refused("base.image", sent.message);
    if (BUSY.test(said)) return false;
    throw providerFailed(`wsl --import: ${lastLine(said) || code}`, true);
  }

  /**
   * The id WSL gave a distribution, which only its registry tells. Without its
   * braces: git quotes a word that has one, and wsl.exe reads an id with the quotes.
   */
  async #idOf(name: string): Promise<string> {
    const words = ["query", REGISTRY, "/s", "/f", name, "/d", "/e"];
    const deadline = Date.now() + START_MS;
    for (;;) {
      const { stdout } = await call("reg.exe", words, () => this.#spawnEnv());
      const id = /\\\{([0-9a-f-]{36})\}\s/i.exec(stdout)?.[1];
      if (id) return id;
      if (Date.now() > deadline) throw providerFailed("WSL kept no such distribution", true);
      await setTimeout(PAUSE_MS);
    }
  }

  async #id(name: string): Promise<string> {
    const kept = await this.#kept.read(name);
    if (!kept) throw providerFailed("the distribution was removed", false);
    return kept.more.id;
  }

  /** WSL's own names for this account's distributions that run. A list that failed is never an empty one. */
  async #running(): Promise<string[]> {
    const deadline = Date.now() + START_MS;
    for (;;) {
      const { code, stdout, stderr } = await this.#call(["--list", "--quiet", "--running"]);
      const said = stdout + stderr;
      if (code === 0) return namesIn({ stdout });
      if (!BUSY.test(said) || Date.now() > deadline) {
        // Its own failure comes first, such as a WSL that was removed.
        await this.host();
        if (!CODED.test(said)) return [];
        throw providerFailed(`wsl --list: ${reasonIn(said)}`, true);
      }
      await setTimeout(PAUSE_MS);
    }
  }

  /** WSL refuses this for a while when it is busy with other distributions, or with this one's end. */
  async #unregister(name: string): Promise<void> {
    const deadline = Date.now() + START_MS;
    for (;;) {
      await this.#call(["--terminate", name]);
      const { code, stdout, stderr } = await this.#call(["--unregister", name]);
      const left = await this.#call(["--list", "--quiet", "--all"]);
      if (left.code === 0 ? !namesIn(left).includes(name) : code === 0) return;
      // A failed list is also WSL's answer when it has no distribution at all.
      if (left.code !== 0 && !(await this.#disk(name))) return;
      if (Date.now() > deadline) {
        throw providerFailed(`wsl --unregister: ${lastLine(stdout + stderr)}`, true);
      }
      await setTimeout(500);
    }
  }

  /** Whether the file WSL keeps a distribution in is still there, which goes with it. */
  async #disk(name: string): Promise<boolean> {
    return access(this.#kept.at(name, join("disk", "ext4.vhdx"))).then(
      () => true,
      () => false,
    );
  }

  async inspect(name: string): Promise<Found | undefined> {
    const kept = await this.#kept.read(name);
    if (!kept) {
      await this.#kept.clearHalfMade(name, () => this.#unregister(name));
      return undefined;
    }
    const startedAt = await this.#kept.startedAt(name);
    const running = startedAt !== undefined && (await this.#runs(name, kept.more.id));
    // Someone can remove a distribution with WSL's own command.
    if (!running && !(await this.#disk(name))) return undefined;
    return foundIn(name, kept.labels, running, startedAt);
  }

  /** A command starts a distribution that has ended, so only one that WSL says is running is asked. */
  async #runs(name: string, id: string): Promise<boolean> {
    for (let look = 1; ; look++) {
      if (!(await this.#running()).includes(name)) return false;
      try {
        return (await this.#run(id, "root", "exit 0", [])).code === 0;
      } catch (error) {
        // It can have ended between the two.
        if (!(await this.#disk(name))) return false;
        if (look === LOOKS) throw error;
        await setTimeout(PAUSE_MS);
      }
    }
  }

  async list(label: string, value: string): Promise<Found[]> {
    const names = await this.#kept.labelled(label, value);
    const found = await Promise.all(names.map((name) => this.inspect(name)));
    return found.filter((one) => one !== undefined);
  }

  async start(name: string): Promise<void> {
    const id = await this.#id(name);
    const log = this.#kept.at(name, `start-${process.pid}-${Date.now()}.log`);
    await this.#hold(id, log);
    const deadline = Date.now() + START_MS;
    for (;;) {
      const said = await readFile(log, "utf8").catch(() => "");
      if (/^ready$/m.test(said)) break;
      const why = /^failed (.*)$/m.exec(said)?.[1];
      if (why?.includes("/bin/sh")) throw refused("base.image", why);
      if (why) throw providerFailed(`the start: ${why}`, true);
      if (Date.now() > deadline) {
        const heard = lastLine(said) || `no answer within ${START_MS / 1000} s`;
        throw providerFailed(`the start: ${heard}`, true);
      }
      await setTimeout(50);
    }
    if ((await this.#kept.read(name))?.more.network === "open") {
      await this.#run(id, "root", NAME_SERVERS, [`nameserver ${NAME_SERVER}`]);
    }
    await this.#kept.markStarted(name);
  }

  /**
   * Starts the program that holds the distribution open for as long as the
   * environment runs. It must outlive this process, and wsl.exe needs a
   * console: Node gives a program that outlives it none, so PowerShell starts
   * this one, with a console nobody sees.
   */
  async #hold(id: string, log: string): Promise<void> {
    const words = ["--distribution-id", id, "--cd", "/", "--exec"];
    await powershell(
      "Start-Process wsl.exe -WindowStyle Hidden -ArgumentList $given.words -RedirectStandardOutput $given.log",
      { words: [...words, ...START], log },
      () => this.#spawnEnv(),
    );
  }

  async #run(id: string, whose: For, script: string, args: readonly string[]): Promise<Output> {
    const launch = wslLaunch(id, whose, shell(script, args), {});
    const ran = await call(launch.command, launch.args, () => this.#spawnEnv(launch.env));
    if (NO_START.has(ran.code))
      throw providerFailed(`wsl.exe: ${reasonIn(ran.stdout + ran.stderr)}`, true);
    return ran;
  }

  async run(
    name: string,
    script: string,
    args: readonly string[] = [],
    asKeeper = false,
  ): Promise<Output> {
    return this.#run(await this.#id(name), asKeeper ? "root" : "driver", script, args);
  }

  async opened(name: string): Promise<Launcher> {
    const id = await this.#id(name);
    return (command, values) => wslLaunch(id, "task", command, values);
  }

  remove(name: string): Promise<void> {
    return this.#kept.remove(name, () => this.#unregister(name));
  }
}

/** What the person's own `.wslconfig` leaves WSL's machine, or WSL's own share. */
export function wslSize(
  config: string,
  computer: { cpus: number; memoryMiB: number },
): { cpus: number; memoryMiB: number } {
  const set = (name: string) =>
    new RegExp(`^\\s*${name}\\s*=\\s*(\\d+)\\s*([KMGT]?)B?`, "im").exec(config);
  const [, processors] = set("processors") ?? [];
  const [, amount, unit = ""] = set("memory") ?? [];
  const units: Record<string, number> = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 };
  const memory = amount
    ? Number(amount) * (units[unit.toUpperCase()] ?? 1 / 2 ** 20)
    : computer.memoryMiB * MEMORY_SHARE;
  return {
    cpus: Math.min(Number(processors) || computer.cpus, computer.cpus),
    memoryMiB: Math.floor(Math.min(memory, computer.memoryMiB) * USABLE),
  };
}
