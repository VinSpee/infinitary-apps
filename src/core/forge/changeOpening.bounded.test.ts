/**
 * The maintainer's words on outside issue #3705: "we should simply not stop
 * users from asking their crew to do what they want to do". The rule, from
 * docs/forge.md, "The task's own change and its story":
 *
 * A raw opening is refused with nothing sent exactly when it comes from the
 * task's own branch, a former one, a saved story's or one of a pull request it
 * counts among its changes, in any spelling its host reads, or names no source
 * branch. Every other opening is sent once.
 *
 * A bounded check of the real gateway and the four real forges over a local
 * host: every branch, spelling and place a source can be named.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { cleanup, fixture } from "../../../tests/helpers/githubGatewayHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { GithubGatewayService } from "../orchestrator/githubGateway";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { BitbucketForge } from "./providers/bitbucket/bitbucketForge";
import { DataCenterForge } from "./providers/bitbucket/dataCenterForge";
import { GitHubForge } from "./providers/github/githubForge";
import { GitLabForge } from "./providers/gitlab/gitlabForge";

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const OWN = {
  "the task's own": "inf/fix-notes",
  "a former one": "inf/fix-notes-before",
  "a saved story's": "inf/fix-notes-second",
  "a pull request it counts": "release-notes-0.2",
};
const OTHER = {
  "another branch": "tmp/ci-proof",
  "a longer name": "inf/fix-notes-proof",
  "a name inside its own": "fix-notes",
};
const plain = (branch: string) => branch;
const ref = (branch: string) => `refs/heads/${branch}`;
const shortRef = (branch: string) => `heads/${branch}`;

const token = async () => "stand-in";
const place = { dir: "/unused" };
const HOSTS = [
  {
    name: "GitHub",
    origin: "https://github.com/octo/meter.git",
    forge: (base: string) =>
      new GitHubForge(
        { kind: "github", host: "github.com", owner: "octo", name: "meter", ...place },
        { apiBaseUrl: base, token },
      ),
    path: "/repos/octo/meter/pulls",
    body: (head: unknown) => ({ head, base: "main" }),
    spellings: [plain, ref, shortRef, (b: string) => `octo:${b}`, (b: string) => `octo:${ref(b)}`],
  },
  {
    name: "GitLab",
    origin: "https://gitlab.com/group/meter.git",
    forge: (base: string) =>
      new GitLabForge(
        { kind: "gitlab", host: "gitlab.com", owner: "group", name: "meter", ...place },
        { apiBaseUrl: base, token },
      ),
    path: "/projects/group%2Fmeter/merge_requests",
    body: (source_branch: unknown) => ({ source_branch, target_branch: "main" }),
    query: "source_branch",
    spellings: [plain, ref, shortRef],
  },
  {
    name: "Bitbucket Cloud",
    origin: "https://bitbucket.org/team/meter.git",
    forge: (base: string) =>
      new BitbucketForge(
        { kind: "bitbucket", host: "bitbucket.org", owner: "team", name: "meter", ...place },
        { apiBaseUrl: base, token },
      ),
    path: "/repositories/team/meter/pullrequests",
    body: (name: unknown) => ({ source: { branch: { name } } }),
    spellings: [plain, ref, shortRef],
  },
  {
    name: "Bitbucket Data Center",
    origin: "https://bitbucket.example.com/scm/prj/meter.git",
    forge: (base: string) =>
      new DataCenterForge(
        {
          kind: "bitbucket",
          host: "bitbucket.example.com",
          owner: "scm/prj",
          name: "meter",
          ...place,
        },
        { serverUrl: base, token },
      ),
    path: "/rest/api/latest/projects/PRJ/repos/meter/pull-requests",
    body: (id: unknown) => ({ fromRef: { id }, toRef: { id: "refs/heads/main" } }),
    spellings: [plain, ref, shortRef],
  },
];

async function at(host: (typeof HOSTS)[number]) {
  const sent: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== "GET") sent.push(`${req.method} ${req.url}`);
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end('{"number":41}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const forge = host.forge(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.spyOn(forge, "defaultBranch").mockResolvedValue("main");
  const dir = scratchDir("infinitary-change-opening-");
  const db = freshDatabase();
  cleanup.push(() => {
    db.close();
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  seedProject(db, { id: "meter", name: "meter", path: dir, origin: host.origin });
  const repos = new RepoRegistry(db, join(dir, "fleet"));
  const tasks = new TaskService({ db, strict: true, repos });
  seedTask(tasks, {
    id: "task-1",
    title: "Fix the notes",
    status: "idle",
    repoId: "meter",
    worktreeDir: dir,
    branch: OWN["the task's own"],
  });
  seedDelivery(tasks, "task-1", {
    formerBranches: [{ branch: OWN["a former one"], at: 1 }],
    presentations: [{ branch: OWN["a saved story's"], revisions: [], receipts: [] }],
  });
  vi.spyOn(tasks, "changesFor").mockReturnValue([
    { head: { branch: OWN["a pull request it counts"] } },
  ] as ReturnType<TaskService["changesFor"]>);
  const gateway = new GithubGatewayService({
    tasks,
    repos,
    forgeFor: () => forge,
    accountForge: () => forge,
    readChecks: async () => "",
    now: () => 1234,
    sleep: async () => {},
  });
  return async (body: unknown, query = "") => {
    sent.length = 0;
    const answer = await gateway.write("task-1", {
      method: "POST",
      path: `${host.path}${query}`,
      body: JSON.stringify(body),
    });
    return { answer, sent: sent.length };
  };
}

it.each(HOSTS)("sends an opening on $name unless it is the task's own change", async (host) => {
  const open = await at(host);
  const expectOpening = async (own: boolean, name: string, body: unknown, query?: string) => {
    const { answer, sent } = await open(body, query);
    expect(sent, `${name}: ${answer}`).toBe(own ? 0 : 1);
    expect(answer.includes("infinitary-change-axi prepare"), name).toBe(own);
    return answer;
  };
  for (const [branches, own] of [
    [OWN, true],
    [OTHER, false],
  ] as const)
    for (const [name, branch] of Object.entries(branches))
      for (const spell of host.spellings) {
        const spelled = spell(branch);
        await expectOpening(own, `${name}, ${spelled}`, host.body(spelled));
        if (!host.query) continue;
        const query = `?${host.query}=${encodeURIComponent(spelled)}`;
        await expectOpening(own, `${name}, in the query`, {}, query);
        await expectOpening(own, `${name}, in both`, host.body(OTHER["another branch"]), query);
      }
  for (const unread of [undefined, null, "", "  ", 7, ["tmp/ci-proof"], { name: "tmp/ci-proof" }]) {
    const answer = await expectOpening(true, `source ${unread}`, host.body(unread));
    expect(answer).toContain("names no source branch");
  }
});

it("reads a kept opening again as it is sent, when its branch became the task's own", async () => {
  const body = JSON.stringify({ head: "tmp/ci-proof", base: "main", draft: true });
  for (const becameOwn of [false, true]) {
    const f = await fixture();
    const id = "task-side-effect";
    await f.service.write(id, { method: "POST", path: "/repos/octo/meter/pulls", body });
    expect(f.seen).toEqual([]);
    const ask = f.tasks.get(id)?.delivery?.writeAsks?.at(-1);
    if (!ask) throw new Error("the opening was not kept");
    if (becameOwn)
      seedDelivery(f.tasks, id, { formerBranches: [{ branch: "tmp/ci-proof", at: 1 }] });
    await f.service.sendAsk(id, ask.id);
    expect(f.seen.filter((row) => row.method === "POST")).toHaveLength(becameOwn ? 0 : 1);
  }
});

it("puts an opening that names an approved check through that check, sending nothing once it refuses", async () => {
  const f = await fixture({
    beforeValidationWrite: async () => {
      throw new Error("The call differs from the one the person approved.");
    },
  });
  const answer = await f.service.write("task-1", {
    method: "POST",
    path: "/repos/octo/meter/pulls",
    body: JSON.stringify({ head: "tmp/ci-proof", base: "main" }),
    validationEffect: "open-proof-draft",
  });
  expect(answer).toContain("differs from the one the person approved");
  expect(f.seen).toEqual([]);
});
