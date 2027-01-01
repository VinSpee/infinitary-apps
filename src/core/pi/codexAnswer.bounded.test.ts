/**
 * A refused ChatGPT sign-in and an outage are never taken for each other
 * (docs/quota.md, "Typed cut-offs"). The rule, from the ask and that page:
 *
 * An error the Codex service answers with is a refused sign-in exactly when
 * its status is 401, or, where an error inside a started reply gives no
 * status, when its code says the sign-in is refused. Its words, and a 403,
 * never make it one, and every reader of the failed turn agrees.
 *
 * A bounded check on the app's patched Codex client and every reader: each
 * HTTP status from 400 to 599, and each event that ends a started reply with
 * and without a status, beside each code and each wording below. The cases
 * that matter most run once more against a server, over HTTP.
 */
import { streamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { FmEvent } from "@shared/events";
import { feedLineFrom } from "@shared/feed";
import { FIRSTMATE_SESSION_ID } from "@shared/firstmateSession";
import { crewProblem, plainProblem } from "@shared/plainProblem";
import { expect, it } from "vitest";
import {
  type CodexAnswer,
  madeUpToken,
  startCodexStandIn,
} from "../../../tests/helpers/codexDialect";
import { parseSessionJsonl } from "../observe/transcript";
import { isSignInFailure } from "../orchestrator/crewTurnSignIn";
import { turnFailureReason } from "../orchestrator/firstmateTurn";
import { turnFailureKind } from "../usageReport/orgTelemetry";
import { PI_CONTROL_PROFILE } from "./controlProfile";
import { fmEventsFromPiEvent } from "./piEvents";

const STATUSES = Array.from({ length: 200 }, (_, index) => 400 + index);
/** Each code, and whether it says the sign-in is refused. */
const CODES: [code: string | undefined, refused: boolean][] = [
  [undefined, false],
  ["token_expired", true],
  ["token_invalidated", true],
  ["token_revoked", true],
  ["invalid_api_key", true],
  ["authentication_error", true],
  ["invalid_grant", true],
  ["invalid_token", true],
  ["unauthenticated", true],
  ["permission_denied", false],
  ["access_denied", false],
  ["cyber_policy", false],
  ["rate_limit_exceeded", false],
  ["server_is_overloaded", false],
  ["model_not_found", false],
];
const WORDS = [
  "Your authentication token has been invalidated. Please try signing in again.",
  "Unauthorized",
  "403 Forbidden: permission_denied",
  "Our servers are currently overloaded.",
];
const EVENT_STATUSES = [undefined, 400, 401, 403, 429, 500, 503];

const model = Object.values(OPENAI_CODEX_MODELS)[0];
const signInLine = plainProblem(undefined, { cutOff: { class: "signed_out" } });

/** What each reader of a failed turn takes it for, from the real client's reading of `from`: a reply handed to it, or a service at an address. */
async function readings(from: Response | { url: string }): Promise<Record<string, boolean>> {
  if (!model) throw new Error("Pi's bundled catalog has no Codex model.");
  const message = await streamSimple(
    from instanceof Response ? model : { ...model, baseUrl: from.url },
    normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
    {
      apiKey: madeUpToken(),
      maxRetries: 0,
      transport: "sse",
      ...(from instanceof Response ? { fetch: async () => from } : {}),
    },
  ).result();
  const failed = fmEventsFromPiEvent(
    { type: "turn_end", message },
    FIRSTMATE_SESSION_ID,
    "openai-codex",
  ).find(
    (event): event is Extract<FmEvent, { type: "turn_failed" }> => event.type === "turn_failed",
  );
  if (!failed) throw new Error(`No failed turn from ${JSON.stringify(message)}`);
  const saved = JSON.stringify({ type: "message", id: "m1", message });
  return {
    typed: failed.cutOff?.class === "signed_out",
    crew: isSignInFailure(PI_CONTROL_PROFILE, failed.error, failed.cutOff),
    crewLine: crewProblem(failed.error, failed.cutOff && { cutOff: failed.cutOff }) === signInLine,
    firstMate:
      turnFailureReason(failed.error, true, failed.summaryRefused, failed.cutOff) === "sign_in",
    firstMateLine: JSON.stringify(feedLineFrom(failed)).includes(signInLine),
    observe: parseSessionJsonl(saved).authFailure,
    telemetry: turnFailureKind(failed, "openai-codex") === "signed_out",
  };
}

function expectAll(name: string, found: Record<string, boolean>, refused: boolean): void {
  const wrong = Object.keys(found).filter((reader) => found[reader] !== refused);
  expect(wrong, `readers that take ${name} for the opposite of refused: ${refused}`).toEqual([]);
}

it("reads an HTTP answer as a refused sign-in exactly when it is a 401", async () => {
  for (const status of STATUSES)
    for (const [code] of CODES)
      for (const message of WORDS) {
        const body = JSON.stringify({ error: { message, code } });
        expectAll(
          `${status} ${code} "${message}"`,
          await readings(new Response(body, { status })),
          status === 401,
        );
      }
  for (const status of STATUSES)
    for (const body of ["", "<html>401 Unauthorized</html>"])
      expectAll(
        `${status} "${body}"`,
        await readings(new Response(body, { status })),
        status === 401,
      );
}, 120_000);

it("reads an error inside a started reply by its status, else its code", async () => {
  for (const status of EVENT_STATUSES)
    for (const [code, refused] of CODES)
      for (const message of WORDS)
        for (const event of [
          { type: "error", status, code, message },
          { type: "error", status_code: status, error: { code, message } },
          { type: "error", status, error: { type: code, message } },
          { type: "response.failed", status, response: { error: { code, message } } },
        ])
          expectAll(
            JSON.stringify(event),
            await readings(new Response(`data: ${JSON.stringify(event)}\n\n`)),
            status === undefined ? refused : status === 401,
          );
}, 120_000);

it("reads a 403, an outage, a safety refusal and a 401 the same from a server on this computer", async () => {
  const words = WORDS[0] ?? "";
  const answers: [answer: CodexAnswer, refused: boolean][] = [
    [{ refused: { status: 403, code: "permission_denied", message: words } }, false],
    [{ refused: { status: 503, code: "server_is_overloaded", message: words } }, false],
    [{ refused: { status: 400, code: "cyber_policy", message: words } }, false],
    [{ refused: { status: 401, code: "token_invalidated", message: words } }, true],
    [{ broken: { status: 403, code: "permission_denied", message: words } }, false],
    [{ broken: { status: 503, code: "server_is_overloaded", message: words } }, false],
    [{ broken: { code: "cyber_policy", message: words } }, false],
    [{ broken: { code: "token_invalidated", message: words } }, true],
  ];
  let next: CodexAnswer = { silent: true };
  const service = await startCodexStandIn(() => next);
  try {
    for (const [answer, refused] of answers) {
      next = answer;
      expectAll(JSON.stringify(answer), await readings({ url: service.url }), refused);
    }
    expect(service.requests).toHaveLength(answers.length);
  } finally {
    await service.close();
  }
}, 60_000);

it("keeps the service's own words beside the app's, and a refused sign-in's as they came", async () => {
  const failedBy = async (status: number, message: string) => {
    if (!model) throw new Error("Pi's bundled catalog has no Codex model.");
    const answered = await streamSimple(
      model,
      normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
      {
        apiKey: madeUpToken(),
        maxRetries: 0,
        transport: "sse",
        fetch: async () => new Response(JSON.stringify({ error: { message } }), { status }),
      },
    ).result();
    return fmEventsFromPiEvent({ type: "turn_end", message: answered }, "t1", "openai-codex")[0];
  };
  expect(await failedBy(503, "Unauthorized")).toMatchObject({
    error: "Codex API error (503)",
    serverReason: "Unauthorized",
  });
  expect(await failedBy(401, WORDS[0] ?? "")).toEqual({
    type: "turn_failed",
    taskId: "t1",
    error: WORDS[0],
    cutOff: { class: "signed_out" },
  });
});
