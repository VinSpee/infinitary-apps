import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { describe, expect, it, onTestFinished } from "vitest";
import { batchBase, recordedBatchVersions } from "../scripts/affected-phone";

// INF-7643: phone request 46328437383 named the last pass 04fee47, built on batch version 09a805e, after the branch
// was rebuilt with identical commits on batch version 1a23fe0. No batch branch pointed at 09a805e any more, so the
// chooser read the last pass's edit from main, counted 823 of the old batch's files as the change's own edits and dealt
// 16 phone jobs, where docs/testing.md promises none after only bringing the branch up to date. GitHub's record of the
// batch workflow's runs, which the branch check reads, names both versions.
describe("a last pass built on an earlier batch version", () => {
  type Recorded = { run: { id: number; head_sha: string }; jobs: { name: string }[] };
  const fixture = JSON.parse(
    readFileSync("tests/fixtures/phone-changes/inf-7643-earlier-batch.json", "utf8"),
  ) as {
    lastPass: string;
    lastPassBatch: string;
    head: string;
    headBatch: string;
    git: Record<"atRequest" | "now", Record<string, string>>;
    runs: Recorded[];
  };
  const root = fileURLToPath(new URL("..", import.meta.url));
  // git's own answers for these commits; an --is-ancestor git answered no with is absent, and fails.
  const git = (answers: Record<string, string>) => (args: string[]) => {
    const answer = answers[args.join(" ")];
    if (answer === undefined) throw new Error(`git ${args.join(" ")} failed`);
    return `${answer}\n`;
  };

  /**
   * GitHub's list of the batch workflow's runs and each run's jobs, answered from the record. It answers from a worker
   * thread, since the chooser's reader holds this thread until it ends.
   */
  async function record(runs: Recorded[]) {
    const worker = new Worker(
      String.raw`
        const { createServer } = require("node:http");
        const { parentPort, workerData } = require("node:worker_threads");
        const server = createServer((request, response) => {
          const jobsOf = /\/actions\/runs\/(\d+)\/jobs\?/.exec(request.url ?? "");
          const body = jobsOf
            ? { jobs: workerData.find(({ run }) => String(run.id) === jobsOf[1])?.jobs ?? [] }
            : { total_count: workerData.length, workflow_runs: workerData.map(({ run }) => run) };
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(body));
        });
        server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
      `,
      { eval: true, workerData: runs },
    );
    onTestFinished(async () => {
      await worker.terminate();
    });
    const port = await new Promise<number>((done) => worker.once("message", done));
    return `http://127.0.0.1:${port}`;
  }
  const reader = (api: string) =>
    recordedBatchVersions(root, {
      PATH: process.env.PATH,
      GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
      GITHUB_API_URL: api,
      BATCH_RUNS_TOKEN: "token-of-this-run",
    });

  it("reads the last pass's edit from the batch version GitHub's record names", async () => {
    const earlier = reader(await record(fixture.runs));
    // As the request read it: the batch branch pointed at the head's version, which the last pass does not hold.
    const atRequest = git(fixture.git.atRequest);
    expect(batchBase("origin/main", fixture.lastPass, atRequest, earlier)).toEqual({
      base: fixture.lastPassBatch,
      batch: fixture.lastPassBatch,
    });
  });

  // The captain's fix 3 from a daily velocity review: "When a crewmate rebuilds a branch on top of an open batch, its
  // phone check compares with the batch's version, as its branch check already does." The branch check also finds an
  // earlier version, so a head whose batch was combined again before the request reads from it too.
  it("reads the head from its earlier batch version once its batch branch moved on", async () => {
    const earlier = reader(await record(fixture.runs));
    // Today's batch branches, none of which holds either version.
    const now = git(fixture.git.now);
    expect(batchBase("origin/main", fixture.head, now, earlier)).toEqual({
      base: fixture.headBatch,
      batch: fixture.headBatch,
    });
  });
});
