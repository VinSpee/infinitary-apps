import type { MergeReview } from "@shared/mergeReview";
import { type Forge, ForgeError, isTransientForgeFailure } from "../forge";
import type { ChangeDeliveryOptions } from "./changeContext";

type Tasks = ChangeDeliveryOptions["tasks"];

/**
 * The approving review the captain chose their click to send when a reviewed
 * pull request someone else opened goes in line for the next batch (docs/forge.md, "An outside
 * pull request in a batch"), so its author sees the approval at once while
 * the change waits for its batch. It is marked on the merge review before it
 * goes out and never sent again at that version, whatever came back; a failed
 * one holds nothing, since the click's own approval is what the batch reads.
 */
export async function approveOnce(
  tasks: Tasks,
  taskId: string,
  review: MergeReview,
  forge: Forge,
  head: string,
  now: () => number,
): Promise<void> {
  const stored = tasks.get(taskId)?.delivery?.mergeReviews?.find((item) => item.id === review.id);
  if (!forge.approveChange || stored?.approval?.head === head) return;
  markApproval(tasks, taskId, review.id, { head, at: now() });
  try {
    await forge.approveChange(review.number, head);
    markApproval(tasks, taskId, review.id, { head, at: now(), outcome: "sent" });
  } catch (caught) {
    // A busy host or a dropped answer after the request left may have approved it: unknown, never sent again.
    const sent =
      !(caught instanceof ForgeError && caught.beforeSend) && isTransientForgeFailure(caught);
    markApproval(tasks, taskId, review.id, {
      head,
      at: now(),
      outcome: sent ? "unknown" : "failed",
    });
    console.warn(
      `[merge] approving #${review.number}: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }
}

function markApproval(
  tasks: Tasks,
  taskId: string,
  reviewId: string,
  approval: NonNullable<MergeReview["approval"]>,
): void {
  const reviews = tasks.get(taskId)?.delivery?.mergeReviews;
  if (!reviews) return;
  tasks.delivery.recordPermissionRecords(taskId, {
    mergeReviews: reviews.map((item) => (item.id === reviewId ? { ...item, approval } : item)),
  });
}
