import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { systemSchtasks, systemSystemctl } from "@core/helper/background";
import { carriedProxy } from "@core/helper/carriedProxy";
import { appLauncher } from "@core/helper/launcher";
import { startsAtLogin } from "@core/helper/runAgent";
import { type Launcher, userUnitsDir } from "@core/helper/serviceLifecycle";
import { type Schtasks, windowsAccount } from "@core/helper/windowsTask";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";
import { findOnPath } from "@core/userBin";
import { runLabelOf } from "@shared/codeNames";
import { SETTING_PREFIXES, settingFrom } from "@shared/envSettings";
import * as m from "@shared/i18n/messages.generated";
import { ALLOW_UPDATES, ALLOW_UPDATES_LINE, ROOT_UPDATER } from "@shared/passwordFreeUpdates";
import { app } from "electron";
import type { StartEntry } from "./besideRun";
import {
  BOOT_WORDS,
  type BootResult,
  bootAsked,
  helpWords,
  MAC_DAEMONS_DIR,
  macHandAgentFile,
  ownCommand,
  readLinger,
  runStartAtBoot,
  startEntryInPlace,
  startLeft,
} from "./startAtBoot";
import { ownRunFlavor } from "./workContext";

/**
 * What `start-at-boot` and `help` read of this app and this user (./startAtBoot.ts).
 * A development run may stand in its own systemctl, loginctl and launchctl, so a test
 * never sets up a real service, and the service it writes carries the
 * settings that chose its data folder; an installed app reads neither.
 */
const CARRIED = [
  ...["USER_DATA_DIR", "FOLDER_SPELLING"].flatMap((name) =>
    SETTING_PREFIXES.map((prefix) => `${prefix}${name}`),
  ),
  "PI_OFFLINE",
];

/** What a development run's start entry carries of its environment: the settings that chose its data folder. */
export function carriedRunEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    CARRIED.flatMap((name) => {
      const value = env[name];
      return value ? [[name, value]] : [];
    }),
  );
}

/**
 * This Windows computer's own schtasks, in its system folder, or a
 * development run's stand-in (`INFINITARY_SCHTASKS`), so a test never
 * registers a real task; an installed app reads no stand-in.
 */
export function windowsSchtasks(env: NodeJS.ProcessEnv, packaged: boolean): Schtasks {
  const standIn = packaged ? undefined : settingFrom(env, "SCHTASKS")?.trim();
  if (standIn) return systemSystemctl(standIn);
  return systemSchtasks(env);
}

function program(name: "SYSTEMCTL" | "LOGINCTL" | "LAUNCHCTL", command: string) {
  const path = app.isPackaged ? undefined : settingFrom(process.env, name)?.trim();
  const found = path || findOnPath(command, hostEnv());
  return found ? systemSystemctl(found) : null;
}

export async function needsLinger(dataDir: string): Promise<boolean> {
  return (
    ownStartEntry(dataDir) === "linux-unit" &&
    (await readLinger(program("LOGINCTL", "loginctl"), userInfo().username)) === "no"
  );
}

function ownLauncher(): Launcher {
  return appLauncher({
    packaged: app.isPackaged,
    platform: hostPlatform(),
    execPath: process.execPath,
    appDir: app.getAppPath(),
    resourcesDir: process.resourcesPath,
    env: process.env,
  });
}

/**
 * The line that runs one of this app's commands here: a Linux package's own
 * `infinitary` where the search path has it, else this app's full path, which
 * a Mac, a Windows PC and an AppImage need.
 */
export function ownCommandLine(words: string): string {
  const launcher = ownLauncher();
  const named =
    app.isPackaged &&
    hostPlatform() === "linux" &&
    !process.env.APPIMAGE &&
    findOnPath("infinitary", hostEnv()) !== undefined;
  return `${named ? "infinitary" : ownCommand(launcher, hostPlatform())} ${words}`;
}

const isThere = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** What `link --phone` says is left of a start at boot (`startLeft`). */
export async function ownStartLeft(dataDir: string): Promise<string[]> {
  const platform = hostPlatform();
  const user = userInfo().username;
  const files = {
    platform,
    unitsDir: userUnitsDir(process.env, homedir()),
    daemonsDir: MAC_DAEMONS_DIR,
    homeDir: homedir(),
    label: runLabelOf(ownRunFlavor()),
    dataDir,
  };
  const set =
    startsAtLogin(platform, files) ||
    ownStartEntry(dataDir) === "mac-daemon" ||
    (platform === "darwin" && (await isThere(macHandAgentFile(homedir()))));
  const linger =
    platform === "linux" && set
      ? await readLinger(program("LOGINCTL", "loginctl"), user)
      : undefined;
  return startLeft({ platform, user, set, linger }, ownCommandLine("start-at-boot"));
}

/** A word this app has no command for, on a computer with no screen: it says so and lists the commands. */
export function answerUnknownCommand(word: string): string {
  const { lines } = helpWords([], ownLauncher(), hostPlatform());
  return `${[m.commandUnknown({ word }), "", ...lines].join("\n")}\n`;
}

export async function answerBootCommand(
  asked: { boot: string[] | null; help: string[] | null },
  dataDir: string,
): Promise<BootResult> {
  const env = process.env;
  const launcher = ownLauncher();
  if (asked.help) {
    // A deb or rpm that ships its own updater names the one line that lets it update with no password.
    const ships =
      app.isPackaged &&
      hostPlatform() === "linux" &&
      existsSync(ROOT_UPDATER) &&
      existsSync(ALLOW_UPDATES);
    const answer = helpWords(
      asked.help,
      launcher,
      hostPlatform(),
      ships ? ALLOW_UPDATES_LINE : undefined,
    );
    const text = `${answer.lines.join("\n")}\n`;
    return answer.code === 0
      ? { code: 0, out: text, error: "" }
      : { code: answer.code, out: "", error: text };
  }
  const words = bootAsked(asked.boot ?? []);
  if (!words) return { code: 2, out: "", error: `${BOOT_WORDS.usage.join("\n")}\n` };
  const flavor = ownRunFlavor();
  const platform = hostPlatform();
  return runStartAtBoot(words, {
    platform,
    user: userInfo().username,
    uid: userInfo().uid,
    homeDir: homedir(),
    unitsDir: userUnitsDir(env, homedir()),
    daemonsDir: MAC_DAEMONS_DIR,
    label: runLabelOf(flavor),
    launcher,
    dataDir,
    env: app.isPackaged ? {} : carriedRunEnv(env),
    proxy: carriedProxy(env),
    cwd: process.cwd(),
    systemctl: program("SYSTEMCTL", "systemctl"),
    loginctl: program("LOGINCTL", "loginctl"),
    launchctl: platform === "darwin" ? program("LAUNCHCTL", "launchctl") : null,
    schtasks: platform === "win32" ? windowsSchtasks(env, app.isPackaged) : null,
    account: windowsAccount(env, userInfo().username),
  });
}

/**
 * Which start entry is in place for this app and data folder now (`startEntryInPlace`). A
 * development run may name a file that stands in for the entry, so a test
 * never writes a real one; an installed app never reads it.
 */
export function ownStartEntry(dataDir: string): StartEntry {
  const platform = hostPlatform();
  const standIn = app.isPackaged ? undefined : settingFrom(process.env, "RUN_START_ENTRY")?.trim();
  if (standIn) {
    if (!existsSync(standIn)) return null;
    return platform === "linux"
      ? "linux-unit"
      : platform === "darwin"
        ? "mac-daemon"
        : platform === "win32"
          ? "windows-task"
          : null;
  }
  const flavor = ownRunFlavor();
  return startEntryInPlace({
    platform,
    unitsDir: userUnitsDir(process.env, homedir()),
    daemonsDir: MAC_DAEMONS_DIR,
    homeDir: homedir(),
    label: runLabelOf(flavor),
    dataDir,
  });
}
