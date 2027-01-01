import { type DriverCommand, type ExecFace, execArgs } from "./client.ts";

/**
 * Git's address for a repository inside, reached through a driver's exec face
 * alone. Git starts the driver itself, so its `ext` transport must be allowed
 * for that one command (`protocol.ext.allow=always`). `options` are git's own,
 * for the side that runs inside.
 */
export function gitAddress(
  driver: Pick<DriverCommand, "command" | "args">,
  id: string,
  path: string,
  options: readonly string[] = [],
): string {
  const command = gitCommand(path, options);
  return extAddress([driver.command, ...driver.args, ...execArgs(id, command)]);
}

/** `gitAddress` through a face that is called. */
export async function gitAddressThrough(
  face: ExecFace,
  id: string,
  path: string,
  options: readonly string[] = [],
): Promise<string> {
  const launch = (await face.open(id))(gitCommand(path, options), {});
  return extAddress([launch.command, ...launch.args]);
}

/** Stands where git puts the name of its other side's program, until the words around it are settled. */
const SERVICE = "\0";

const gitCommand = (path: string, options: readonly string[]) => ["git", ...options, SERVICE, path];

/** Git splits the address at its spaces and reads % as the start of a mark of its own. */
const extAddress = (words: readonly string[]) =>
  `ext::${words
    .map((word) => word.replaceAll("%", "%%").replaceAll(" ", "% ").replace(SERVICE, "%s"))
    .join(" ")}`;
