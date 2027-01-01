import { parse } from "yaml";
import { ForgeAllowanceSpent, ForgeError } from "../../forge";

/** The folder GitHub Actions reads a project's workflows from. */
const WORKFLOWS = ".github/workflows";
/** How many files' triggers are kept, by the content id GitHub gives each. */
const KEPT_FILES = 2_000;
/** What `pull_request` and `pull_request_target` start on where a workflow names no `types`. */
const DEFAULT_TYPES = ["opened", "synchronize", "reopened"];

const REQUEST_EVENTS = ["pull_request", "pull_request_target"] as const;
export type RequestEvent = (typeof REQUEST_EVENTS)[number];

type Trigger = { event: RequestEvent; types: string[] };
type WorkflowFile = { name?: string; triggers: Trigger[]; jobs: string[] };

/** A workflow whose file starts it when a pull request is marked ready. */
export type StartsOnReady = {
  path: string;
  event: RequestEvent;
  name: string;
  /** Its checks as its file names them: a job's name, or its id where it gives none. */
  jobs: string[];
  /** Whether opening and pushing to the pull request both start it too, a draft included. */
  onPush: boolean;
  /** Whether nothing but marking it ready, of the things that start checks on a draft, starts it. */
  onlyReady: boolean;
};

const files = new Map<string, WorkflowFile>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const words = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((one) => typeof one === "string");

/** What a workflow file says of the pull request events that start it, and its jobs' names. */
export function workflowFileOf(text: string): WorkflowFile {
  let read: unknown;
  try {
    read = parse(text);
  } catch {
    // GitHub starts no run of a file it cannot read either.
    return { triggers: [], jobs: [] };
  }
  if (!isRecord(read)) return { triggers: [], jobs: [] };
  const { on } = read;
  const triggers = REQUEST_EVENTS.flatMap((event): Trigger[] => {
    if (!isRecord(on)) return words(on).includes(event) ? [{ event, types: DEFAULT_TYPES }] : [];
    if (!(event in on)) return [];
    const options = on[event];
    const types = isRecord(options) && options.types != null ? words(options.types) : DEFAULT_TYPES;
    return [{ event, types }];
  });
  const jobs = Object.entries(isRecord(read.jobs) ? read.jobs : {}).map(([id, job]) =>
    isRecord(job) && typeof job.name === "string" ? job.name : id,
  );
  return { ...(typeof read.name === "string" ? { name: read.name } : {}), triggers, jobs };
}

/**
 * Whether a check of this name may be the job's own: a job of a matrix adds its values and one of
 * a reusable workflow its inner job, and a name with an expression is known only once it runs.
 */
export function mayBeJob(job: string, check: string): boolean {
  const name = job
    .split(/\$\{\{.*?\}\}/)
    .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${name}(?: \\(.*| / .*)?$`, "s").test(check);
}

/**
 * The workflows marking a pull request ready starts: those whose file names `ready_for_review`,
 * which GitHub's default types leave out. A `pull_request` run takes its file from the pull
 * request's own version, the first of `versions` GitHub has: its test merge, which can be absent
 * or gone, then its head. A `pull_request_target` run takes it from the default branch. Undefined
 * where any of the files could not be read, which never means that nothing starts.
 */
export async function startsOnReady(
  repoPath: string,
  versions: readonly (string | null | undefined)[],
  read: (path: string) => Promise<unknown>,
): Promise<StartsOnReady[] | undefined> {
  const starts: StartsOnReady[] = [];
  for (const event of REQUEST_EVENTS) {
    const refs =
      event === "pull_request"
        ? versions.flatMap((version) => (version ? `?ref=${encodeURIComponent(version)}` : []))
        : [""];
    let listed: Awaited<ReturnType<typeof filesAt>> = "none";
    for (const ref of refs) if (listed === "none") listed = await filesAt(repoPath, ref, read);
    if (listed === "none") continue;
    if (!listed) return undefined;
    for (const { path, file } of listed) {
      const types = file.triggers.find((trigger) => trigger.event === event)?.types;
      if (!types?.includes("ready_for_review")) continue;
      starts.push({
        path,
        event,
        name: file.name ?? path,
        jobs: file.jobs,
        onPush: types.includes("opened") && types.includes("synchronize"),
        onlyReady: !DEFAULT_TYPES.some((type) => types.includes(type)),
      });
    }
  }
  return starts;
}

/** The workflow files at `ref`; undefined where one could not be read, "none" for no such folder or ref. */
async function filesAt(
  repoPath: string,
  ref: string,
  read: (path: string) => Promise<unknown>,
): Promise<{ path: string; file: WorkflowFile }[] | "none" | undefined> {
  let refused = false;
  const get = (path: string) =>
    read(`${repoPath}/contents/${path}${ref}`).catch((caught: unknown) => {
      if (!(caught instanceof ForgeError) || caught instanceof ForgeAllowanceSpent) throw caught;
      if (caught.failure === "permission") refused = true;
      else if (caught.failure !== "not-found") throw caught;
      return null;
    });
  const listed = await get(WORKFLOWS);
  if (refused) return undefined;
  if (listed === null) return "none";
  const entries = (
    Array.isArray(listed) ? (listed as { type?: string; path?: string; sha?: string }[]) : []
  ).filter((entry) => entry.type === "file" && /\.ya?ml$/.test(entry.path ?? ""));
  const found: { path: string; file: WorkflowFile }[] = [];
  for (const { path, sha } of entries) {
    if (!path) continue;
    let file = sha ? files.get(sha) : undefined;
    if (!file) {
      const answer = (await get(path.split("/").map(encodeURIComponent).join("/"))) as {
        content?: string;
        encoding?: string;
      } | null;
      // GitHub gives a file too large for this read no content.
      if (answer?.encoding !== "base64") return undefined;
      file = workflowFileOf(Buffer.from(answer.content ?? "", "base64").toString("utf8"));
      if (sha) files.set(sha, file);
      if (files.size > KEPT_FILES) files.delete(files.keys().next().value as string);
    }
    found.push({ path, file });
  }
  return found;
}
