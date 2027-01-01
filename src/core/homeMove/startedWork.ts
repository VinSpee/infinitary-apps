import { access } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { preparedPublicationRemote } from "@shared/contributions";
import type { HomeMoveManifestHead } from "@shared/homeMove";
import { said, saidLine, saidPart, saidPartSchema } from "@shared/i18n/said";
import { UNPUSHED_LIMIT } from "@shared/workCopies";
import { z } from "zod";
import { pathRulesOf } from "../folderMove/pathRules";
import { appPathsFor } from "../paths";
import { openDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { lastTakeover, type Takeover } from "../tasks/lastTakeover";
import { TaskWriter } from "../tasks/taskWriter";
import { isAncestor, resolveCommit } from "../workspace/changeReading";
import { NO_PROMPT } from "../workspace/clone";
import { copyKeeper } from "../workspace/copyKeeper";
import { git, REMOTE_TIMEOUT_MS } from "../workspace/git";
import { pushedTipOf } from "../workspace/taskBranches";

/**
 * The work a takeover brings back (docs/devices.md, "What the takeover
 * brings back"): the record crossed in the copy, and no working copy did, so
 * each task the old home itself ran gets its pushed branch and its folder
 * again from where its project lives, or goes on in the folder it left here
 * when that still holds its work. What was never pushed is only on the
 * computer that made it, and is named on the task and in the takeover's answer.
 */

const REF = "refs/infinitary/brought-back/";
/** Read by git as `git clone` is: a large project's branch may take as long. */
const FETCH_TIMEOUT_MS = 30 * 60_000;

/** What stayed behind: each task by name, with why and which computer has it, and the projects that start empty here. */
export const workLeftSchema = z.object({
  tasks: z.array(
    z.object({ task: z.string(), computer: z.string(), why: z.array(saidPartSchema).min(1) }),
  ),
  projects: z.array(z.string()),
});
export type WorkLeft = z.infer<typeof workLeftSchema>;

export type BringBackInput = {
  /** The data folder the record was just placed in. */
  homeData: string;
  move: string;
  manifest: HomeMoveManifestHead;
  /** Each project's folder here and what cloning it came to. */
  projects: readonly { path: string; name: string; cloned: boolean; remotes: Remotes }[];
  /** Hears each folder before it is made, so an undo removes it. */
  made: (dir: string) => void;
  copying: (pid: number) => void;
  log: (line: string) => void;
};

type Remotes = HomeMoveManifestHead["projects"][number]["remotes"];
type Back = { head: string; dir: string; kept?: true };

/**
 * The earlier takeover's note while the work it left behind is still only
 * where it says: `commits`, the ones missing now, were missing then, or the
 * task had no folder on the computer that took over then. Undefined for work
 * that computer's own folder holds.
 */
export function workStillOn(
  before: Takeover | undefined,
  commits: readonly string[],
): Takeover | undefined {
  if (!before?.back) return before;
  return commits.length && commits.every((commit) => before.commits.includes(commit))
    ? before
    : undefined;
}

export async function bringBackStartedWork(input: BringBackInput): Promise<WorkLeft> {
  const { homeData, manifest, log } = input;
  const left: WorkLeft = {
    tasks: [],
    projects: input.projects
      .filter((project) => !project.cloned && project.remotes.length)
      .map((project) => project.name),
  };
  const db = openDatabase(homeData);
  try {
    const writer = new TaskWriter({ db });
    const inbox = new InboxStore(db);
    const contained = new Set<string>();
    const paths = appPathsFor(homeData);
    const workspace = copyKeeper(
      {
        worktreesDir: paths.worktreesDir,
        worktreeTrashDir: paths.worktreeTrashDir,
        worktreePoolDir: paths.worktreePoolDir,
        defaultWorkspaceDir: paths.defaultWorkspaceDir,
      },
      {
        knownHosts: () => [],
        pool: false,
        fetchTimeoutMs: REMOTE_TIMEOUT_MS,
        ownClone: (id) => contained.has(id),
      },
    );
    const heads = headsAt(log);
    for (const id of writer.store.liveOrClosedSinceIds(Number.POSITIVE_INFINITY)) {
      const record = writer.store.get(id);
      if (!record || !startedOnOldHome(record)) continue;
      const project = input.projects.find((each) => each.path === record.repoDir);
      const before = lastTakeover(writer.events, id);
      let why = saidPart("recordTakeoverWhyNotFound");
      let head: string | undefined;
      if (project && !project.cloned && project.remotes.length)
        why = saidPart("recordTakeoverWhyNotCloned", { project: project.name });
      else if (project?.cloned)
        try {
          head = await pushedHead(record, project, heads.of, input.copying);
          if (!head && heads.unread(project.path)) why = saidPart("recordTakeoverWhyNotRead");
        } catch (caught) {
          // i18n-exempt: a line of the work log, never shown
          log(`could not read the pushed branch of ${id}: ${String(caught)}`);
          why = saidPart("recordTakeoverWhyFailed");
        }
      let back: Back | undefined = await folderHolding(record, before, head);
      if (!back && project && head)
        try {
          const dir = await freeDir(homeData, record);
          input.made(dir);
          if (record.runsIn) contained.add(id);
          await workspace.createTaskWorktree(
            id,
            project.path,
            { headSha: head, copy: dir },
            preparedPublicationRemote(record),
            { moving: record.branch },
          );
          back = { head, dir };
        } catch (caught) {
          // i18n-exempt: a line of the work log, never shown
          log(`could not bring back the working copy of ${id}: ${String(caught)}`);
          why = saidPart("recordTakeoverWhyFailed");
        }
      if (project) await git(project.path, ["update-ref", "-d", `${REF}${id}`]).catch(() => "");
      const lost = back
        ? await missingFrom(back.dir, back.head, record)
        : (record.delivery?.unpushed?.commits ?? []);
      const missing = lost.length;
      const earlier = back?.kept ? undefined : workStillOn(before, lost);
      const { computer, folder } = earlier ?? {
        computer: manifest.name,
        folder: folderThere(record, homeData, manifest),
      };
      const commits = commitsPart(missing);
      const at = writer.now();
      const line = !back
        ? missing
          ? said("recordTakeoverLeftCommits", { why, commits, computer, folder })
          : said("recordTakeoverLeft", { why, computer, folder })
        : missing
          ? said("recordTakeoverPartly", { commits, computer, folder, head: back.head.slice(0, 7) })
          : back.kept
            ? said("recordTakeoverKept", { computer: manifest.name })
            : said("recordTakeoverBack", { computer: manifest.name, head: back.head.slice(0, 7) });
      // Never the path of a folder an earlier stay left: its files would open as the task's own.
      const dir = back?.dir ?? (await freeDir(homeData, record));
      const takeover: Takeover = { back: Boolean(back), computer, folder, commits: lost };
      writer.write(() => {
        writer.patch(id, {
          worktreeDir: dir,
          ...(back ? { workspaceState: "present" as const } : {}),
          updatedAt: at,
        });
        const words = saidLine(line);
        writer.addEvent({
          taskId: id,
          at,
          actor: "host",
          kind: "note",
          text: words.text,
          data: { news: !back || missing > 0, said: words.said, takeover },
          feed: !back || missing > 0,
        });
      })();
      if (back)
        inbox.enqueueSteerOnce(id, {
          facts: {
            kind: "work-brought-back",
            computer: manifest.name,
            folder: back.kept ? back.dir : folder,
            head: back.head,
            missing,
            ...(back.kept ? { kept: true as const } : {}),
            ...(earlier ? { holder: computer } : {}),
          },
          once: `work-brought-back:${input.move}`,
        });
      if (!back || missing)
        left.tasks.push({
          task: `${record.key || record.id} "${record.title.slice(0, 80)}"`,
          computer,
          why: [...(back ? [] : [why]), ...(missing ? [commits] : [])],
        });
    }
  } finally {
    db.close();
  }
  return left;
}

/** Whether the old home itself ran the task in a working copy of its own, which did not cross. */
function startedOnOldHome(record: TaskRecord): boolean {
  return (
    record.kind === "work" &&
    record.status === "active" &&
    !record.deviceId &&
    Boolean(record.branch && record.worktreeDir)
  );
}

/**
 * The commit the task's branch is at where it was pushed, brought into the
 * project here. A task pushes to its own remote's push address, or the
 * project's, so those are read before what the clone brought; a review's
 * branch is never pushed, and its copy starts at the version it reads.
 */
async function pushedHead(
  record: TaskRecord,
  project: BringBackInput["projects"][number],
  headsOf: (repo: string, url: string) => Promise<ReadonlyMap<string, string>>,
  copying: (pid: number) => void,
): Promise<string | undefined> {
  const { path, remotes } = project;
  const own = preparedPublicationRemote(record);
  const at = async (urls: readonly (string | undefined)[]) => {
    for (const url of new Set(urls)) {
      if (!url || url === remotes[0]?.url) continue;
      if (!(await headsOf(path, url)).has(record.branch)) continue;
      const ref = `${REF}${record.id}`;
      await git(
        path,
        ["fetch", "--no-auto-maintenance", "--", url, `+refs/heads/${record.branch}:${ref}`],
        { timeoutMs: FETCH_TIMEOUT_MS, env: NO_PROMPT, onStart: copying },
      );
      return git(path, ["rev-parse", `${ref}^{commit}`]);
    }
    return undefined;
  };
  const pushed =
    (await at([own?.pushOrigin, ...remotes.flatMap((remote) => remote.pushUrls ?? [])])) ??
    (await pushedTipOf(path, record.branch)) ??
    (await at([own?.origin, ...remotes.map((remote) => remote.url)]));
  if (pushed) return pushed;
  const reads = record.shape?.kind === "review" ? record.delivery?.headSha : undefined;
  return (reads && (await resolveCommit(path, reads))) || undefined;
}

/** Each address's branches, asked once a takeover; one that cannot be read holds none, and marks its project unread. */
function headsAt(log: (line: string) => void) {
  const read = new Map<string, Promise<ReadonlyMap<string, string>>>();
  const unread = new Set<string>();
  const of = (repo: string, url: string) => {
    const known = read.get(url);
    if (known) return known;
    const asked = git(repo, ["ls-remote", "--heads", "--", url], {
      timeoutMs: REMOTE_TIMEOUT_MS,
      env: NO_PROMPT,
    }).then(
      (out) =>
        new Map(
          out.split("\n").flatMap((line) => {
            const [sha, ref] = line.split("\t");
            return sha && ref ? [[ref.replace(/^refs\/heads\//, ""), sha] as const] : [];
          }),
        ),
      () => {
        // i18n-exempt: a line of the work log, never shown
        log("could not read the branches one of a project's remotes holds");
        unread.add(repo);
        return new Map<string, string>();
      },
    );
    read.set(url, asked);
    return asked;
  };
  return { of, unread: (repo: string) => unread.has(repo) };
}

/** Whether the commit `head` of the repository at `dir` holds `commit`. */
const holds = async (dir: string, commit: string, head: string) =>
  Boolean(await resolveCommit(dir, commit)) && (await isAncestor(dir, commit, head));

/** The commits last read as unpushed there that `head` does not hold here. */
async function missingFrom(dir: string, head: string, record: TaskRecord): Promise<string[]> {
  if (record.shape?.kind === "review") return [];
  const missing: string[] = [];
  for (const commit of record.delivery?.unpushed?.commits ?? [])
    if (!(await holds(dir, commit, head))) missing.push(commit);
  return missing;
}

/**
 * The task's own folder where it still stands, as on the computer that ran
 * it before another took over: a checkout on the task's branch that holds
 * the pushed version, `head` or else the one on record, and every commit
 * last read there. It is taken as it is, edits never committed included. A
 * folder without one of them is an earlier stay's.
 */
async function folderHolding(
  record: TaskRecord,
  before: Takeover | undefined,
  head: string | undefined,
): Promise<Back | undefined> {
  const { checkTarget, headSha, localTip, unpushed } = record.delivery ?? {};
  // While the checks follow another change, `headSha` is that change's version.
  const pushed = head ?? (checkTarget ? undefined : headSha);
  const known = [pushed, localTip?.head, ...(unpushed?.commits ?? [])].filter((each) => !!each);
  for (const dir of new Set([record.worktreeDir, before?.folder])) {
    if (!dir || !(await isThere(join(dir, ".git")))) continue;
    const on = await git(dir, ["symbolic-ref", "--short", "HEAD"]).catch(() => "");
    const tip = on === record.branch && (await resolveCommit(dir, "HEAD"));
    if (!tip) continue;
    const held = await Promise.all(known.map((commit) => holds(dir, commit as string, tip)));
    if (held.every(Boolean)) return { head: tip, dir, kept: true };
  }
  return undefined;
}

const isThere = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The task's own folder path, or one beside it: a folder an earlier stay left here is never written over. */
async function freeDir(homeData: string, record: TaskRecord): Promise<string> {
  const inside = relative(homeData, record.worktreeDir);
  const own =
    inside.startsWith("..") || isAbsolute(inside)
      ? join(appPathsFor(homeData).worktreesDir, record.id)
      : record.worktreeDir;
  let dir = own;
  for (let n = 2; await isThere(dir); n++) dir = `${own}-${n}`;
  return dir;
}

/** The task's folder as the old home names it. */
function folderThere(record: TaskRecord, homeData: string, manifest: HomeMoveManifestHead): string {
  const dir = record.worktreeDir;
  if (!dir.startsWith(`${homeData}${sep}`)) return dir;
  const rules = pathRulesOf(manifest.from.userData);
  return [manifest.from.userData, ...dir.slice(homeData.length + 1).split(sep)].join(rules.sep);
}

function commitsPart(count: number) {
  return count >= UNPUSHED_LIMIT
    ? saidPart("recordTakeoverCommitsMore", { count })
    : saidPart("recordTakeoverCommits", { count });
}
