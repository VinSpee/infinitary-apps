import { request } from "node:http";
import { join } from "node:path";
import { readLocalDoor } from "@core/connection/localDoor";
import { pinnedSocket } from "@core/devices/dial";
import {
  LOCAL_DOOR_FOLDER,
  LOCAL_DOOR_KEY_HEADER,
  TAILSCALE_COMMAND_PATH,
} from "@shared/connection";
import { SETTING_PREFIXES } from "@shared/envSettings";
import * as m from "@shared/i18n/messages.generated";
import { REMOTE_ACCESS_DISABLED } from "@shared/managedPolicy";
import { phoneCodeModules } from "@shared/phoneCode";
import { remotePolicyLine } from "@shared/remoteAccessWords";
import {
  TAILSCALE_DOWNLOAD_URL,
  type TailscaleCommandAnswer,
  type TailscaleCommandAsk,
  type TailscaleStatus,
  tailscaleCommandAnswerSchema,
} from "@shared/tailscale";
import { LINK_WORDS, type NoDoor, noDoorAnswers, terminalCode } from "./linkCommand";
import { commandWords } from "./workCommand";

/**
 * `infinitary tailscale on|off|status` (docs/run.md, "Tailscale by
 * command"): built-in Tailscale, which Settings -> Devices turns on, for a
 * computer nobody opens a window on. It asks the Infinitary running in this
 * account at its local door (`tailscaleDoor`, src/core/axi/tailscaleDoor.ts);
 * it starts nothing, opens no window and takes no lock. `on` prints
 * Tailscale's sign-in page as a link and as a code, and ends once this
 * computer is on the network. Ending it early leaves Tailscale on.
 */

// i18n-exempt: the command's own words, the same in every language; what it does is in the catalog
export const TAILSCALE_USAGE = ["Usage: infinitary tailscale on | off | status"] as const;

// i18n-exempt: a refusal only the crew's programs read, as infinitary-axi's launcher words its own
export const CREW_SHELL_REFUSED =
  "infinitary tailscale is for you, never for the crew, so it does not run in a task's shell";

/**
 * Whether a shell carries a task's key, as `infinitary-axi`'s launcher reads
 * it: a program a crewmate detached is none the door can name as the crew's,
 * and its environment still says so (docs/axi-commands/tailscale-command.md).
 */
export const inCrewShell = (env: NodeJS.ProcessEnv): boolean =>
  SETTING_PREFIXES.some((prefix) => Boolean(env[`${prefix}AXI_KEY`]));

/** How often a waiting `on` asks again. */
const ASK_AGAIN_MS = 2_000;
/** How long `on` waits for the sign-in before it ends and says how to go on. */
export const SIGN_IN_WAIT_MS = 30 * 60_000;
/** How long a computer stands signed in and not yet on the network before its approval is named. */
export const APPROVAL_AFTER_MS = 10_000;
/** Past the helper's own ten seconds to start, and a slow reading of who asked. */
const ANSWER_TIMEOUT_MS = 30_000;

export function tailscaleCommand(argv: readonly string[], defaultApp: boolean): string[] | null {
  const words = commandWords(argv, defaultApp);
  return words?.[0] === "tailscale" ? words.slice(1) : null;
}

export function tailscaleAsked(words: readonly string[]): TailscaleCommandAsk | null {
  const [word, ...rest] = words;
  return rest.length === 0 && (word === "on" || word === "off" || word === "status") ? word : null;
}

export type TailscaleAnswer = TailscaleCommandAnswer | { none: NoDoor };

/** Asks the app running on this data folder at its local door, or reads why none answers. */
export async function askTailscale(
  dataDir: string,
  ask: TailscaleCommandAsk,
): Promise<TailscaleAnswer> {
  const answered = await askDoor(join(dataDir, LOCAL_DOOR_FOLDER), ask).catch(() => null);
  return answered ?? { none: noDoorAnswers(dataDir) };
}

async function askDoor(
  dir: string,
  ask: TailscaleCommandAsk,
): Promise<TailscaleCommandAnswer | null> {
  const door = readLocalDoor(dir);
  if (!door) return null;
  const socket = await pinnedSocket({ address: door.address }, door.pin, null, { relay: null });
  const text = await new Promise<string | null>((resolve, reject) => {
    const sent = request(
      {
        method: "POST",
        path: TAILSCALE_COMMAND_PATH,
        headers: { [LOCAL_DOOR_KEY_HEADER]: door.key, "content-type": "application/json" },
        createConnection: () => socket,
        timeout: ANSWER_TIMEOUT_MS,
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve(response.statusCode === 200 ? body : null));
        response.on("error", reject);
      },
    );
    sent.on("timeout", () => sent.destroy(new Error("The door did not answer in time.")));
    sent.on("error", reject);
    sent.end(JSON.stringify({ ask }));
  }).finally(() => socket.destroy());
  return text === null ? null : tailscaleCommandAnswerSchema.parse(JSON.parse(text));
}

export type TailscaleIo = {
  ask: (ask: TailscaleCommandAsk) => Promise<TailscaleAnswer>;
  say: (lines: readonly string[]) => Promise<void> | void;
  fail: (lines: readonly string[]) => Promise<void> | void;
  /** The line that runs one of this app's commands in this computer's terminal (`ownCommand`). */
  command: (words: string) => string;
  wait: (ms: number) => Promise<void>;
  now: () => number;
};

/** The words of the two commands this one names. */
// i18n-exempt: the command's own words, the same in every language
const ON = "tailscale on";
// i18n-exempt: the command's own words, the same in every language
const LINK_PHONE = "link --phone";

const NO_DOOR: Record<NoDoor, () => readonly string[]> = {
  "not-running": () => LINK_WORDS.notRunning,
  "no-answer": () => LINK_WORDS.noAnswer,
  controls: () => [LINK_WORDS.controls[0], m.tailscaleControls()],
};

/** The status in an answer, or null once the refusal or missing app is said. */
async function statusIn(answer: TailscaleAnswer, io: TailscaleIo): Promise<TailscaleStatus | null> {
  if ("status" in answer) return answer.status;
  if ("none" in answer) await io.fail(NO_DOOR[answer.none]());
  else if (answer.refused === REMOTE_ACCESS_DISABLED)
    await io.fail([remotePolicyLine({ disableRemoteAccess: true })]);
  else await io.fail([answer.refused, ...(answer.help ? [answer.help] : [])]);
  return null;
}

const nameOf = (status: TailscaleStatus) =>
  status.dnsName || status.deviceName || status.ips[0] || "";

const failure = (status: TailscaleStatus): string[] =>
  status.state === "needs-login"
    ? [
        m.settingsDevicesTailscaleSignInUnreachable(),
        `${m.settingsDevicesTailscaleSaid()}: ${status.error}`,
      ]
    : [
        m.settingsDevicesTailscaleError(),
        ...(status.error ? [`${m.settingsDevicesTailscaleSaid()}: ${status.error}`] : []),
      ];

const unavailable = () => [
  m.settingsDevicesTailscaleUnavailable(),
  m.tailscaleGetApp(),
  `  ${TAILSCALE_DOWNLOAD_URL}`,
];

/** Runs one word against `io` and answers the exit code: 0 done, 1 not. */
export async function tailscale(ask: TailscaleCommandAsk, io: TailscaleIo): Promise<number> {
  const status = await statusIn(await io.ask(ask), io);
  if (!status) return 1;
  if (ask === "on") return untilOn(status, io);
  if (ask === "off") {
    await io.say([m.tailscaleIsOff()]);
    return 0;
  }
  await io.say(standing(status, io));
  return 0;
}

function standing(status: TailscaleStatus, io: TailscaleIo): string[] {
  if (!status.available) return unavailable();
  if (!status.enabled) return [m.tailscaleIsOff(), m.tailscaleToTurnOn(), `  ${io.command(ON)}`];
  switch (status.state) {
    case "running":
      return [
        m.tailscaleIsOn({ name: nameOf(status) }),
        ...(status.account ? [m.settingsDevicesTailscaleAccount({ account: status.account })] : []),
      ];
    case "needs-login":
      return [
        ...(status.error ? failure(status) : []),
        m.tailscaleSignInLeft(),
        `  ${io.command(ON)}`,
      ];
    case "error":
      return failure(status);
    default:
      return [m.settingsDevicesTailscaleStarting(), m.tailscaleApproval()];
  }
}

/** Follows a turned-on Tailscale until this computer is on the network, saying each step once. */
async function untilOn(first: TailscaleStatus, io: TailscaleIo): Promise<number> {
  const ends = io.now() + SIGN_IN_WAIT_MS;
  let status = first;
  let page: string | undefined;
  let startingSince: number | null = null;
  const said = new Set<string>();
  const once = async (lines: string[]) => {
    const key = lines.join("\n");
    if (said.has(key)) return;
    said.add(key);
    await io.say(lines);
  };
  for (;;) {
    if (!status.available) {
      await io.fail(unavailable());
      return 1;
    }
    if (!status.enabled) {
      await io.fail([m.tailscaleIsOff()]);
      return 1;
    }
    if (status.state === "running") {
      await io.say([
        m.tailscaleIsOn({ name: nameOf(status) }),
        "",
        m.tailscalePhoneNext(),
        `  ${io.command(LINK_PHONE)}`,
      ]);
      return 0;
    }
    if (status.state !== "starting") startingSince = null;
    if (status.state === "needs-login" && status.authUrl) {
      if (status.authUrl !== page) {
        page = status.authUrl;
        await io.say([
          m.tailscaleSignInPage(),
          m.tailscaleNoAccount(),
          "",
          ...terminalCode(phoneCodeModules(page)),
          "",
          page,
          "",
          m.tailscaleWaits(),
        ]);
      }
    } else if (status.error) await once(failure(status));
    else if (status.state === "needs-login")
      await once([m.settingsDevicesTailscaleSignInWaiting()]);
    else {
      // A network that approves new devices holds a signed-in computer here until it does.
      startingSince ??= io.now();
      await once([m.settingsDevicesTailscaleStarting()]);
      if (io.now() - startingSince >= APPROVAL_AFTER_MS) await once([m.tailscaleApproval()]);
    }
    if (io.now() >= ends) {
      await io.fail([m.tailscaleStillWaits()]);
      return 1;
    }
    await io.wait(ASK_AGAIN_MS);
    const next = await statusIn(await io.ask("status"), io);
    if (!next) return 1;
    status = next;
  }
}

/** The whole command, writing to this process's own output as it goes. */
export async function runTailscaleCommand(
  words: readonly string[],
  dataDir: string,
  command: TailscaleIo["command"],
): Promise<number> {
  const write = (stream: NodeJS.WriteStream, lines: readonly string[]) =>
    new Promise<void>((done) => stream.write(`${lines.join("\n")}\n`, () => done()));
  if (inCrewShell(process.env)) {
    await write(process.stderr, [CREW_SHELL_REFUSED]);
    return 1;
  }
  const ask = tailscaleAsked(words);
  if (!ask) {
    await write(process.stderr, [...TAILSCALE_USAGE, m.tailscaleUsageHelp()]);
    return 2;
  }
  return tailscale(ask, {
    ask: (each) => askTailscale(dataDir, each),
    say: (lines) => write(process.stdout, lines),
    fail: (lines) => write(process.stderr, lines),
    command,
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: Date.now,
  });
}
