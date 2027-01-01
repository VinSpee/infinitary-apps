import { defaultBranchName } from "./changeReading";
import { git } from "./git";
import { OLDER_SEEDED_REF, SEEDED_REF } from "./workspaceRefs";
import type { TaskWorkspace } from "./workspaceService";

/**
 * Destinations that can prove task commits were integrated: the local
 * default branch a local merge lands in, and, without a local pull, the
 * checked-out branch's upstream and each remote's declared default branch,
 * and with a working branch set, that branch locally and on each remote.
 * The task branch's own tracking ref is never a destination.
 * Every optional ref is discovered and verified independently so one stale
 * remote does not hide work or invalidate the final reachability count.
 */
export async function trackedIntegrationRefs(
  workspace: TaskWorkspace,
  workingBranch?: string | null,
): Promise<string[]> {
  const { repoDir, branch } = workspace;
  const taskRemoteRefs = new Set<string>();
  const candidates = new Set<string>();
  // What the home sent this computer's default workspace is where its tasks
  // started, so it is merged work, not the task's.
  candidates.add(SEEDED_REF);
  candidates.add(OLDER_SEEDED_REF);
  // The local default branch is where a local merge lands (`landTaskWork`),
  // whichever branch the folder has checked out.
  candidates.add(`refs/heads/${await defaultBranchName(repoDir)}`);
  const into = workingBranch?.trim();
  if (into) candidates.add(`refs/heads/${into}`);

  try {
    const remotes = (await git(repoDir, ["remote"]))
      .split("\n")
      .map((remote) => remote.trim())
      .filter(Boolean);
    for (const remote of remotes) {
      taskRemoteRefs.add(`refs/remotes/${remote}/${branch}`);
      // Named, never found by listing refs/remotes: git opens a file for every
      // unpacked branch there, and each task's own remote adds a whole set (#2411).
      candidates.add(`refs/remotes/${remote}/HEAD`);
      if (into) candidates.add(`refs/remotes/${remote}/${into}`);
    }
  } catch {
    // No configured remotes.
  }

  try {
    const head = await git(repoDir, ["symbolic-ref", "--quiet", "HEAD"]);
    const upstream = await git(repoDir, ["for-each-ref", "--format=%(upstream)", head]);
    if (upstream) candidates.add(upstream);
  } catch {
    // Detached HEAD or no upstream.
  }

  const integrationRefs: string[] = [];
  for (const candidate of candidates) {
    let destination = candidate;
    try {
      destination = await git(repoDir, ["symbolic-ref", "--quiet", candidate]);
    } catch {
      // A direct remote-tracking ref is expected to be non-symbolic.
    }
    if (taskRemoteRefs.has(candidate) || taskRemoteRefs.has(destination)) continue;
    try {
      // Exactly this ref: when it is missing, rev-parse falls back to a tag or
      // branch of that whole name, and unmerged work would count as merged.
      await git(repoDir, ["show-ref", "--verify", "--quiet", candidate]);
      await git(repoDir, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
      integrationRefs.push(candidate);
    } catch {
      // A stale optional ref must not poison the valid destinations.
    }
  }
  return integrationRefs;
}
