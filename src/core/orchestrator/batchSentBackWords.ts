import { appTool } from "../axi/appToolWords";
import { approvalOwner, type MergeIssuer, NEW_MERGE_OFFER } from "./mergeIssuerWords";

/** The words a sent-back change's crewmate reads that a spec or another owner names. */
export const BATCH_SENT_BACK_WORDS = {
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  opening: "was sent back from its batch of approved changes",
  neverRan: (names: readonly string[]) =>
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    `The batch's checks that never ran to an end on it, cancelled, skipped or unfinished: ${names.join(", ")}.`,
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  once: "This change has been sent back once, this time: no earlier send-back is on its record.",
  get reproof() {
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    return `Run at the repaired version the checks your project's rules name for a change sent back from its batch, and the checks that never ran on it, and let them finish before you declare the repair with ${appTool("check_change")} conflictRepair or put up a new merge card for it: a repair declared with impact none rejoins the next batch with no card, and a batch can be the first place many of a project's tests run, so a repair that re-proves only the failure named can be sent back again.`;
  },
  past: (tip: string, issuer: MergeIssuer) =>
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    `${approvalOwner(issuer, true)} merge approval is kept and already covers a newer version, ${tip}, which the batch never carried. Until you answer this send-back, the host wakes you for this change's runs and checks instead of letting it rest in line. If ${tip} still needs a repair, push it and declare it with ${appTool("check_change")} conflictRepair from ${tip}. If ${tip} already repairs it, let the checks above finish at ${tip}, then declare conflictRepair from ${tip} to ${tip} with impact none: that puts it back in line with no new card.`,
  get outside() {
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    return `This change is a contributor's pull request, so its author repairs it, never you on their branch. Read the failed checks and name what in their code fails, then draft a reply asking them for changes, following the project's own method for outside pull requests, and show it on a card: it goes to their pull request only on the captain's click. Their next version needs a new review with ${appTool("check_change")} pull and a new merge card.`;
  },
  get projectBranch() {
    // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
    return `This change is a pull request on a branch of the captain's or a teammate's in this project: never rebase or force-push it. Read the failed checks and name what in its code fails, then ask on a card who fixes it, you on that branch or its owner, saying what fails and what the fix would be. Push a fix to that branch only on the captain's choice, as an ordinary commit. Its next version needs a new review with ${appTool("check_change")} pull and a new merge card.`;
  },
} as const;

/**
 * What a review's crewmate hears when the kept merge of a pull request on a branch of the
 * project stops on a clash or a newer push (`kept-merge-stopped`): that branch is its owner's.
 */
export function projectBranchStopped(facts: {
  exactOffer?: true;
  issuer?: MergeIssuer;
  head: string;
  text: string;
}): string {
  const declare =
    facts.exactOffer || facts.issuer === "direction"
      ? // i18n-exempt: served to a crewmate, never shown to a person
        `push. ${NEW_MERGE_OFFER}`
      : // i18n-exempt: served to a crewmate, never shown to a person
        `push and declare that update with ${appTool("check_change")} conflictRepair from ${facts.head}, impact none, which keeps ${approvalOwner(facts.issuer)} approval.`;
  // i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
  return `[fm-op] ${approvalOwner(facts.issuer, true)} kept merge of the pull request you review stopped at ${facts.head}. Its branch is the captain's or a teammate's in this project: never rebase or force-push it. Where it conflicts with, or is behind, the branch work goes into, merge that branch into it with an ordinary merge commit that only brings it up to date, ${declare} Where its owner pushed past the approved version, that newer version needs a new review with ${appTool("check_change")} pull and a new merge card. The host's words: ${facts.text}`;
}
