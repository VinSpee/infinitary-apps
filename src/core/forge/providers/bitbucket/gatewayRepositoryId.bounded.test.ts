import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ForgeWriteAsk } from "@shared/writeAsk";
import { afterEach, expect, it } from "vitest";
import { freshDatabase } from "../../../../../tests/helpers/database";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { clickKeptWrite } from "../../../../../tests/helpers/taskDelivery";
import { GithubGatewayService } from "../../../orchestrator/githubGateway";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { seedProject } from "../../../workspace/seedProject";
import type { GithubWriteInput } from "../../api";
import { MERGE_WRITE_REFUSAL } from "../../apiWriteGuard";
import { BitbucketForge } from "./bitbucketForge";

/**
 * Bounded check of docs/forge.md, "Merges and the default branch use the
 * merge card", for a Bitbucket Cloud repository, however its path names it:
 *
 * 1. No path that sends a write sends one that merges, that changes which
 *    branch is the main one, or that creates, deletes or commits to the main
 *    branch, the project's working branch or the branch an open task goes
 *    into; its answer points to the merge card.
 * 2. A write to any other branch, or to no branch, is sent.
 * 3. While a repository named other than by its slugs cannot be read, a write
 *    that names a branch is not sent.
 *
 * Every case: each write below, through each path that sends one, at each
 * name Bitbucket's public API answers for a repository, on one that reads
 * and one that does not. A call with no project of its own cannot read the
 * main branch of a repository named by its slugs, so there only the merges
 * are checked.
 */

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const WORKSPACE = "{02b941e3-cfaa-40f9-9a58-cec53e20bdc3}";
const REPOSITORY = "{3d76c1e2-d4bb-4baf-a957-ad7ba71f88c2}";
const coded = encodeURIComponent;

/** The repository's own slugs, and its path with a letter escaped. */
const SLUGS = ["/repositories/field-team/field-notes", "/%72epositories/Field-Team/field-notes"];
const OTHER_NAMES = [
  `/repositories/field-team/${coded(REPOSITORY)}`,
  `repositories/field-team/${REPOSITORY}`,
  `/%72epositories/field-team/${coded(REPOSITORY.toUpperCase())}`,
  `/repositories/${coded(WORKSPACE)}/field-notes`,
  `/repositories/${coded(WORKSPACE)}/${coded(REPOSITORY)}`,
  `/repositories/%7B%7D/${coded(REPOSITORY)}`,
  "/repositories/field-team/field-notes.git",
  "/repositories/Field-Team/Field-Notes.GIT",
];

type Write = { method: GithubWriteInput["method"]; rest: string; body?: Record<string, unknown> };

const MERGES: Write[] = [
  { method: "POST", rest: "/pullrequests/3/merge", body: { merge_strategy: "squash" } },
  { method: "POST", rest: "/pullrequests/3/merge/?async=true" },
  { method: "PUT", rest: "", body: { mainbranch: { name: "draft" } } },
];

const target = { hash: "2f7e1d0c9b8a7f6e5d4c3b2a19080f0e0d0c0b0a" };
/** `main` is the main branch, `staging` the project's working branch, and an open task goes into `release/2`. */
const PROTECTED: Write[] = [
  ...["main", "staging", "release/2"].flatMap((name): Write[] => [
    { method: "DELETE", rest: `/refs/branches/${name}` },
    { method: "POST", rest: "/refs/branches", body: { name, target } },
    { method: "POST", rest: "/src", body: { branch: name, message: "docs: update" } },
    { method: "POST", rest: `/src?branch=${coded(name)}` },
  ]),
  // With no branch, Bitbucket commits to the main one.
  { method: "POST", rest: "/src", body: { message: "docs: update" } },
];
const OTHER_BRANCHES: Write[] = [
  { method: "DELETE", rest: "/refs/branches/docs/draft" },
  { method: "POST", rest: "/refs/branches", body: { name: "next", target } },
  { method: "POST", rest: "/src", body: { branch: "draft", message: "docs: update" } },
];
const NO_BRANCH: Write[] = [
  { method: "POST", rest: "/pullrequests/3/comments", body: { content: { raw: "Thanks" } } },
  { method: "PUT", rest: "", body: { description: "Notes from the field" } },
];

/** Whether Bitbucket reads this path's first three parts as the fixture's repository. */
function namesRepository(pathname: string) {
  const [, , lead, workspace = "", name = ""] = pathname.split("/").map(decodeURIComponent);
  const slug = name.toLowerCase().replace(/\.git$/, "");
  return (
    lead === "repositories" &&
    (slug === REPOSITORY || (slug === "field-notes" && workspace !== "{}")) &&
    ["field-team", WORKSPACE, "{}"].includes(workspace.toLowerCase())
  );
}

async function fixture({ readable = true } = {}) {
  const sent: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== "GET") sent.push(`${req.method} ${req.url}`);
    const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
    const known = namesRepository(pathname) && (readable || req.method !== "GET");
    res.writeHead(known ? 200 : 404, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        known
          ? { full_name: "field-team/field-notes", mainbranch: { name: "main" } }
          : { type: "error", error: { message: "Resource not found" } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/2.0`;
  const dir = scratchDir("fm-bitbucket-repository-id-");
  const db = freshDatabase();
  cleanup.push(
    () => {
      db.close();
    },
    () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  );
  seedProject(db, {
    id: "repo-1",
    name: "field-notes",
    path: dir,
    setupKind: "adopt",
    origin: "https://bitbucket.org/field-team/field-notes.git",
    addedAt: 1,
  });
  const repos = new RepoRegistry(db, join(dir, "fleet"));
  repos.configure("repo-1", { workingBranch: "staging" });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "task-1",
    title: "Fix",
    status: "idle",
    repoId: "repo-1",
    worktreeDir: dir,
    branch: "inf/task-1",
  });
  seedTask(tasks, {
    id: "task-2",
    title: "Patch the release",
    status: "idle",
    repoId: "repo-1",
    worktreeDir: dir,
    branch: "inf/task-2",
    shape: { kind: "fix", into: "release/2" },
  });
  const options = { apiBaseUrl, token: async () => "bitbucket-api-token-fixture" };
  const at = { kind: "bitbucket", host: "bitbucket.org", dir } as const;
  const service = new GithubGatewayService({
    tasks,
    repos,
    forgeFor: () =>
      new BitbucketForge({ ...at, owner: "field-team", name: "field-notes" }, options),
    accountForge: () => new BitbucketForge(at, options),
    readChecks: async () => "checks pending",
    now: () => 1234,
    sleep: async () => {},
  });
  return { service, tasks, sent };
}

type Path = (f: Awaited<ReturnType<typeof fixture>>, input: GithubWriteInput) => Promise<unknown>;

let kept = 0;
const OWN_PATHS: Record<string, Path> = {
  // The task's own write, and the captain's click on whatever it kept.
  "github_write from the project's task": async (f, input) => {
    const answer = await f.service.write("task-1", input);
    const asks = f.tasks.get("task-1")?.delivery?.writeAsks ?? [];
    for (const ask of asks)
      if (!ask.outcome) await clickKeptWrite(f.service, f.tasks, "task-1", ask.id);
    return answer;
  },
  "the click on a write kept earlier": (f, input) => {
    const ask: ForgeWriteAsk = {
      id: `wakept${kept++}`,
      kind: "bitbucket",
      host: "bitbucket.org",
      place: "Bitbucket",
      via: "project",
      method: input.method,
      path: input.path,
      ...(input.body !== undefined ? { body: input.body } : {}),
      at: 1,
    };
    f.tasks.delivery.keepWriteAsk("task-1", ask);
    return clickKeptWrite(f.service, f.tasks, "task-1", ask.id);
  },
};
const ACCOUNT_PATHS: Record<string, Path> = {
  "the integration, allowed": (f, input) =>
    f.service.write("task-1", input, { host: "bitbucket.org" }, true),
  "the first mate": (f, input) => f.service.writeAsSeat(input, "bitbucket.org"),
  "a panel": (f, input) => f.service.writeAsPanel("board", input, "bitbucket.org"),
};
const PATHS = { ...OWN_PATHS, ...ACCOUNT_PATHS };

/**
 * Sends each write by each name and path, and expects each to reach Bitbucket
 * `sent` times; one that never does is answered with the merge card's pointer.
 */
async function check(
  f: Awaited<ReturnType<typeof fixture>>,
  {
    names,
    paths,
    writes,
    sent,
  }: Record<"names", string[]> &
    Record<"paths", Record<string, Path>> & { writes: Write[]; sent: number },
) {
  let cases = 0;
  for (const name of names)
    for (const [through, path] of Object.entries(paths))
      for (const { method, rest, body } of writes) {
        f.sent.length = 0;
        const input = {
          method,
          path: `${name}${rest}`,
          reason: "The captain asked for it.",
          ...(body ? { body: JSON.stringify(body) } : {}),
        };
        const answer = await path(f, input).then(JSON.stringify, String);
        cases++;
        const called = `${through}: ${method} ${name}${rest} ${JSON.stringify(body)}`;
        expect.soft(f.sent, called).toHaveLength(sent);
        if (sent === 0) expect.soft(answer, called).toContain(MERGE_WRITE_REFUSAL);
      }
  return cases;
}

it("holds every Bitbucket write to the merge card's limits, and sends the rest", async () => {
  const f = await fixture();
  const held = [...MERGES, ...PROTECTED];
  const free = [...OTHER_BRANCHES, ...NO_BRANCH];
  expect(await check(f, { names: OTHER_NAMES, paths: PATHS, writes: held, sent: 0 })).toBe(640);
  expect(await check(f, { names: OTHER_NAMES, paths: PATHS, writes: free, sent: 1 })).toBe(200);
  expect(await check(f, { names: SLUGS, paths: OWN_PATHS, writes: held, sent: 0 })).toBe(64);
  expect(await check(f, { names: SLUGS, paths: OWN_PATHS, writes: free, sent: 1 })).toBe(20);
  expect(await check(f, { names: SLUGS, paths: ACCOUNT_PATHS, writes: MERGES, sent: 0 })).toBe(18);
});

it("holds every Bitbucket write that names a branch while its repository cannot be read", async () => {
  const f = await fixture({ readable: false });
  const held = [...MERGES, ...PROTECTED, ...OTHER_BRANCHES];
  expect(await check(f, { names: OTHER_NAMES, paths: PATHS, writes: held, sent: 0 })).toBe(760);
  expect(await check(f, { names: OTHER_NAMES, paths: PATHS, writes: NO_BRANCH, sent: 1 })).toBe(80);
});
