import type { GateAction, GateVerdict } from "@shared/actionGate";
import { gateVerdictSchema } from "@shared/actionGate";
import type { CrewApproval } from "@shared/approvalMode";
import type { HeldAction } from "./actionKinds";
import { actionKey, runsUnder, verdictOf } from "./actionOrder";

/**
 * Asks the home's action gate about one call: this Mac's own, or the home's
 * over `inf:work:action-gate`, with the approval the call is held under here.
 */
export type ActionGateAsk = (
  action: GateAction,
  signal?: AbortSignal,
  approval?: CrewApproval,
) => Promise<GateVerdict>;

/** A verdict at an entry point: the gate's own, or a refusal made here that no home hears of. */
export type LocalVerdict = GateVerdict | { run: false; step: "text"; key: string; text: string };

/**
 * One call at a runtime's entry point (docs/action-gate.md, "Where each
 * runtime asks"). A call with its first-step pass, and every call under
 * Full access that its runtime did not hold, runs here with no record:
 * those steps read no fact the home holds alone. A call a hook stopped or
 * held (`action.hook`, run on this computer before this) never takes those
 * shortcuts: it asks the home, which records the stop and holds the
 * captain's yeses. Every other call asks the home, and a call nobody
 * answers - no home gate, a failed or cut-off ask, an answer that does not
 * parse - does not run.
 *
 * A line whose shell would change the text it gives an app command is refused here in every mode,
 * its own pass and a hook's ask included, since running it on a yes would still lose the text: the
 * crewmate writes it another way. Only a hook's stop comes first, so the home records it.
 */
export async function gateCall(
  approval: CrewApproval | undefined,
  ask: ActionGateAsk | undefined,
  { changes, ...action }: HeldAction,
  signal?: AbortSignal,
): Promise<LocalVerdict> {
  const key = actionKey(action);
  const hook =
    action.hook && action.hook.answer !== "fail-result"
      ? { answer: action.hook.answer, words: action.hook.words }
      : undefined;
  if (changes && hook?.answer !== "deny") return { run: false, step: "text", key, text: changes };
  if (!hook && action.pass && !action.held) return { run: true, step: "pass", key };
  const mode = approval?.mode ?? "full";
  if (!hook && mode === "full" && !action.held) return { run: true, step: "full", key };
  const unanswered = (): GateVerdict =>
    hook
      ? verdictOf({ run: false, step: "hook", usesGrant: false }, key, undefined, hook)
      : verdictOf(
          action.held
            ? { run: false, step: "held", usesGrant: false }
            : mode === "ask"
              ? { run: false, step: "ask", usesGrant: false }
              : { run: false, step: "reviewer", review: "failed", usesGrant: false },
          key,
        );
  if (!ask) return unanswered();
  try {
    const parsed = gateVerdictSchema.safeParse(await ask(action, signal, approval));
    if (!parsed.success || parsed.data.key !== key) return unanswered();
    // This computer holds its hook's answer whatever the home said, so a home
    // that does not read hooks never lets such a call run: a stop runs never,
    // and an ask runs only on the captain's yes the home spent for it.
    if (hook?.answer === "deny" && parsed.data.run) return unanswered();
    if (hook?.answer === "ask" && parsed.data.run && parsed.data.step !== "consent")
      return unanswered();
    // A call runs here only by a step this computer's own mode allows,
    // whatever mode the home answered under (docs/managed-policy.md, "A
    // session's own computer").
    return !parsed.data.run || runsUnder(mode, parsed.data.step) ? parsed.data : unanswered();
  } catch {
    return unanswered();
  }
}
