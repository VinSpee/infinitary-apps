import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  type CutOff,
  codexRefusesSignIn,
  isAuthFailureMessage,
  type ProviderAnswer,
} from "@shared/authFailure";
import { excerpt } from "./customApiTransport";

/**
 * The diagnostic the app's patch of Pi's Codex client leaves on a turn the
 * service answered with an error (`patches/@earendil-works__pi-ai@1.10.0.patch`).
 */
const CODEX_ERROR_ANSWER = "codex_error_answer";

/** The status and code of the service's error answer, or undefined when the failure was no answer of its own. */
export function codexErrorAnswer(message: {
  diagnostics?: AssistantMessage["diagnostics"];
}): ProviderAnswer | undefined {
  const answer = Array.isArray(message.diagnostics)
    ? message.diagnostics.find((entry) => entry?.type === CODEX_ERROR_ANSWER)
    : undefined;
  if (!answer) return undefined;
  const { status, code } = answer.details ?? {};
  return {
    ...(typeof status === "number" ? { status } : {}),
    ...(typeof code === "string" ? { code } : {}),
  };
}

/**
 * What a failed Codex turn carries on `turn_failed`: the cut-off of a refused
 * sign-in, or, for any other error whose words a prose reader would take for
 * one, the app's own words with the service's kept beside them.
 */
export function codexFacts(
  message: Pick<AssistantMessage, "diagnostics">,
  words: string,
): { cutOff?: CutOff; error?: string; serverReason?: string } | undefined {
  const answer = codexErrorAnswer(message);
  if (!answer) return undefined;
  if (codexRefusesSignIn(answer)) return { cutOff: { class: "signed_out" } };
  return isAuthFailureMessage(words)
    ? { error: neutralWords(answer.status), serverReason: excerpt(words) }
    : undefined;
}

/** A failure's raw words in Pi's shape, which the feed line's rules read; a 403 there would read as a sign-in. */
function neutralWords(status: number | undefined): string {
  // i18n-exempt: a provider failure's raw words; the feed line comes from the catalog
  if (status === undefined) return "Codex ended the turn with an error";
  // i18n-exempt: as above
  return status === 403 ? "Codex API error: HTTP 403" : `Codex API error (${status})`;
}
