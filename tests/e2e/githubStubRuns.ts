import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  GitHubStub,
  StubCheckRun,
  StubDispatch,
  StubProjectCall,
  StubPull,
  StubSend,
} from "./githubStubTypes";

/** The line of the failed job's log that says why it failed. */
export const STUB_JOB_FAILURE_LINE = "Missing measurement input";

/**
 * The stand-in's running measurement runs (`GitHubStub.serveWorkflowEvidence` with
 * `running`): run 10 on the default branch and run 11 on the branch `ownBranch` names when
 * asked, neither with a job yet.
 */
function runningRuns() {
  let running: Parameters<GitHubStub["serveWorkflowEvidence"]>[1];
  return {
    set: (next: typeof running) => {
      running = next;
    },
    /** Answers a read of a running run through `send`, and says whether it did. */
    answer(rest: string, run: { html_url: string }, send: (status: number, json: unknown) => void) {
      if (!running) return false;
      if (rest === "/actions/runs/10/jobs" || rest === "/actions/runs/11/jobs")
        send(200, { jobs: [], total_count: 0 });
      else if (rest === "/actions/runs/10")
        send(200, { ...run, status: "in_progress", conclusion: null });
      else if (rest === "/actions/runs/11")
        send(200, {
          ...run,
          id: 11,
          status: "in_progress",
          conclusion: null,
          head_branch: running.ownBranch(),
          html_url: run.html_url.replace(/10$/, "11"),
        });
      else return false;
      return true;
    },
  };
}

/**
 * A workflow run's status from its check runs, as GitHub reads one: finished
 * once every check run is, in progress once a machine runs one, and otherwise
 * what its check runs say - `pending` for a run a concurrency group holds,
 * `queued` for one waiting for a machine.
 */
function runStatus(checks: readonly StubCheckRun[]): string {
  if (checks.every((check) => check.status === "completed")) return "completed";
  if (checks.some((check) => check.status === "in_progress")) return "in_progress";
  return checks.find((check) => check.status !== "completed")?.status ?? "in_progress";
}

/** The stand-in's workflow runs, check runs and commit statuses, and what a test sets of them. */
export function stubRuns({
  webHost,
  base,
  branchHead,
  opened,
  allPulls,
  headOfPull,
  openedChecks,
}: {
  webHost: string;
  /** The stand-in's own address, known once it listens. */
  base: () => string;
  /** A branch's commit where the test reads one; it throws for a branch nobody pushed. */
  branchHead: (branch: string) => string | undefined;
  /** The pull requests the app opened or a test serves by number, by branch. */
  opened: ReadonlyMap<string, StubPull>;
  /** Those of `opened`, and the one a test serves for the first branch asked about. */
  allPulls: () => StubPull[];
  headOfPull: (pull: StubPull) => string | undefined;
  openedChecks: () => StubCheckRun[] | undefined;
}) {
  const commitStatuses = new Map<
    string,
    { id: number; context: string; state: string; description?: string }[]
  >();
  // GitHub gives every status it is sent an id of its own, newest highest.
  let statusIds = 0;
  const putStatus = (
    sha: string,
    status: { context: string; state: string; description?: string },
  ): number => {
    statusIds += 1;
    commitStatuses.set(sha, [
      ...(commitStatuses.get(sha) ?? []).filter((item) => item.context !== status.context),
      { id: statusIds, ...status },
    ]);
    return statusIds;
  };
  const dispatches: StubDispatch[] = [];
  const cancelledRuns = new Set<number>();
  const reruns: string[] = [];
  const cancelledCheckRuns: number[] = [];
  let checkRuns: StubCheckRun[] = [
    { name: "linux-checks", status: "completed", conclusion: "success" },
  ];
  let evidenceHead: string | undefined;
  const evidenceRuns = runningRuns();
  let workflowReadFailure: { status: number; message: string } | undefined;
  const measurementZip = readFileSync("tests/fixtures/forge/measurement.zip");
  /** A pushed branch's own checks, by the commit they run at. */
  const commitChecks = new Map<string, StubCheckRun[]>();
  let priorPullRequestWorkflows = false;
  const controls = {
    dispatches: () => [...dispatches],
    priorPullRequestWorkflows(on: boolean) {
      priorPullRequestWorkflows = on;
    },
    setChecks: (runs) => {
      checkRuns = runs;
    },
    statuses: (sha) => [...(commitStatuses.get(sha) ?? [])],
    setWorkflowReadFailure: (failure) => {
      workflowReadFailure = failure;
    },
    reruns: () => [...reruns],
    cancelledCheckRuns: () => [...cancelledCheckRuns],
    serveWorkflowEvidence: (headSha, running) => {
      evidenceHead = headSha;
      evidenceRuns.set(running);
    },
    setCommitChecks: (sha, runs) => {
      commitChecks.set(sha, runs);
    },
  } satisfies Partial<GitHubStub>;
  return {
    controls,
    /** Answers a read of the signed storage an artifact or a log is kept in, and says whether it did. */
    stored(
      { method, path }: { method: string; path: string },
      req: IncomingMessage,
      res: ServerResponse,
      send: StubSend,
    ): boolean {
      // Signed storage reads deliberately need no sign-in; the forge must drop it.
      if (method === "GET" && path === "/workflow-storage/measurement.zip") {
        if (req.headers.authorization) {
          send(400, { message: "Sign-in leaked to storage" });
          return true;
        }
        res.writeHead(200, { "content-type": "application/zip" });
        res.end(measurementZip);
        return true;
      }
      if (method === "GET" && path === "/workflow-storage/job.log") {
        if (req.headers.authorization) {
          send(400, { message: "Sign-in leaked to storage" });
          return true;
        }
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`Prepare data\nMeasure pairs: exit 1\n${STUB_JOB_FAILURE_LINE}\n`);
        return true;
      }
      return false;
    },
    /** Answers a request for a run, a check or a commit status, and says whether it did. */
    answer({ method, path, rest, url, raw, owner, name, res, send }: StubProjectCall): boolean {
      if (
        method === "GET" &&
        rest === "/actions/runs" &&
        url.searchParams.has("head_sha") &&
        workflowReadFailure
      ) {
        send(workflowReadFailure.status, { message: workflowReadFailure.message });
        return true;
      }
      if (method === "POST" && rest === "/actions/workflows/verify.yml/dispatches") {
        const body = JSON.parse(raw || "{}") as { ref?: string; inputs?: StubDispatch["inputs"] };
        let headSha: string | undefined;
        try {
          headSha = body.ref ? branchHead(body.ref) : undefined;
        } catch {
          /* unknown ref */
        }
        if (!body.ref || !headSha) {
          send(422, { message: "The requested branch has not been pushed." });
          return true;
        }
        dispatches.push({
          workflow: "verify.yml",
          ref: body.ref,
          headSha,
          ...(body.inputs ? { inputs: body.inputs } : {}),
        });
        res.writeHead(204);
        res.end();
        return true;
      }
      const cancel = /^\/actions\/runs\/(\d+)\/cancel$/.exec(rest);
      if (method === "POST" && cancel) {
        const runId = Number(cancel[1]);
        // A check run's workflow run, as GitHub answers its cancel: 202 while it runs, 409 once it finished.
        const checks = checkRuns.filter((check) => check.run === runId);
        if (dispatches[runId - 1000]) {
          cancelledRuns.add(runId);
          send(202, {});
        } else if (checks.length === 0) {
          send(404, { message: "Run not found" });
        } else if (checks.every((check) => check.status === "completed")) {
          send(409, { message: "Cannot cancel a workflow run that is completed." });
        } else {
          for (const check of checks)
            if (check.status !== "completed")
              Object.assign(check, { status: "completed", conclusion: "cancelled" });
          cancelledCheckRuns.push(runId);
          send(202, {});
        }
        return true;
      }
      // GitHub's failed-job reruns answer 201 with an empty body.
      if (
        method === "POST" &&
        /^\/actions\/(?:jobs\/\d+\/rerun|runs\/\d+\/rerun(?:-failed-jobs)?)$/.test(rest)
      ) {
        reruns.push(`${method} ${path}`);
        send(201, {});
        return true;
      }
      if (
        method === "GET" &&
        rest === "/actions/runs" &&
        url.searchParams.get("event") === "workflow_dispatch"
      ) {
        const runs = dispatches
          .map((run, index) => ({
            id: 1000 + index,
            path: `.github/workflows/${run.workflow}`,
            event: "workflow_dispatch",
            head_branch: run.ref,
            head_sha: run.headSha,
            status: cancelledRuns.has(1000 + index) ? "completed" : "queued",
            conclusion: cancelledRuns.has(1000 + index) ? "cancelled" : null,
          }))
          .filter((run) => run.head_branch === url.searchParams.get("branch"));
        send(200, { total_count: runs.length, workflow_runs: runs });
        return true;
      }
      if (
        method === "GET" &&
        evidenceHead &&
        owner === "octo" &&
        name === "meterlab" &&
        rest.startsWith("/actions/")
      ) {
        const run = {
          id: 10,
          name: "Test-speed experiment",
          head_sha: evidenceHead,
          head_branch: "main",
          run_attempt: 1,
          status: "completed",
          conclusion: "failure",
          html_url: `https://${webHost}/${owner}/${name}/actions/runs/10`,
        };
        if (evidenceRuns.answer(rest, run, send)) return true;
        const job = {
          id: 20,
          run_id: 10,
          head_sha: evidenceHead,
          run_attempt: 1,
          name: "test-speed-experiment",
          status: "completed",
          conclusion: "failure",
          steps: [{ name: "Measure pairs", number: 3, status: "completed", conclusion: "failure" }],
        };
        const artifact = {
          id: 30,
          name: "test-speed-measurements",
          size_in_bytes: measurementZip.length,
          expired: false,
          expires_at: "2026-10-14T00:00:00Z",
          workflow_run: { id: 10 },
        };
        if (rest === "/actions/runs") {
          const runs = url.searchParams.get("head_sha") === evidenceHead ? [run] : [];
          send(200, { workflow_runs: runs, total_count: runs.length });
          return true;
        }
        if (rest === "/actions/runs/10") {
          send(200, run);
          return true;
        }
        if (rest === "/actions/runs/10/attempts/1/jobs") {
          send(200, { jobs: [job], total_count: 1 });
          return true;
        }
        if (rest === "/actions/runs/10/artifacts") {
          send(200, { artifacts: [artifact], total_count: 1 });
          return true;
        }
        if (rest === "/actions/jobs/20") {
          send(200, job);
          return true;
        }
        if (rest === "/actions/artifacts/30") {
          send(200, artifact);
          return true;
        }
        if (rest === "/actions/jobs/20/logs" || rest === "/actions/artifacts/30/zip") {
          const file = rest.endsWith("/logs") ? "job.log" : "measurement.zip";
          res.writeHead(302, { location: `${base()}/workflow-storage/${file}?signed=disposable` });
          res.end();
          return true;
        }
      }
      if (method === "GET" && /^\/commits\/[^/]+\/check-runs$/.test(rest)) {
        const sha = decodeURIComponent(rest.split("/")[2] ?? "");
        // A change that carries its own checks answers them at its own head.
        const own = [...opened.values()].find((pull) => {
          if (!pull.checks || pull.merged || pull.closed) return false;
          try {
            return headOfPull(pull) === sha;
          } catch {
            return false;
          }
        });
        // Checks that finished on an earlier head say nothing of this one: its own start again.
        const moved = own?.checksHead !== undefined && own.checksHead !== sha;
        const pushed = own ? openedChecks() : commitChecks.get(sha);
        const runs = own && !moved ? own.checks : pushed;
        const listed = (runs ?? checkRuns).map(({ run, ...check }) =>
          run === undefined ? check : { ...check, check_suite: { id: run } },
        );
        send(200, { total_count: listed.length, check_runs: listed });
        return true;
      }
      if (method === "GET" && rest === "/actions/runs") {
        if (
          priorPullRequestWorkflows &&
          url.searchParams.get("event") === "pull_request" &&
          checkRuns.length === 0
        ) {
          send(200, { total_count: 1, workflow_runs: [] });
          return true;
        }
        if (url.searchParams.get("head_sha") && checkRuns.length === 0) {
          send(200, { total_count: 0, workflow_runs: [] });
          return true;
        }
        // One pull request workflow's runs, each a check suite, finished
        // once every check run in it has.
        const numbers = [...new Set(checkRuns.flatMap((check) => check.run ?? []))];
        const target = allPulls().find((pull) => {
          if (pull.closed || pull.merged) return false;
          try {
            return headOfPull(pull) === url.searchParams.get("head_sha");
          } catch {
            return false;
          }
        });
        const branchOf = (number: number) => {
          const branch = checkRuns.find((check) => check.run === number)?.branch;
          return branch
            ? { head_branch: branch, head_repository: { full_name: `${owner}/${name}` } }
            : {};
        };
        const runs = numbers.map((number) => ({
          id: number,
          run_number: number,
          check_suite_id: number,
          workflow_id: 1,
          name: "ci",
          event: "pull_request",
          ...branchOf(number),
          pull_requests: target ? [{ number: target.number }] : [],
          head_sha: url.searchParams.get("head_sha"),
          status: runStatus(checkRuns.filter((check) => check.run === number)),
        }));
        send(200, { total_count: runs.length, workflow_runs: runs });
        return true;
      }
      const statusPost = method === "POST" ? /^\/statuses\/([^/]+)$/.exec(rest) : null;
      if (statusPost?.[1]) {
        const body = JSON.parse(raw) as { context: string; state: string; description?: string };
        const id = putStatus(decodeURIComponent(statusPost[1]), body);
        send(201, { id, ...body });
        return true;
      }
      const statusList = method === "GET" ? /^\/commits\/([^/]+)\/statuses$/.exec(rest) : null;
      if (statusList?.[1]) {
        send(200, commitStatuses.get(decodeURIComponent(statusList[1])) ?? []);
        return true;
      }
      const statusRead = method === "GET" ? /^\/commits\/([^/]+)\/status$/.exec(rest) : null;
      if (statusRead?.[1]) {
        const statuses = commitStatuses.get(decodeURIComponent(statusRead[1])) ?? [];
        const state = statuses.some(
          (status) => status.state === "failure" || status.state === "error",
        )
          ? "failure"
          : statuses.some((status) => status.state === "pending")
            ? "pending"
            : "success";
        send(200, { state, statuses, total_count: statuses.length });
        return true;
      }
      return false;
    },
  };
}
