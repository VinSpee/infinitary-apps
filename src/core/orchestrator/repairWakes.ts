/**
 * What a crewmate hears of a repair it declared: how the work ended once its
 * call had stopped waiting, and what an independent assessment found.
 */

import { appTool } from "../axi/appToolWords";

export type RepairFacts =
  | {
      /**
       * A repair its crewmate declared ended after the home had stopped
       * waiting for it (`RequestsToTheirEnd`): the crewmate's one steer.
       */
      kind: "repair-ended-late";
      /** The heads as declared. */
      from: string;
      to: string;
      /** What the call would have answered: recorded, or refused with the reason. */
      answer?: string;
      /** What stopped it when it gave no answer. */
      stopped?: string;
    }
  | {
      /**
       * The independent assessment of a repair its crewmate declared unknown
       * ended the task's kept merge approval (FI3-663): the crewmate's
       * one steer, to put up a new completion card.
       */
      kind: "repair-assessed";
      /** The repaired head the assessment read. */
      head: string;
      verdict: "none" | "changed-work" | "unknown" | "unstated" | "failed";
      detached?: true;
      /** The ended approval was the app's own, not the captain's click (INF-9847). */
      app?: true;
      /**
       * The task merges on its own, so no hold was set and the app approves
       * the new card at green (INF-9847). Absent on a wake saved before it: held.
       */
      selfMerging?: true;
      /**
       * The project asks before merging and the merge question decides its
       * merges, so no hold was set and the new card is asked (INF-15301).
       * Absent on a wake saved before it: held.
       */
      directionsDecide?: true;
      /** The assessment's report, already capped. */
      excerpt?: string;
    };

export const REPAIR_ASSESSED_OPENING = "An independent assessment of your repair";

const ASSESSED_FINDING: Record<
  Extract<RepairFacts, { kind: "repair-assessed" }>["verdict"],
  string
> = {
  // i18n-exempt: served to the crewmate, never shown to a person
  none: "found that your repair kept the work %s approved",
  "changed-work": "found that your repair changed the work %s approved",
  unknown: "could not tell whether your repair kept the work %s approved",
  unstated: "gave no clear verdict on what your repair did",
  failed: "did not finish",
};

/**
 * The end of a kept approval its independent repair assessment brought
 * (FI3-663), in the crewmate's words: a new completion card for the change
 * as it is now, which the captain decides, the app approves at green on
 * a task that merges on its own (INF-9847), or the merge question decides
 * on a project that asks before merging (INF-15301). The words name whose approval
 * ended: the captain's click, or the app's own.
 */
export function renderRepairAssessed(
  facts: Extract<RepairFacts, { kind: "repair-assessed" }>,
): string {
  // i18n-exempt: served to the crewmate, never shown to a person
  const approver = facts.app ? "the app" : "the captain";
  if (facts.detached)
    // i18n-exempt: served to the crewmate, never shown to a person
    return `${REPAIR_ASSESSED_OPENING} at ${facts.head} ${ASSESSED_FINDING[facts.verdict].replace("%s", approver)}. The decision applies to review history only and grants no merge permission. Follow the checks and review required for this version, then show its merge card.`;
  // i18n-exempt: served to the crewmate, never shown to a person
  const ended = `${approver}'s kept merge approval ended`;
  // i18n-exempt: served to the crewmate, never shown to a person
  const next = facts.selfMerging
    ? `${ended}. This task merges on its own, so the app approves your new merge card once its checks pass, unless that card asks the captain first`
    : facts.directionsDecide
      ? `${ended}. The captain's standing directions are read on your new merge card, so the app approves it once its checks pass only when the merge question names a direction of theirs that covers it; otherwise the card asks the captain`
      : `${ended} and ${facts.app ? "the captain decides" : "they decide"} again`;
  // i18n-exempt: served to the crewmate, never shown to a person
  const changed = facts.app ? "the approved version" : "the version they approved";
  return `${REPAIR_ASSESSED_OPENING} at ${facts.head} ${ASSESSED_FINDING[facts.verdict].replace("%s", approver)}, so ${next}. Drive the checks green on the change as it is now and put up a new merge card${facts.verdict === "changed-work" ? ` that says what changed from ${changed}` : ""}; do not declare the repair again.${facts.excerpt ? `\n\nThe assessment's report:\n${facts.excerpt}` : ""}`;
}

/** How a repair declaration ended once nobody waited for its answer, in the crewmate's words. */
export function renderRepairEndedLate(
  facts: Extract<RepairFacts, { kind: "repair-ended-late" }>,
): string {
  // i18n-exempt: served to the crewmate, never shown to a person
  const declared = `The repair you declared from ${facts.from} to ${facts.to} has ended, after your ${appTool("check_change")} call stopped waiting`;
  return facts.answer === undefined
    ? // i18n-exempt: served to the crewmate, never shown to a person
      `${declared}, without an answer: ${(facts.stopped ?? "it stopped").replace(/\.$/, "")}. Read your task with ${appTool("tasks")} to see whether the repair is recorded, and declare it again only if it is not. If it ends this way twice, report it as a blocker.`
    : // i18n-exempt: served to the crewmate, never shown to a person
      `${declared}. Its answer:\n\n${facts.answer}`;
}
