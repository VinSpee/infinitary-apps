import { git } from "./git";

/** Those of `commits` that are in this clone. */
export async function readableCommits(
  repoDir: string,
  commits: readonly string[],
): Promise<string[]> {
  if (!commits.length) return [];
  return (await git(repoDir, ["rev-list", "--ignore-missing", "--no-walk", ...commits]))
    .split("\n")
    .filter(Boolean);
}

/**
 * Which of `commits` are part of `at`, in one walk however many there are. A
 * commit that is not here reads as no part of it.
 */
export async function heldIn(
  repoDir: string,
  commits: readonly string[],
  at: string,
): Promise<Set<string>> {
  return heldAmong(repoDir, await readableCommits(repoDir, commits), at);
}

/**
 * As `heldIn`, where a commit whose own history this clone lacks costs only
 * its own answer: it is asked about alone, and is no part of `at` when git
 * cannot say.
 */
export async function readablyHeldIn(
  repoDir: string,
  commits: readonly string[],
  at: string,
): Promise<Set<string>> {
  const here = await readableCommits(repoDir, commits);
  try {
    return await heldAmong(repoDir, here, at);
  } catch (caught) {
    if (!isUnreadable(caught)) throw caught;
  }
  const { held, unread } = await heldInHalves(repoDir, here, at);
  for (const commit of unread) if (await holds(repoDir, at, commit)) held.add(commit);
  return held;
}

async function heldAmong(
  repoDir: string,
  here: readonly string[],
  at: string,
): Promise<Set<string>> {
  if (!here.length) return new Set();
  const listed = await git(repoDir, ["rev-list", ...here, `^${at}`]);
  const outside = new Set(listed.split("\n"));
  return new Set(here.filter((commit) => !outside.has(commit)));
}

/**
 * `heldAmong` for the commits whose history is all here, and the `unread`
 * rest. Git fails a walk over many commits without saying whose history it
 * could not read, so a failed walk is asked again in halves. It takes only
 * commits already found here: in a partial clone git tries to download each
 * missing commit it is given by name, for minutes where the remote is slow.
 */
async function heldInHalves(
  repoDir: string,
  here: readonly string[],
  at: string,
): Promise<{ held: Set<string>; unread: string[] }> {
  try {
    return { held: await heldAmong(repoDir, here, at), unread: [] };
  } catch (caught) {
    if (!isUnreadable(caught)) throw caught;
  }
  if (here.length === 1) return { held: new Set(), unread: [...here] };
  const middle = Math.ceil(here.length / 2);
  const first = await heldInHalves(repoDir, here.slice(0, middle), at);
  const second = await heldInHalves(repoDir, here.slice(middle), at);
  return {
    held: new Set([...first.held, ...second.held]),
    unread: [...first.unread, ...second.unread],
  };
}

/**
 * Nearest recorded version the head builds on, excluding the head itself: of
 * two where neither builds on the other, the one named first. A project's
 * record names hundreds of versions, so the number of gits this starts never
 * grows with them while git can read their history.
 */
export async function nearestAncestor(
  repoDir: string,
  head: string,
  versions: readonly string[],
): Promise<string | undefined> {
  const named = [...new Set(versions)].filter((version) => version !== head);
  const held = await readablyHeldIn(repoDir, named, head);
  const under = named.filter((version) => held.has(version));
  if (under.length < 2) return under[0];
  try {
    const buildsOn = await buildsOnAmong(repoDir, under);
    return under.reduce((nearest, version) => (buildsOn(version, nearest) ? version : nearest));
  } catch (caught) {
    if (!isUnreadable(caught)) throw caught;
  }
  // The history under the head is itself damaged: a walk can call a version held that git cannot
  // place among the others, so each is asked about the head again before it may be the nearest.
  let nearest: string | undefined;
  for (const version of under)
    if (
      (await holds(repoDir, head, version)) &&
      (nearest === undefined || (await holds(repoDir, version, nearest)))
    )
      nearest = version;
  return nearest;
}

/** Whether git ran and could not read an object it needed: not a git that was stopped or never started. */
const isUnreadable = (caught: unknown) => (caught as { code?: unknown }).code === 128;

/** Whether `commit` holds `older`, asked of these two alone; false where git cannot read their history. */
async function holds(repoDir: string, commit: string, older: string): Promise<boolean> {
  try {
    await git(repoDir, ["merge-base", "--is-ancestor", older, commit]);
    return true;
  } catch (caught) {
    if (isUnreadable(caught) || (caught as { code?: unknown }).code === 1) return false;
    throw caught;
  }
}

/** Says of any two of `commits` whether the first holds the second, from one read of the history between them. */
async function buildsOnAmong(
  repoDir: string,
  commits: readonly string[],
): Promise<(commit: string, older: string) => boolean> {
  // Every one of them holds `shared`, so the history below it says nothing about their order.
  const shared = await git(repoDir, ["merge-base", "--octopus", ...commits]).catch(
    (caught: unknown) => {
      // Git exits 1, with no words, where they share no history.
      if ((caught as { code?: unknown }).code === 1) return undefined;
      throw caught;
    },
  );
  const listed = await git(repoDir, [
    "rev-list",
    "--parents",
    ...commits,
    ...(shared ? [`^${shared}`] : []),
  ]);
  const parents = new Map(
    listed.split("\n").map((line) => {
      const [commit = "", ...on] = line.split(" ");
      return [commit, on] as const;
    }),
  );
  return (commit, older) => {
    if (older === shared) return true;
    const seen = new Set([commit]);
    for (const each of seen) {
      if (each === older) return true;
      for (const parent of parents.get(each) ?? []) seen.add(parent);
    }
    return false;
  };
}
