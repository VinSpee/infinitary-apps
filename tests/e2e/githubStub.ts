/**
 * INF-2394: fixture ownership follows the product reader.
 * @journey-area src/core/forge/providers/github/
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { presentationBodyLimit } from "../../src/core/forge/presentation";
import { fileAnswer } from "./githubStubFiles";
import { stubIssues, tooLong } from "./githubStubIssues";
import { appLimits } from "./githubStubLimits";
import { stubRuns } from "./githubStubRuns";
import { STUB_LOGIN, STUB_NAME, STUB_USER_ID, stubSignIns } from "./githubStubSignIn";
import {
  type GitHubStub,
  newestReviewsOf,
  STUB_REVIEW_REFUSAL,
  type StubAccount,
  type StubAsyncMerge,
  type StubCheckRun,
  type StubDispatch,
  type StubMerge,
  type StubOpenedPull,
  type StubPull,
  type StubReview,
  type StubRuleset,
} from "./githubStubTypes";

/**
 * A local stand-in for GitHub (git integration PR 1.2), in the shape of the
 * quota sensor's vendor stubs: the REST calls the forge makes and GitHub's
 * device flow, served over real HTTP so the app runs its real forge, its
 * real sign-in service and its real health read against it. The app finds
 * it through `INFINITARY_GITHUB_API_URL` and `INFINITARY_GITHUB_OAUTH_URL`, which
 * only an unpackaged app reads (`stubEnv`). It stands in for a GitHub
 * Enterprise host too (`host`): the same API under the server's own
 * `/api/v3` and `/api/graphql`, through `INFINITARY_GITHUB_ENTERPRISE_API_URL`,
 * with that host in every address it hands out. Nothing here ever reaches
 * github.com, and no test raises a keychain or password prompt.
 *
 * The test drives it: approve, deny or expire the code; refuse the
 * sign-in the way GitHub does when it no longer accepts one; or hand over
 * short-lived sign-ins, as GitHub does by default for an OAuth App
 * registered since 2026-08-14, and end one. As on GitHub, a code's sign-in
 * is handed over once and a refresh token works once. Every request is
 * logged for the test to read.
 *
 * A change is coherent the way GitHub's is (docs/e2e-contracts.md): it
 * carries the title and body it was opened or served with, never one the
 * stand-in makes up; its head is the branch's own commit in the disposable
 * repository (`headOf`) wherever the app puts it in; and a merge is
 * GitHub's squash at the head the app asks for, refused (409) when the head
 * has moved on since. A change with a wrong title, an unknown head or
 * failing checks is a refusal case its spec names, never a happy path.
 */

// Specs import these from here, never from their owners: a changed product file selects a
// journey only through a stand-in the spec imports directly (`@journey-area`, above).
export { STUB_OPEN_ISSUE } from "./githubStubIssues";
export { hostRepo, seedRepo } from "./githubStubRepo";
export { STUB_JOB_FAILURE_LINE } from "./githubStubRuns";
export {
  GITHUB_STUB_KEY,
  STUB_LOGIN,
  STUB_NAME,
  STUB_USER_CODE,
  STUB_USER_ID,
  seedGitHubSignIn,
  seedShortLivedGitHubSignIn,
  stubRefreshToken,
  stubRenewedToken,
} from "./githubStubSignIn";
export type {
  GitHubStub,
  StubAccount,
  StubAsyncMerge,
  StubDispatch,
  StubMerge,
  StubOpenedPull,
  StubReview,
  StubRuleset,
};
export { STUB_REVIEW_REFUSAL };

/** The notification `/notifications` answers with, and the pull request on a listing's second page. */
export const STUB_NOTIFICATION_TITLE = "Release 0.4.0 is out";
export const STUB_SECOND_PAGE_TITLE = "Second page";
/** What the REST API answers, with its 401, a call whose sign-in it does not take. */
export const STUB_BAD_CREDENTIALS = "Bad credentials";

export async function startGitHubStub(
  options: {
    /** The host the stand-in is: github.com, or a GitHub Enterprise host's name. */
    host?: string;
  } = {},
): Promise<GitHubStub> {
  const webHost = options.host ?? "github.com";
  const log: string[] = [];
  const branchesAsked: string[] = [];
  const writes: string[] = [];
  const evidenceProjects = new Set<number>();
  const evidence = new Map<string, { bytes: Buffer; mediaType: string }>();
  const merges: StubMerge[] = [];
  const asyncMerges: StubAsyncMerge[] = [];
  const asyncResults = new Map<string, { status: string; details: Record<string, unknown> }>();
  let asyncRequests = 0;
  /** The default branch's own merge queue, when a spec gives it one, and what it holds. */
  let mergeQueue = false;
  const hostQueue = new Set<number>();
  const reviewsHeld = new Map<number, StubReview>();
  const reviewHolds = (number: number) => {
    const decision = reviewsHeld.get(number)?.decision;
    return decision === "REVIEW_REQUIRED" || decision === "CHANGES_REQUESTED";
  };
  let rulesets: StubRuleset[] = [];
  let checkFiles: Record<string, string> = {};
  let checkFileReadFailure: number | undefined;
  // The default branch's version follows its check files, as a commit id follows its tree, so
  // two stand-ins with different files never share the app's answer for one version.
  let checkFilesVersion = createHash("sha1").update("{}").digest("hex");
  let anyPull: StubPull | null = null;
  const opened = new Map<string, StubPull>();
  const queued: StubPull[] = [];
  /** The pull requests the app opened, in order; a later one may reuse an earlier one's branch. */
  const appOpened: StubPull[] = [];
  const allPulls = () => [...opened.values(), ...(anyPull ? [anyPull] : [])];
  const pullNumbered = (number: number) => allPulls().find((pull) => pull.number === number);
  let nextNumber = 100;
  const pullReadFailures = new Map<number, { status: number; message: string }>();
  const pullReadHolds = new Map<number, { asked: number; released: Promise<void> }>();
  const signIns = stubSignIns();
  const issues = stubIssues(webHost, (number) => pullNumbered(number) !== undefined);
  /** The projects the person starred on GitHub, `owner/name`. */
  let starred: readonly string[] = [];
  let projects = [{ fullName: "octo/meterlab", private: true, updatedAt: "2026-09-20T10:00:00Z" }];
  /** Further accounts (`addAccount`), by the token each one's sign-in carries. */
  const accounts = new Map<string, StubAccount>();
  const limits = appLimits();
  const signedRequests: { request: string; token: string }[] = [];
  const listed = (list: { fullName: string; private?: boolean; updatedAt?: string }[]) =>
    list.map((project) => ({
      full_name: project.fullName,
      clone_url: `https://${webHost}/${project.fullName}.git`,
      html_url: `https://${webHost}/${project.fullName}`,
      updated_at: project.updatedAt ?? null,
      private: project.private === true,
    }));
  let headOf: ((branch: string) => string) | null = null;
  let onMergeRequest: () => void = () => {};
  let onPutIn: (sha: string) => void = () => {};
  let onBranchDelete: (branch: string) => void = () => {};
  const deletedBranches: string[] = [];
  let openedChecks: StubCheckRun[] | undefined;
  let openedReview: StubReview | undefined;
  let openedFiles: string[] | undefined;
  const readied: number[] = [];
  const reviewRequests: { number: number; reviewers: string[] }[] = [];
  let mergeButtons = { squash: true, merge: true, rebase: true };
  const reviews: Array<{ number: number; body: unknown }> = [];
  let conflicted: (head: string) => boolean = () => false;
  const knownConflicts = new Set<string>();
  let openChanges: { number: number; title: string; draft?: boolean; checks?: string | null }[] =
    [];
  let base = "";

  const read = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
    });

  /**
   * A change's head now: its branch's commit where the test reads one. A
   * merged change whose branch is gone keeps the head it merged at, as
   * GitHub's pull request does.
   */
  const headOfPull = (pull: StubPull): string | undefined => {
    if (!pull.branch || !headOf) return pull.headSha;
    try {
      return headOf(pull.branch) ?? pull.headSha;
    } catch (caught) {
      if (pull.merged && pull.headSha) return pull.headSha;
      throw caught;
    }
  };

  // External merges keep a distinct endpoint so receipt checks cannot pass on the source head.
  const mergedShaOf = (pull: StubPull) => pull.mergedSha ?? `squash-${headOfPull(pull)}`;

  /**
   * Puts a pull request in at this version, or answers why the default branch did not take it.
   * The branch moves first: a pull request already marked merged when git refused the move
   * read merged to the app while main never held its commit.
   */
  const land = (pull: StubPull, sha: string): string | undefined => {
    try {
      onPutIn(sha);
    } catch (caught) {
      const refusal = `The default branch did not move: ${caught instanceof Error ? caught.message : String(caught)}`;
      console.warn(`[github stand-in] #${pull.number} stays open. ${refusal}`);
      return refusal;
    }
    pull.merged = true;
    pull.mergedSha = sha;
    pull.headSha = sha;
    return undefined;
  };

  const pullJson = (pull: StubPull, owner: string, name: string) => ({
    number: pull.number,
    title: pull.title,
    html_url: `https://${webHost}/${owner}/${name}/pull/${pull.number}`,
    base: { ref: "main" },
    head: {
      sha: headOfPull(pull),
      ref: pull.branch ?? "",
      repo: {
        full_name: pull.headRepo ?? `${owner}/${name}`,
        ...(pull.headRepoId !== undefined ? { id: pull.headRepoId } : {}),
      },
    },
    body: pull.body ?? "",
    ...(pull.draft ? { draft: true } : {}),
  });

  const runs = stubRuns({
    webHost,
    base: () => base,
    branchHead: (branch) => headOf?.(branch),
    opened,
    allPulls,
    headOfPull,
    openedChecks: () => openedChecks,
  });

  const server: Server = createServer((req, res) => {
    void read(req)
      .then(async (bytes) => {
        const numbered = /\/pulls\/(\d+)$/.exec(req.url ?? "")?.[1];
        const hold = req.method === "GET" && numbered && pullReadHolds.get(Number(numbered));
        if (hold) {
          hold.asked += 1;
          await hold.released;
        }
        return bytes;
      })
      .then((bytes) => {
        const raw = bytes.toString("utf8");
        const url = new URL(req.url ?? "/", "http://stub");
        // A GitHub Enterprise Server's API lives under its own path.
        const path = url.pathname
          .replace(/^\/api\/v3(?=\/)/, "")
          .replace(/^\/api\/graphql$/, "/graphql");
        const enterprise = /^\/api\/v3(?=\/)/.test(url.pathname);
        const method = req.method ?? "GET";
        log.push(`${method} ${url.pathname}`);
        if (method !== "GET" && !(path === "/graphql" && isGraphqlRead(raw)))
          writes.push(`${method} ${url.pathname}`);
        const send = (status: number, json: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(json));
        };

        if (signIns.answer({ method, path, raw, base }, send)) return;

        if (runs.stored({ method, path }, req, res, send)) return;
        // The REST API: every call carries the app's sign-in as a bearer.
        const auth = req.headers.authorization ?? "";
        if (!auth.startsWith("Bearer ") || signIns.refuses(auth.slice("Bearer ".length))) {
          send(401, { message: STUB_BAD_CREDENTIALS });
          return;
        }
        const token = auth.slice("Bearer ".length);
        signedRequests.push({ request: `${method} ${url.pathname}`, token });
        /** The further account this request's sign-in is, if it is one. */
        const account = accounts.get(token);
        const refused = limits.refusal(path, token);
        if (refused) {
          send(refused.status, { message: refused.message });
          return;
        }
        // INF-285 F4: native evidence uses the same local endpoint override as the API.
        if (webHost === "github.com" && method === "POST" && path === "/user-attachments/assets") {
          const projectId = Number(url.searchParams.get("repository_id"));
          const mediaType = url.searchParams.get("content_type") ?? "";
          if (
            !evidenceProjects.has(projectId) ||
            !bytes.length ||
            !url.searchParams.get("name") ||
            !["image/png", "image/jpeg", "image/webp", "video/mp4"].includes(mediaType)
          ) {
            send(422, {
              message: "An evidence upload needs the confirmed project, name, media type and bytes",
            });
            return;
          }
          const id = randomUUID();
          evidence.set(id, { bytes, mediaType });
          send(201, { url: `https://github.com/user-attachments/assets/${id}` });
          return;
        }
        const evidenceId = /^\/user-attachments\/assets\/([0-9a-f-]{36})$/.exec(path)?.[1];
        if (method === "GET" && evidenceId) {
          const file = evidence.get(evidenceId);
          if (!file) send(404, { message: "Not Found" });
          else {
            res.writeHead(200, { "content-type": file.mediaType });
            res.end(file.bytes);
          }
          return;
        }
        if (method === "GET" && path === "/user") {
          send(
            200,
            account
              ? { login: account.login, id: account.id }
              : { login: STUB_LOGIN, id: STUB_USER_ID, name: STUB_NAME },
          );
          return;
        }
        // GitHub answers a star with 204 and no body, and none with 404.
        if (method === "GET" && path.startsWith("/user/starred/")) {
          if (starred.includes(path.slice("/user/starred/".length))) res.writeHead(204).end();
          else send(404, { message: "Not Found" });
          return;
        }
        if (method === "GET" && path === "/user/repos") {
          send(200, listed(account ? account.projects : projects));
          return;
        }
        if (method === "POST" && path === "/graphql") {
          const asked = JSON.parse(raw || "{}") as {
            query?: string;
            variables?: { number?: number };
          };
          // A draft marked ready for review: GitHub then asks its code owners.
          if (asked.query?.includes("markPullRequestReadyForReview")) {
            const id = (asked.variables as { id?: string } | undefined)?.id;
            const pull = [...opened.values()].find((open) => `PR_${open.number}` === id);
            if (pull) {
              readied.push(pull.number);
              pull.draft = false;
              if (pull.readyReview) reviewsHeld.set(pull.number, pull.readyReview);
            }
            send(200, {
              data: { markPullRequestReadyForReview: { pullRequest: { isDraft: !pull } } },
            });
            return;
          }
          // GitHub's review state of one pull request, which its REST reading does not carry.
          if (asked.query?.includes("reviewDecision")) {
            const review = reviewsHeld.get(asked.variables?.number ?? -1);
            const newestReviews = newestReviewsOf(review);
            send(200, {
              data: {
                repository: {
                  pullRequest: {
                    reviewDecision: review?.decision ?? null,
                    viewerCanMergeAsAdmin: review?.adminMayMerge === true,
                    reviewRequests: {
                      nodes: (review?.requested ?? []).map((who) => ({
                        asCodeOwner: who.codeOwner === true,
                        requestedReviewer: who.team
                          ? { __typename: "Team", slug: who.team, organization: { login: "octo" } }
                          : { __typename: "User", login: who.login },
                      })),
                    },
                    latestOpinionatedReviews: newestReviews,
                    counted: newestReviews,
                  },
                },
              },
            });
            return;
          }
          // GitHub's own reading of its merge queue, which its REST pull request does not carry.
          if (asked.query?.includes("isInMergeQueue")) {
            send(200, {
              data: {
                repository: {
                  pullRequest: { isInMergeQueue: hostQueue.has(asked.variables?.number ?? -1) },
                },
              },
            });
            return;
          }
          const pulls = [
            ...openChanges,
            ...[...opened.values()]
              .filter((pull) => !pull.merged)
              .map((pull) => ({ number: pull.number, title: pull.title })),
          ];
          send(200, {
            data: {
              viewer: {
                pullRequests: {
                  nodes: pulls.map(
                    (pull: {
                      number: number;
                      title: string;
                      draft?: boolean;
                      checks?: string | null;
                    }) => ({
                      number: pull.number,
                      title: pull.title,
                      url: `https://${webHost}/octo/meterlab/pull/${pull.number}`,
                      isDraft: pull.draft === true,
                      updatedAt: "2026-09-24T00:00:00Z",
                      repository: { nameWithOwner: "octo/meterlab" },
                      commits: {
                        nodes: [
                          {
                            commit: {
                              statusCheckRollup:
                                pull.checks === null ? null : { state: pull.checks ?? "SUCCESS" },
                            },
                          },
                        ],
                      },
                    }),
                  ),
                },
              },
            },
          });
          return;
        }
        // The writes a crewmate's ask sends once the captain clicks (FI3-1571 piece 4).
        if (method === "POST" && path === "/user/repos") {
          const body = JSON.parse(raw || "{}") as { name?: string; private?: boolean };
          send(201, {
            full_name: `${STUB_LOGIN}/${body.name ?? ""}`,
            private: body.private === true,
            html_url: `https://${webHost}/${STUB_LOGIN}/${body.name ?? ""}`,
          });
          return;
        }
        if (method === "GET" && path === "/notifications") {
          send(200, [{ id: "1", subject: { title: STUB_NOTIFICATION_TITLE, type: "Release" } }]);
          return;
        }
        // GitHub names a repository listing's next page by the repository's id.
        if (method === "GET" && path === "/repositories/77/pulls") {
          send(200, [{ number: 2, title: STUB_SECOND_PAGE_TITLE }]);
          return;
        }
        const kept = /^\/repositories\/(\d+)\/contents\/(.+)$/.exec(path);
        if (
          method === "GET" &&
          checkFileReadFailure &&
          (kept || /\/contents\/\.github\//.test(path))
        ) {
          send(checkFileReadFailure, { message: "Service Unavailable" });
          return;
        }
        if (method === "GET" && kept) {
          const file = decodeURIComponent(kept[2] ?? "");
          const answer = fileAnswer(checkFiles[`repositories/${kept[1]}/${file}`], file);
          send(answer.status, answer.json);
          return;
        }
        const repo = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
        if (!repo) {
          send(404, { message: "Not Found" });
          return;
        }
        const [, owner, name, rest = ""] = repo as unknown as [string, string, string, string?];
        // A further account's project answers its own token alone, and that
        // token answers nothing else, as GitHub answers a private repository
        // an account cannot see; one it shares with the first account answers
        // the first account's token too.
        const holder = [...accounts.values()].find((each) =>
          each.projects.some((project) => project.fullName === `${owner}/${name}`),
        );
        const held = holder?.projects.find((project) => project.fullName === `${owner}/${name}`);
        const sharedWithFirst = !account && held?.sharedWithFirst !== undefined;
        if (holder !== account && (holder || account) && !sharedWithFirst) {
          send(404, { message: "Not Found" });
          return;
        }
        /** Whether this request's account may push here, as GitHub's `permissions.push` says. */
        const canPush = account
          ? (held?.push ?? true)
          : sharedWithFirst
            ? (held?.sharedWithFirst?.push ?? true)
            : true;
        const call = { method, path, rest, url, raw, owner, name, res, send };
        if (runs.answer(call) || issues.answer(call)) return;
        if (method === "GET" && rest === `/collaborators/${STUB_LOGIN}/permission`) {
          send(200, { permission: "write" });
          return;
        }
        if (method === "PATCH" && rest === "/git/refs/heads/topic") {
          const body = JSON.parse(raw || "{}") as { sha?: string; force?: boolean };
          const head = headOf?.("topic");
          if (!head || body.sha !== head) send(422, { message: "Unknown topic version" });
          else send(200, { ref: "refs/heads/topic", object: { sha: head } });
          return;
        }
        if (method === "GET" && rest === "") {
          const fullName = `${owner}/${name}`;
          const index = projects.findIndex((project) => project.fullName === fullName);
          const project = projects[index];
          evidenceProjects.add(index + 2);
          send(200, {
            id: index + 2,
            full_name: fullName,
            default_branch: "main",
            private: project?.private ?? true,
            visibility: (project?.private ?? true) ? "private" : "public",
            permissions: { push: canPush },
            allow_squash_merge: mergeButtons.squash,
            allow_merge_commit: mergeButtons.merge,
            allow_rebase_merge: mergeButtons.rebase,
          });
          return;
        }
        const deletedRef = method === "DELETE" ? /^\/git\/refs\/heads\/(.+)$/.exec(rest) : null;
        if (deletedRef) {
          const branch = decodeURIComponent(deletedRef[1] ?? "");
          deletedBranches.push(branch);
          onBranchDelete(branch);
          res.writeHead(204);
          res.end();
          return;
        }
        if (method === "GET" && rest.startsWith("/git/ref/heads/")) {
          const branch = decodeURIComponent(rest.slice("/git/ref/heads/".length));
          let sha: string | undefined;
          try {
            sha = headOf?.(branch);
          } catch {
            /* unknown branch */
          }
          send(
            sha ? 200 : 404,
            sha
              ? { ref: `refs/heads/${branch}`, object: { type: "commit", sha } }
              : { message: "Not Found" },
          );
          return;
        }
        if (method === "GET" && rest === "/pulls" && owner === "octo" && name === "website") {
          res.writeHead(200, {
            "content-type": "application/json",
            link: `<${base}/repositories/77/pulls?per_page=1&page=2>; rel="next"`,
          });
          res.end(JSON.stringify([{ number: 1, title: "First page" }]));
          return;
        }
        if (method === "GET" && rest === "/pulls") {
          // A list with no branch filter names every open request, forks included.
          if (!url.searchParams.has("head")) {
            const all = new Map(allPulls().map((pull) => [pull.number, pull]));
            send(
              200,
              [...all.values()]
                .filter((pull) => !pull.merged && !pull.closed)
                .map((pull) => pullJson(pull, owner, name)),
            );
            return;
          }
          const head = url.searchParams.get("head") ?? "";
          const branch = head.slice(head.indexOf(":") + 1);
          branchesAsked.push(branch);
          const found = opened.get(branch);
          if (
            found &&
            !found.merged &&
            !found.closed &&
            (!found.headRepo || found.headRepo === `${owner}/${name}`)
          ) {
            send(200, [pullJson(found, owner, name)]);
          } else if (
            anyPull &&
            !anyPull.merged &&
            !anyPull.closed &&
            (anyPull.branch ?? branch) === branch
          ) {
            anyPull.branch = branch;
            send(200, [pullJson(anyPull, owner, name)]);
          } else if (queued.length > 0 && !found && anyPull?.branch !== branch) {
            const pull = { ...(queued.shift() as StubPull), branch };
            opened.set(branch, pull);
            send(200, [pullJson(pull, owner, name)]);
          } else {
            send(200, []);
          }
          return;
        }
        if (method === "POST" && rest === "/pulls") {
          const body = JSON.parse(raw || "{}") as {
            head?: string;
            title?: string;
            body?: string;
            draft?: boolean;
          };
          if (tooLong(send, body.body, presentationBodyLimit("github.com"))) return;
          const branch = body.head ?? "";
          if (!headOf) {
            // GitHub opens a change only for a branch it has: the spec names it.
            send(422, { message: `No commits between main and ${branch}` });
            return;
          }
          const pull: StubPull = { number: nextNumber++, branch, title: body.title ?? "" };
          if (body.body !== undefined) pull.body = body.body;
          if (openedChecks) pull.checks = openedChecks;
          if (openedFiles) pull.files = [...openedFiles];
          if (body.draft === true) pull.draft = true;
          if (openedReview) {
            if (pull.draft) pull.readyReview = openedReview;
            else reviewsHeld.set(pull.number, openedReview);
          }
          appOpened.push(pull);
          opened.set(branch, pull);
          send(201, pullJson(pull, owner, name));
          return;
        }
        const numbered = /^\/pulls\/(\d+)$/.exec(rest);
        if (method === "GET" && numbered) {
          const number = Number(numbered[1]);
          const failure = pullReadFailures.get(number);
          if (failure) {
            send(failure.status, { message: failure.message });
            return;
          }
          const pull = pullNumbered(number);
          if (!pull) {
            send(404, { message: "Not Found" });
            return;
          }
          const head = headOfPull(pull);
          const conflict = head !== undefined && knownConflicts.has(head) && conflicted(head);
          const undecided = (pull.undecidedReads ?? 0) > 0;
          if (undecided) pull.undecidedReads = (pull.undecidedReads ?? 0) - 1;
          send(200, {
            ...pullJson(pull, owner, name),
            state: pull.merged || pull.closed ? "closed" : "open",
            merged: pull.merged === true,
            merge_commit_sha: pull.merged ? mergedShaOf(pull) : null,
            draft: pull.draft === true,
            node_id: `PR_${number}`,
            user: pull.author ?? { login: "octo-crew" },
            base: { ref: "main" },
            mergeable: undecided ? null : !conflict,
            mergeable_state: undecided
              ? "unknown"
              : conflict
                ? "dirty"
                : pull.draft
                  ? "draft"
                  : reviewHolds(number)
                    ? "blocked"
                    : (pull.mergeableState ?? "clean"),
          });
          return;
        }
        const asking = /^\/pulls\/(\d+)\/requested_reviewers$/.exec(rest);
        if (method === "POST" && asking) {
          const number = Number(asking[1]);
          const reviewers = (JSON.parse(raw || "{}") as { reviewers?: string[] }).reviewers ?? [];
          reviewRequests.push({ number, reviewers });
          const pull = [...opened.values()].find((open) => open.number === number);
          if (!pull) {
            send(404, { message: "Not Found" });
            return;
          }
          const review = reviewsHeld.get(number) ?? { decision: null };
          const requested = review.requested ?? [];
          reviewsHeld.set(number, {
            ...review,
            requested: [
              ...requested,
              ...reviewers
                .filter((login) => !requested.some((who) => who.login === login))
                .map((login) => ({ login })),
            ],
          });
          send(201, pullJson(pull, owner, name));
          return;
        }
        const listedFiles = /^\/pulls\/(\d+)\/files$/.exec(rest);
        if (method === "GET" && listedFiles) {
          const number = Number(listedFiles[1]);
          const pull = [...opened.values()].find((open) => open.number === number);
          send(
            200,
            (pull?.files ?? []).map((filename) => ({ filename, status: "modified" })),
          );
          return;
        }
        if (method === "GET" && rest === "/branches/main") {
          send(200, {
            name: "main",
            commit: { sha: checkFilesVersion },
          });
          return;
        }
        if (method === "GET" && rest === "/contents/.github/workflows") {
          const listed = Object.keys(checkFiles).filter((file) =>
            file.startsWith(".github/workflows/"),
          );
          if (listed.length === 0) send(404, { message: "Not Found" });
          else
            send(
              200,
              listed.map((file) => ({ type: "file", path: file, name: file.split("/").at(-1) })),
            );
          return;
        }
        const content = /^\/contents\/(.+)$/.exec(rest);
        if (method === "GET" && content) {
          const file = decodeURIComponent(content[1] ?? "");
          const answer = fileAnswer(checkFiles[file], file);
          send(answer.status, answer.json);
          return;
        }
        if (method === "GET" && /^\/rules\/branches\/.+$/.test(rest)) {
          send(
            200,
            rulesets.flatMap((set) =>
              set.rules.map((rule) => ({
                type: rule.type,
                ruleset_source_type: "Repository",
                ruleset_source: `${owner}/${name}`,
                ruleset_id: set.id,
                ...(rule.parameters ? { parameters: rule.parameters } : {}),
              })),
            ),
          );
          return;
        }
        const ruleset = /^\/rulesets\/(\d+)$/.exec(rest);
        if (method === "GET" && ruleset) {
          const set = rulesets.find((entry) => entry.id === Number(ruleset[1]));
          if (!set) send(404, { message: "Not Found" });
          else
            send(200, {
              id: set.id,
              name: set.name,
              enforcement: "active",
              current_user_can_bypass: set.bypass,
            });
          return;
        }
        const review = method === "POST" ? /^\/pulls\/(\d+)\/reviews$/.exec(rest) : null;
        if (review) {
          const number = Number(review[1]);
          reviews.push({ number, body: JSON.parse(raw) });
          send(200, { id: reviews.length, state: "APPROVED" });
          return;
        }
        const mergeAsync = /^\/pulls\/(\d+)\/merge-async$/.exec(rest);
        // A GitHub Enterprise Server that supports only the older API version
        // refuses the background merge's version with GitHub's own 400, the
        // body github.com sends for a version it does not support, and the
        // app merges directly.
        if (method === "PUT" && mergeAsync && enterprise) {
          const version = String(req.headers["x-github-api-version"] ?? "");
          if (version !== "2022-11-28") {
            send(400, {
              message: "Bad Request",
              errors: `The version you specified in the "X-GitHub-API-Version" request header, "${version}", is not a supported version. The following versions are currently supported: "2022-11-28".`,
              documentation_url: "https://docs.github.com/rest",
              status: "400",
            });
            return;
          }
        }
        if (method === "PUT" && mergeAsync && !enterprise) {
          const number = Number(mergeAsync[1]);
          const body = JSON.parse(raw || "{}") as {
            sha?: string;
            merge_method?: string;
            merge_action?: string;
            bypass_rules?: boolean;
            commit_title?: string;
            commit_message?: string;
          };
          const pull = pullNumbered(number);
          if (!pull) {
            send(404, { message: "Not Found" });
            return;
          }
          // A merge past the rules skips the queue and the conflict check a spec scripts.
          const ordinary = body.bypass_rules !== true;
          // GitHub answers at once for a pull request it already merged or queued.
          if (pull.merged || (ordinary && hostQueue.has(number))) {
            send(200, {
              status: pull.merged ? "merged" : "enqueued",
              details: pull.merged ? { sha: mergedShaOf(pull) } : {},
            });
            return;
          }
          if (ordinary) onMergeRequest();
          asyncRequests += 1;
          const uuid = `merge-${asyncRequests}-${number}`;
          const head = headOfPull(pull);
          const failed = (message: string) =>
            asyncResults.set(uuid, { status: "failed", details: { uuid, message } });
          // GitHub's "match head commit" guard: the change moved on since.
          if (!body.sha || body.sha !== head) {
            failed("Head branch was modified. Review and try the merge again.");
          } else if (ordinary && conflicted(body.sha)) {
            knownConflicts.add(body.sha);
            failed("Pull Request has merge conflicts");
          } else if (ordinary && reviewHolds(number) && !reviewsHeld.get(number)?.adminMayMerge) {
            failed(STUB_REVIEW_REFUSAL);
          } else if (ordinary && mergeQueue && body.merge_action !== "direct_merge") {
            // A merge queue merges its own way and writes its own commit
            // words: GitHub's answer, read on a real queue, to a request
            // that names either.
            if (
              body.merge_method !== undefined ||
              body.commit_title !== undefined ||
              body.commit_message !== undefined
            ) {
              failed("Custom merge params are not supported when merging via a merge queue");
            } else {
              hostQueue.add(number);
              asyncResults.set(uuid, { status: "enqueued", details: { uuid } });
            }
          } else if (body.merge_action === "merge_queue") {
            // The stand-in's own words: GitHub's for a branch with no queue were never read.
            failed("the stand-in has no merge queue on this branch");
          } else {
            const refusal = land(pull, body.sha);
            if (refusal) failed(refusal);
            else {
              const merged = {
                number,
                sha: body.sha,
                method: body.merge_method ?? "merge",
                title: body.commit_title ?? pull.title,
                message: body.commit_message ?? "",
              };
              if (ordinary) merges.push(merged);
              else
                asyncMerges.push({
                  ...merged,
                  action: body.merge_action ?? "default",
                  bypass: true,
                });
              asyncResults.set(uuid, {
                status: "merged",
                details: {
                  uuid,
                  sha: body.sha,
                  message: "Pull request merged",
                },
              });
            }
          }
          // Accepted to run in the background: the result is read by its id.
          send(202, {
            status: "pending",
            details: {
              uuid,
              merge_method: body.merge_method ?? "default",
              merge_action: body.merge_action ?? "default",
              expected_head_sha: body.sha ?? "",
              bypass_rules: body.bypass_rules === true,
            },
          });
          return;
        }
        const asyncResult = /^\/pulls\/\d+\/merge-async\/([^/]+)$/.exec(rest);
        if (method === "GET" && asyncResult) {
          const result = asyncResults.get(decodeURIComponent(asyncResult[1] ?? ""));
          if (!result) send(404, { message: "Not Found" });
          else send(200, result);
          return;
        }
        const merge = /^\/pulls\/(\d+)\/merge$/.exec(rest);
        if (method === "PUT" && merge) {
          const number = Number(merge[1]);
          const body = JSON.parse(raw || "{}") as {
            sha?: string;
            merge_method?: string;
            commit_title?: string;
            commit_message?: string;
          };
          const pull = pullNumbered(number);
          if (!pull || pull.merged) {
            send(404, { message: "Not Found" });
            return;
          }
          onMergeRequest();
          const head = headOfPull(pull);
          // GitHub's "match head commit" guard: the change moved on since.
          if (!body.sha || body.sha !== head) {
            send(409, { message: "Head branch was modified. Review and try the merge again." });
            return;
          }
          if (conflicted(body.sha)) {
            knownConflicts.add(body.sha);
            send(405, { message: "Pull Request has merge conflicts" });
            return;
          }
          // An administrator's merge goes past the review, as GitHub lets it
          // under branch protection that allows bypassing.
          if (reviewHolds(number) && !reviewsHeld.get(number)?.adminMayMerge) {
            send(405, { message: STUB_REVIEW_REFUSAL });
            return;
          }
          const refusal = land(pull, body.sha);
          if (refusal) {
            send(405, { message: refusal });
            return;
          }
          merges.push({
            number,
            sha: body.sha,
            method: body.merge_method ?? "merge",
            title: body.commit_title ?? pull.title,
            message: body.commit_message ?? "",
          });
          send(200, { merged: true, sha: body.sha });
          return;
        }
        if (method === "PATCH" && numbered) {
          const number = Number(numbered[1]);
          const pull = pullNumbered(number);
          if (!pull) {
            send(404, { message: "Not Found" });
            return;
          }
          const update = JSON.parse(raw || "{}") as {
            title?: string;
            body?: string;
            state?: string;
          };
          if (tooLong(send, update.body, presentationBodyLimit("github.com"))) return;
          if (update.title !== undefined) pull.title = update.title;
          if (update.body !== undefined) pull.body = update.body;
          if (update.state === "closed") pull.closed = true;
          send(200, { ...pullJson(pull, owner, name), state: pull.closed ? "closed" : "open" });
          return;
        }
        send(404, { message: "Not Found" });
      })
      .catch((caught: unknown) => {
        // A stand-in that cannot answer says so at once, never a hung request.
        if (res.headersSent) return;
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: `the GitHub stand-in failed: ${String(caught)}` }));
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base,
    env: {
      INFINITARY_GITHUB_API_URL: base,
      INFINITARY_GITHUB_OAUTH_URL: base,
      INFINITARY_GITHUB_ENTERPRISE_API_URL: `${base}/api/v3`,
    },
    requests: () => [...log],
    branchesAsked: () => [...branchesAsked],
    writes: () => [...writes],
    ...signIns.controls,
    ...issues.controls,
    ...runs.controls,
    merges: () => [...merges],
    reviews: () => [...reviews],
    mergeRequests: () =>
      log.filter((request) => /^PUT \S+\/pulls\/\d+\/merge(?:-async)?$/.test(request)),
    asyncMerges: () => [...asyncMerges],
    setMergeQueue: (on) => {
      mergeQueue = on;
    },
    setReview: (number, review) => {
      if (review) reviewsHeld.set(number, review);
      else reviewsHeld.delete(number);
    },
    inMergeQueue: () => [...hostQueue],
    queueMerges: (number) => {
      const pull = pullNumbered(number);
      if (!pull || !hostQueue.delete(number))
        throw new Error(`the merge queue does not hold pull request #${number}`);
      const head = headOfPull(pull);
      if (!head) throw new Error(`pull request #${number} has no version to merge`);
      const refusal = land(pull, head);
      if (refusal) throw new Error(refusal);
    },
    queueRemoves: (number) => {
      if (!hostQueue.delete(number))
        throw new Error(`the merge queue does not hold pull request #${number}`);
    },
    requestText: (number) => {
      const pull = pullNumbered(number);
      return pull ? { title: pull.title, description: pull.body ?? "" } : undefined;
    },
    editDescription: (number, edit) => {
      const pull = [...opened.values()].find((open) => open.number === number);
      if (!pull) throw new Error(`No pull request ${number} to edit.`);
      pull.body = edit(pull.body ?? "");
    },
    setRulesets: (sets) => {
      rulesets = sets;
    },
    setCheckFileReadFailure: (status) => {
      checkFileReadFailure = status;
    },
    setCheckFiles: (files) => {
      checkFiles = { ...files };
      checkFilesVersion = createHash("sha1").update(JSON.stringify(checkFiles)).digest("hex");
    },
    servePull: (pull) => {
      anyPull = { ...pull };
    },
    serveNext: (pull) => {
      queued.push({ ...pull });
    },
    serveAttachment: (address, { bytes, type }) => {
      evidence.set(address.split("/").at(-1) as string, { bytes, mediaType: type });
    },
    serveNumbered(pull: {
      number: number;
      branch: string;
      title: string;
      body?: string;
      headSha: string;
      headRepo?: string;
      headRepoId?: number;
      mergeableState?: string;
      undecidedReads?: number;
      draft?: boolean;
      files?: string[];
      readyReview?: StubReview;
      author?: { login: string; id: number };
    }) {
      opened.set(pull.branch, { ...pull });
    },
    setHead: (sha) => {
      if (anyPull) anyPull = { ...anyPull, headSha: sha };
    },
    mergeByHand: (number) => {
      const pull = pullNumbered(number);
      if (!pull) throw new Error(`no change #${number} to merge`);
      pull.merged = true;
    },
    setPullReadFailure: (number, failure) => {
      if (failure) pullReadFailures.set(number, failure);
      else pullReadFailures.delete(number);
    },
    holdPullReads: (number) => {
      let release = () => {};
      const hold = { asked: 0, released: new Promise<void>((resolve) => (release = resolve)) };
      pullReadHolds.set(number, hold);
      return {
        waiting: () => hold.asked,
        release: () => {
          pullReadHolds.delete(number);
          release();
        },
      };
    },
    setProjects: (next) => {
      projects = next.map((project) => ({
        fullName: project.fullName,
        private: project.private === true,
        updatedAt: project.updatedAt ?? "2026-09-20T10:00:00Z",
      }));
    },
    setStarred: (next) => {
      starred = next;
    },
    addAccount: (next) => {
      accounts.set(next.token, { ...next, projects: [...next.projects] });
    },
    limitApps: limits.set,
    signedRequests: () => signedRequests.map((entry) => ({ ...entry })),
    setOpenChanges: (next) => {
      openChanges = next;
    },
    headOf: (reader) => {
      headOf = reader;
    },
    onMergeRequest: (apply) => {
      onMergeRequest = apply;
    },
    onPutIn: (apply) => {
      onPutIn = apply;
    },
    pulls: () =>
      appOpened.map((pull) => ({
        number: pull.number,
        branch: pull.branch ?? "",
        title: pull.title,
        body: pull.body ?? "",
        merged: pull.merged === true,
        closed: pull.closed === true,
        draft: pull.draft === true,
      })),
    setOpenedChecks: (runs) => {
      openedChecks = runs;
    },
    setOpenedReview: (review) => {
      openedReview = review;
    },
    setOpenedFiles: (files) => {
      openedFiles = files;
    },
    readied: () => [...readied],
    reviewRequests: () => reviewRequests.map((ask) => ({ ...ask })),
    setPullChecks: (number, runs) => {
      const pull = appOpened.find((open) => open.number === number);
      if (!pull) throw new Error(`the app opened no pull request #${number}`);
      pull.checks = runs;
      const head = headOfPull(pull);
      if (head) pull.checksHead = head;
    },
    setMergeButtons: (buttons) => {
      mergeButtons = buttons;
    },
    deletedBranches: () => [...deletedBranches],
    onBranchDelete: (apply) => {
      onBranchDelete = apply;
    },
    conflicts: (next) => {
      conflicted = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Whether a GraphQL request only asks: its operation is a query, named or not. Anything unread counts as a write. */
function isGraphqlRead(body: string): boolean {
  try {
    const { query } = JSON.parse(body) as { query?: unknown };
    return (
      typeof query === "string" && /^\s*(?:query\b|\{)/.test(query) && !/\bmutation\b/.test(query)
    );
  } catch {
    return false;
  }
}
