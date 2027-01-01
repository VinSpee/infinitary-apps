import { presentationCommentLimit } from "../../src/core/forge/presentation";
import { STUB_LOGIN } from "./githubStubSignIn";
import type { GitHubStub, StubProjectCall, StubSend } from "./githubStubTypes";

/** The one open issue every stand-in project holds, which a reader's Build row names. */
export const STUB_OPEN_ISSUE = 14;

/** GitHub's refusal of a description or a comment past its limit, in its own words. */
export function tooLong(send: StubSend, body: string | undefined, limit: number): boolean {
  if (body === undefined || Array.from(body).length <= limit) return false;
  send(422, {
    message: "Validation Failed",
    errors: [
      {
        resource: "Issue",
        code: "custom",
        field: "body",
        message: `body is too long (maximum is ${limit} characters)`,
      },
    ],
  });
  return true;
}

/** The stand-in's issues, and the comments GitHub keeps on an issue or a pull request. */
export function stubIssues(
  webHost: string,
  /** Whether the stand-in holds a pull request of this number, whose comments are an issue's. */
  isPull: (number: number) => boolean,
) {
  const openedIssues: Array<{ path: string; body: string }> = [];
  /** The open issue's state, which a PATCH closes or opens again. */
  let openIssueState: "open" | "closed" = "open";
  // Issue comments: a crew story for someone else's pull request, and the app's comments that
  // carry a batch's stories past its description.
  const issueComments = new Map<
    number,
    { id: number; body: string; user: { login: string }; html_url: string }[]
  >();
  let nextCommentId = 1;
  const controls = {
    openedIssues: () => [...openedIssues],
    commentsOn: (number) => (issueComments.get(number) ?? []).map((row) => row.body),
    openIssueState: () => openIssueState,
    comments: (number) => (issueComments.get(number) ?? []).map(({ id, body }) => ({ id, body })),
  } satisfies Partial<GitHubStub>;
  return {
    controls,
    /** Answers a request for an issue or a comment, and says whether it did. */
    answer({ method, path, rest, url, raw, owner, name, res, send }: StubProjectCall): boolean {
      const thread = /^\/issues\/(\d+)\/comments$/.exec(rest);
      const commentWrite = /^\/issues\/comments\/(\d+)$/.exec(rest);
      if (thread) {
        const number = Number(thread[1]);
        if (!isPull(number) && number !== STUB_OPEN_ISSUE) {
          send(404, { message: "Not Found" });
          return true;
        }
        const rows = issueComments.get(number) ?? [];
        if (method === "GET") {
          const size = Number(url.searchParams.get("per_page") ?? 30);
          const page = Number(url.searchParams.get("page") ?? 1);
          if (page * size < rows.length) {
            const next = new URL(url);
            next.searchParams.set("page", String(page + 1));
            res.setHeader("link", `<${next.href}>; rel="next"`);
          }
          send(200, rows.slice((page - 1) * size, page * size));
          return true;
        }
        if (method === "POST") {
          const text = String(JSON.parse(raw || "{}").body ?? "");
          if (tooLong(send, text, presentationCommentLimit("github.com"))) return true;
          const id = nextCommentId++;
          const row = {
            id,
            body: text,
            user: { login: STUB_LOGIN },
            html_url: `https://${webHost}/${owner}/${name}/issues/${number}#issuecomment-${id}`,
          };
          issueComments.set(number, [...rows, row]);
          send(201, row);
          return true;
        }
      }
      if (commentWrite && method === "PATCH") {
        const row = [...issueComments.values()]
          .flat()
          .find((row) => row.id === Number(commentWrite[1]));
        if (!row) {
          send(404, { message: "Not Found" });
          return true;
        }
        const text = String(JSON.parse(raw || "{}").body ?? "");
        if (tooLong(send, text, presentationCommentLimit("github.com"))) return true;
        row.body = text;
        send(200, row);
        return true;
      }
      if (commentWrite && method === "DELETE") {
        const id = Number(commentWrite[1]);
        const thread = [...issueComments].find(([, rows]) => rows.some((row) => row.id === id));
        if (!thread) {
          send(404, { message: "Not Found" });
          return true;
        }
        issueComments.set(
          thread[0],
          thread[1].filter((row) => row.id !== id),
        );
        res.writeHead(204);
        res.end();
        return true;
      }
      if (rest === `/issues/${STUB_OPEN_ISSUE}` && (method === "GET" || method === "PATCH")) {
        if (method === "PATCH") {
          const state = (JSON.parse(raw || "{}") as { state?: string }).state;
          if (state === "open" || state === "closed") openIssueState = state;
        }
        send(200, {
          number: STUB_OPEN_ISSUE,
          state: openIssueState,
          html_url: `https://${webHost}/${owner}/${name}/issues/${STUB_OPEN_ISSUE}`,
        });
        return true;
      }
      if (method === "POST" && rest === "/issues") {
        openedIssues.push({ path, body: raw });
        const body = JSON.parse(raw || "{}") as { title?: string };
        send(201, {
          number: 12,
          title: body.title ?? "",
          html_url: `https://${webHost}/${owner}/${name}/issues/12`,
        });
        return true;
      }
      return false;
    },
  };
}
