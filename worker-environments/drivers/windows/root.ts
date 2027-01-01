import { readFile } from "node:fs/promises";
import type { NewContainer } from "../container/runtimes.ts";
import { flatten } from "./layers.ts";
import type { Image } from "./registry.ts";
import { contentPadding, entryHeader, ownEntry } from "./tar.ts";

/** Where the driver's own files and the task's image are, in the Linux that holds an environment. */
export const OURS = "/workenv";
export const SETTINGS = `${OURS}/settings`;
export const IMAGE_FOLDER = "/env";
/** Where the scripts keep what holds only while the environment runs. */
export const RUN = "/run/workenv";
/** Perl warns of a language the Linux has not, among the command's own errors. */
const PERL = ["/usr/bin/env", "LC_ALL=C", "/usr/bin/perl"];
export const START = [...PERL, `${OURS}/start.pl`, SETTINGS];

/** Whose command it is: the task's own, in its workspace, or one of the driver's, as the image's user or as root. */
export type For = "task" | "driver" | "root";

/** A command as the Linux around the environment gets it. The values go by numbers, so none steers the way there. */
export function guestCommand(
  whose: For,
  command: readonly string[],
  values: Readonly<Record<string, string>> = {},
): { words: string[]; given: Record<string, string> } {
  const names = Object.keys(values);
  return {
    words: [
      ...PERL,
      ...[`${OURS}/exec.pl`, SETTINGS, whose, String(names.length)],
      ...names,
      ...command,
    ],
    given: Object.fromEntries(
      Object.values(values).map((value, index) => [`WORKENV_V_${index}`, value]),
    ),
  };
}

/** One of the driver's own scripts, with `args` as its $1 on. */
export const shell = (script: string, args: readonly string[]) => [
  ...["/bin/sh", "-c", script, "workenv"],
  ...args,
];
/** Tells the image's programs where names are looked up: $1 is the whole file. */
export const NAME_SERVERS = 'rm -f /etc/resolv.conf; printf "%s\\n" "$1" >/etc/resolv.conf';
/** The first of the 65,536 user numbers an environment's own become outside it. */
const FIRST_USER = 100_000;

/** Each name's settings, NUL-ended, as start.pl and exec.pl read them. */
export function guestSettings(settings: Record<string, string | readonly string[]>): string {
  return Object.entries(settings)
    .flatMap(([name, value]) =>
      (typeof value === "string" ? [value] : value).map((one) => `${name}=${one}\0`),
    )
    .join("");
}

/** `network`: none, one of its own through slirp4netns, or its machine's where it is alone in one. */
export function settingsOf(
  container: NewContainer,
  { settings }: Image,
  network: "none" | "open" | "machine",
): string {
  return guestSettings({
    run: RUN,
    root: IMAGE_FOLDER,
    cgroup: `/sys/fs/cgroup/${container.name}`,
    shift: String(FIRST_USER),
    host: container.name.replace(/^workenv-/, "").slice(0, 12),
    cpus: String(container.cpus),
    memory: String(container.memoryMiB),
    network,
    slirp: `${OURS}/slirp4netns`,
    user: settings.user,
    env: [...settings.env, ...Object.entries(container.env).map((one) => one.join("="))],
    keeper: container.script,
    args: container.args.join(" "),
  });
}

export type OwnFile = { path: string; text: Buffer | string; mode: number };

/** The scripts that run on the trusted side inside. */
export async function guestScripts(guest: URL): Promise<OwnFile[]> {
  return Promise.all(
    ["start.pl", "exec.pl", "refuse.pl"].map(async (file) => ({
      path: `${OURS}/${file}`,
      text: await readFile(new URL(file, guest)),
      mode: 0o600,
    })),
  );
}

export async function* ownFiles(files: readonly OwnFile[]): AsyncGenerator<Buffer> {
  for (const { path, text, mode } of files) {
    const data = Buffer.from(text);
    yield entryHeader(ownEntry(`.${path}`, { mode, size: data.length }));
    yield data;
    yield contentPadding(data.length);
  }
}

const under = (folder: string, path: string) => (path === "./" ? folder : `${folder}${path}`);
const owned = (id: number) => FIRST_USER + (id < 65_536 ? id : 65_534);

/** The files of the Linux that holds an environment, where an image is one. */
export const outerRoot = ({ layers }: Image): AsyncGenerator<Buffer> =>
  flatten(layers, (entry) => ({ ...entry, path: under("./", entry.path) }));

/** The task's image under its own folder, owned by the environment's users, who are nobody outside it. */
export const imageRoot = ({ layers }: Image): AsyncGenerator<Buffer> =>
  flatten(layers, (entry) => ({
    ...entry,
    path: under(`.${IMAGE_FOLDER}/`, entry.path),
    uid: owned(entry.uid),
    gid: owned(entry.gid),
  }));
