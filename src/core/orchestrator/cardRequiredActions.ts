import type { Card } from "@shared/cards";
import { decidedCardWidth } from "../pi/cardWidth";
import type { CardEvidence } from "./cardEvidence";
import type { CardServiceHost } from "./cardStackTypes";
import { requiredActionCard, requiredActionProvenance } from "./requiredActionCard";

/** A plan step's captain-action card: when it shows, comes down and is redrawn (docs/required-actions.md, "A plan's steps"). */
export class CardRequiredActions {
  /**
   * Steps start_plan filed during the first mate's running turn. Their cards
   * wait for its end, so a link it makes by hand to work a step needs decides first
   * (docs/required-actions.md, "A plan's steps"). Kept in memory: after a
   * restart the gate sweep shows any that are ready.
   */
  private readonly stepsAwaitingTurnEnd = new Set<string>();

  constructor(
    private readonly host: CardServiceHost,
    private readonly cards: Map<string, Card>,
    private readonly evidence: CardEvidence,
    private readonly seams: {
      reviseBody: (id: string, body: string) => void;
      takeDown: (id: string, resolution: string) => void;
      placed: (card: Card) => void;
      scheduleBroadcast: () => void;
    },
  ) {}

  /** Steps the first mate's start_plan filed wait for its turn's end. */
  holdForTurn(taskIds: string[]): void {
    for (const taskId of taskIds) this.stepsAwaitingTurnEnd.add(taskId);
  }

  /** The first mate's turn ended: each step it held is shown. */
  presentHeld(): void {
    const steps = [...this.stepsAwaitingTurnEnd];
    this.stepsAwaitingTurnEnd.clear();
    for (const taskId of steps) this.presentRequiredAction(taskId);
  }

  /**
   * A shown step's card names the work waiting on it, and a plan's later
   * parts are filed after its card went up (docs/required-actions.md, "A
   * plan's steps"), so each sweep redraws the body once that work changes.
   * Only the body moves: its thread, title and choices stay.
   */
  refreshRequiredActionWaiters(taskId: string): void {
    const action = this.host.tasks.get(taskId)?.delivery?.captainAction;
    const shown = action ? this.cards.get(action.cardId) : undefined;
    if (!action || !shown || action.presentedGeneration !== action.generation) return;
    const next = requiredActionCard(
      taskId,
      action,
      shown.createdAt,
      requiredActionProvenance(this.host.tasks, this.host.cardStore),
    );
    this.seams.reviseBody(shown.id, next.body);
  }

  /**
   * A shown step whose card went up before the first mate linked the work it
   * needs comes down until that work is done; the sweep shows it again then
   * (docs/required-actions.md, "A plan's steps").
   */
  holdRequiredAction(taskId: string): void {
    const action = this.host.tasks.get(taskId)?.delivery?.captainAction;
    if (!action) return;
    const shown = this.cards.has(action.cardId);
    // A wait recorded after Not now ends the deferral, as a tag or event wait
    // already does as it is set, so a link brings the card back too
    // (docs/required-actions.md, "A step's way back"). A Run in Terminal still
    // out keeps its deferral: only its result ends it (`dropTerminalRun`).
    if (!shown && (action.state !== "deferred" || action.opened)) return;
    // A terminal inside the card keeps it up until its command ends (docs/terminals.md).
    if (shown && action.opened?.here) return;
    if (this.host.tasks.delivery.captainActionReady(taskId)) return;
    this.host.tasks.delivery.deferCaptainAction(taskId, { state: "blocked" });
    if (shown) this.seams.takeDown(action.cardId, "waiting-on-work-it-needs");
  }

  /**
   * The first mate takes a step's card down only onto a wait that brings it
   * back (docs/required-actions.md, "A step's way back"): with none holding,
   * nothing would ever show it again, so the close is refused naming what
   * passes. With one, the step waits as blocked, so the sweep shows the same
   * card once the wait clears. The captain's Not now and Decline never come here.
   */
  firstmateCloseRefusal(card: { id: string; taskId?: string }): string | undefined {
    const row = card.taskId ? this.host.tasks.get(card.taskId) : undefined;
    const action = row?.delivery?.captainAction;
    if (!row || row.status !== "open" || action?.cardId !== card.id) return undefined;
    if (!this.host.tasks.delivery.captainActionReady(row.id)) return undefined;
    // i18n-exempt: a refusal served only to the first mate's model
    return `Card "${card.id}" is a step the captain has not done, and no wait is set to bring it back once it goes down, so it stays up. If it must wait, record the wait first, as the step-reply guidance says: for a release, link_tasks blocks from the task whose change it needs, then update_task side_effect true with moment tag and a moment_tag from the person's words or the project's own tag names; or link_tasks blocks from the task that does or watches the work; or update_task hold with on_event. Its card then comes down by itself and comes back when the wait clears. If the step is no longer needed, use update_task drop with a reason, naming replaced_by when another task does it.`;
  }

  /** A step the first mate took down onto its wait waits as blocked, so the sweep brings it back. */
  closedByFirstmate(card: { id: string; taskId?: string }): void {
    const row = card.taskId ? this.host.tasks.get(card.taskId) : undefined;
    if (row?.delivery?.captainAction?.cardId !== card.id || row.status !== "open") return;
    this.host.tasks.delivery.deferCaptainAction(row.id, { state: "blocked" });
  }

  /** Presentation state and the card commit together, so a crash cannot lose its first offer. */
  presentRequiredAction(taskId: string): boolean {
    if (this.stepsAwaitingTurnEnd.has(taskId)) return false;
    if (!this.host.tasks.delivery.captainActionReady(taskId)) return false;
    const current = this.host.tasks.get(taskId)?.delivery?.captainAction;
    // Reopening an already shown generation must not erase a pending reply.
    if (
      current &&
      current.presentedGeneration === current.generation &&
      this.cards.has(current.cardId)
    )
      return true;
    this.host.tasks.atomic(
      () => {
        const action = this.host.tasks.delivery.presentCaptainAction(taskId);
        if (!action) throw new Error("The required action is no longer ready.");
        const next = requiredActionCard(
          taskId,
          action,
          this.host.now(),
          requiredActionProvenance(this.host.tasks, this.host.cardStore),
        );
        const stamped = this.evidence.stamp({
          ...next,
          width: decidedCardWidth({ body: next.body }),
        });
        this.evidence.write(stamped, { basis: "put", source: "host", cause: "put" });
        return stamped.card;
      },
      (card) => {
        this.cards.set(card.id, card);
        this.seams.placed(card);
        this.seams.scheduleBroadcast();
      },
    );
    return true;
  }
}
