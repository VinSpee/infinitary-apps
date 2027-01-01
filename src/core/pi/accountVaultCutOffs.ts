import { type CutOff, spentHoldOver } from "@shared/authFailure";
import { isClientIssueReason } from "@shared/claudeClient";
import type { QuotaCreditsView } from "@shared/quota";
import {
  type CredentialHealth,
  type CredentialStamp,
  CUT_OFF_REFUSED,
  CUT_OFF_SIGNED_OUT,
} from "../accounts/credentialHealth";
import {
  type AccountCutOff,
  type AccountRecord,
  type AccountRows,
  CUT_OFF_RANK,
  type HoldSeen,
} from "./accountRecord";
import { newCutOff, settledCutOff, withCredits, withGateway } from "./cutOffChanges";
import type { ModelHoldBook } from "./modelHolds";
import type { ProviderSpendingLimits } from "./providerSpendingLimits";

/** What the cut-offs read and ask of the vault they live in, each a closure over it. */
export type AccountVaultCutOffsHost = {
  readonly modelHolds: ModelHoldBook;
  readonly spendingLimits: ProviderSpendingLimits;
  keepsGoingOnCredits(accountId: string): boolean;
  /** Re-derive the account's synchronous status from its last read. */
  reproject(accountId: string): void;
  health(accountId: string, options: { refresh: boolean }): Promise<unknown>;
  /** The account's next health read asks its backend again. */
  forgetHealthRead(accountId: string): void;
};

/**
 * The AccountVault's typed cut-offs (docs/quota.md, "Typed cut-offs"): what an
 * account was refused, what its provider's answers and readings say since, and
 * who hears either change. The vault keeps the rows this edits.
 */
export class AccountVaultCutOffs {
  /** Who hears a cut-off recorded or cleared, or a pause (`onCutOffChange`). */
  private readonly cutOffListeners = new Set<(accountId: string) => void>();
  private readonly loginListeners = new Set<(accountId: string) => void>();
  /** `acceptedMark`'s counts, in memory: a restart starts every account at zero. */
  private readonly acceptedMarks = new Map<string, number>();

  constructor(
    private readonly rows: AccountRows,
    private readonly host: AccountVaultCutOffsHost,
  ) {}

  /**
   * Record a typed cut-off a session observed on this account (crew
   * transport, the seat): a durable fact that survives a restart and clears
   * only when a fact changes (`AccountCutOff`). `signed_out` and `refused`
   * withhold the account at once - it stays connected, since only proof
   * shows "sign in again" (docs/quota.md), but it serves no model. A spent
   * allowance withholds nothing here: the quota reading carries it until
   * its reset; one that names a model is held on that model alone. One with
   * no known reset, or a reset already past, has nothing to clear it, but
   * a read of the key ends a provider's limit (`ProviderSpendingLimits.end`).
   */
  noteCutOff(accountId: string, cutOff: CutOff, seen?: HoldSeen): void {
    const account = this.rows.row(accountId);
    if (!account || !this.rows.get(accountId)) return;
    const now = this.rows.now();
    // The provider refused the allowance again, with or without a reset:
    // what the captain tried is answered.
    if (cutOff.class === "no_headroom" && account.goesByAnswers) {
      delete account.goesByAnswers;
      this.rows.save();
    }
    if (cutOff.class === "no_headroom") this.forgetServedOnCredits(account);
    if (cutOff.class === "no_headroom" && spentHoldOver(cutOff, now)) return;
    if (cutOff.class === "no_headroom" && cutOff.model && cutOff.resetsAt !== undefined) {
      this.host.modelHolds.hold(accountId, cutOff.model, {
        ...seen,
        resetsAt: cutOff.resetsAt,
        ...(cutOff.limit !== undefined ? { limit: cutOff.limit } : {}),
      });
      return;
    }
    // A cut-off with a looser way back never replaces a stricter one that
    // stands: a refusal outlives a later lost sign-in or spent allowance
    // (a turn already in flight settling after it), or a clock or a routine
    // rewrite would clear it.
    const standing = this.cutOff(accountId);
    if (standing && CUT_OFF_RANK[cutOff.class] < CUT_OFF_RANK[standing.class]) return;
    // A provider's own refusal never moves or renames the hold a budget set:
    // that hold ends where the budget's period does.
    if (standing?.budget && cutOff.class === "no_headroom" && !cutOff.budget) return;
    const both = cutOff.class === "no_headroom" && standing?.class === "no_headroom";
    if (both && this.host.spendingLimits.settles(accountId, standing, cutOff)) return;
    // The same cut-off seen again is the fact that already stands.
    if (standing?.class === cutOff.class) {
      if (standing.gateway) this.setGatewayRefusal(account, cutOff.gateway);
      else if (account.cutOff) this.keepCutOff(account, withCredits(account.cutOff, cutOff));
      return;
    }
    account.cutOff = newCutOff(cutOff, seen, now);
    this.rows.save();
    this.host.reproject(accountId);
    this.cutOffChanged(accountId);
    void this.host.health(accountId, { refresh: true }).catch(() => undefined);
  }

  /**
   * Hear every cut-off recorded or cleared, and every pause and its end,
   * on any account, once the fact is saved and after the caller's own work: crew delivery re-reads
   * serveability at once rather than at the next tick. Returns the
   * unsubscription.
   */
  onCutOffChange(listener: (accountId: string) => void): () => void {
    this.cutOffListeners.add(listener);
    return () => this.cutOffListeners.delete(listener);
  }

  /**
   * Hear an account's store name a different login than it last did (a
   * person switched the machine's Claude login, say): every reading taken
   * under the old login is no longer this account's. Returns the
   * unsubscription.
   */
  onLoginChange(listener: (accountId: string) => void): () => void {
    this.loginListeners.add(listener);
    return () => this.loginListeners.delete(listener);
  }

  /**
   * A standing spent allowance holds the whole account, whatever its
   * reading says (`AccountPool.heldSpent`), as a computer that runs work's
   * row holds its own: both are chosen by one rule.
   */
  heldSpent(accountId: string): boolean {
    return this.cutOff(accountId)?.class === "no_headroom";
  }

  /** The models of the account a spent allowance holds now (`AccountPool.heldModels`). */
  heldModels(accountId: string): string[] {
    return this.host.modelHolds.standing(accountId).map((hold) => hold.model);
  }

  cutOff(accountId: string): AccountCutOff | undefined {
    const account = this.rows.row(accountId);
    const standing = account?.cutOff;
    if (!account || !standing) return undefined;
    if (standing.class === "no_headroom" && spentHoldOver(standing, this.rows.now())) {
      this.clearCutOff(accountId);
      return undefined;
    }
    return { ...standing, stamp: { ...standing.stamp } };
  }

  /**
   * A fresh allowance reading showed this much left. A spent allowance that
   * was observed against a lower reading ends: credits were added, or the
   * vendor reset the allowance, before the reset it named. A reading lower
   * than the one observed, or the first one for a hold observed before any,
   * is the sensor catching up with the refusal, so the hold keeps it. It
   * says nothing of a limit set at the provider. Answers whether a hold ended.
   */
  noteReading(accountId: string, leftPercent: number): boolean {
    if (leftPercent > 0) this.forgetServedOnCredits(this.rows.row(accountId));
    const standing = this.cutOff(accountId);
    if (standing?.class !== "no_headroom" || standing.spendingLimit) return false;
    if (standing.leftPercent === undefined || leftPercent < standing.leftPercent) {
      const account = this.rows.row(accountId);
      if (account?.cutOff) {
        account.cutOff = { ...account.cutOff, leftPercent };
        this.rows.save();
      }
      return false;
    }
    if (leftPercent === standing.leftPercent) return false;
    this.clearCutOff(accountId);
    return true;
  }

  /**
   * The provider accepted this account's login again: a good allowance
   * reading, or a turn that succeeded on it. A sign-out was waiting on a
   * rewrite a still-live login never makes, so this is what lets work resume.
   * A refusal is not a credential problem and stays. A reading is asked of
   * Anthropic itself, so it says nothing of the address a 401 came back
   * from: that refusal stays, now known to be the address's own. Answers
   * whether a sign-out ended.
   */
  noteAccepted(accountId: string, by: "turn" | "reading" = "turn"): boolean {
    this.acceptedMarks.set(accountId, this.acceptedMark(accountId) + 1);
    const standing = this.cutOff(accountId);
    if (standing?.class !== "signed_out") return false;
    if (by === "reading" && standing.gateway) {
      const account = this.rows.requireRow(accountId);
      this.setGatewayRefusal(account, { ...standing.gateway, accepted: true });
      return false;
    }
    this.clearCutOff(accountId);
    return true;
  }

  /**
   * The provider refused the account's login on a reading asked of it
   * directly, after a renewal: a 401 that came back from an address was its
   * own, so the way back is a sign-in like any other.
   */
  noteRejected(accountId: string): void {
    const account = this.rows.row(accountId);
    if (account?.cutOff?.gateway) this.setGatewayRefusal(account, undefined);
  }

  /** Keep what is now known of the address a standing refusal came back from, and say so when it changed. */
  private setGatewayRefusal(account: AccountRecord, next: AccountCutOff["gateway"]): void {
    if (account.cutOff && this.keepCutOff(account, withGateway(account.cutOff, next)))
      this.cutOffChanged(account.id);
  }

  /**
   * How many times this run the provider accepted the account's login
   * (`noteAccepted`): a turn served on it, a good allowance reading or its
   * Sign in. The quota sensor holds a rejected Claude sign-in until this
   * moves, among other facts (docs/quota.md, "A rejected sign-in is held").
   */
  acceptedMark(accountId: string): number {
    return this.acceptedMarks.get(accountId) ?? 0;
  }

  /**
   * The captain's "Try Claude again": a refusal, Claude's own or an
   * address's, clears on their word, and the next turn is the attempt; the
   * next read sees a key added to the settings. Answers whether one stood.
   */
  tryAgain(accountId: string): boolean {
    const standing = this.cutOff(accountId);
    if (standing?.class !== "refused" && !standing?.gateway) return false;
    this.host.forgetHealthRead(accountId);
    this.clearCutOff(accountId);
    return true;
  }

  /**
   * The captain's Try again on a spent allowance a recheck saw unchanged:
   * the hold ends on their word, the account goes by its provider's
   * answers rather than its reading (`goesByAnswers`), and the next turn is
   * the attempt. A refusal of it is held again, as any other. A hold their
   * own spending budget set stands: no provider would refuse the attempt, so
   * nothing would stop the spending again.
   */
  tryPastSpent(accountId: string): void {
    const account = this.rows.row(accountId);
    if (!account || !this.rows.get(accountId) || this.cutOff(accountId)?.budget) return;
    if (!account.goesByAnswers) {
      account.goesByAnswers = true;
      this.rows.save();
    }
    this.host.modelHolds.end(accountId);
    if (this.cutOff(accountId)?.class === "no_headroom") this.clearCutOff(accountId);
  }

  /** Whether the account goes by its provider's answers past its reading (`tryPastSpent`). */
  goesByAnswers(accountId: string): boolean {
    return this.rows.row(accountId)?.goesByAnswers === true;
  }

  /**
   * Whether the switch lets the account serve past its allowance now: it is
   * on, and no refusal the provider gave is held as a spent allowance - a
   * refusal with the switch on is credits not answering, until a top-up,
   * the reset or, where only another try tells, the captain's press ends the
   * hold (`noteCreditsAvailable`).
   */
  servesOnCredits(accountId: string): boolean {
    return (
      this.host.keepsGoingOnCredits(accountId) && this.cutOff(accountId)?.class !== "no_headroom"
    );
  }

  /**
   * Credits answer again on an account that keeps going on them (a top-up,
   * say): a spent allowance held after a real refusal ends now, before its
   * reset. Answers whether a hold ended.
   */
  noteCreditsAvailable(accountId: string): boolean {
    if (!this.host.keepsGoingOnCredits(accountId)) return false;
    if (this.cutOff(accountId)?.class !== "no_headroom") return false;
    this.clearCutOff(accountId);
    return true;
  }

  /**
   * What the provider's answers say of the credits past the allowance, for
   * a provider whose reading never names them (`LEARNED_CREDITS_PROVIDERS`):
   * the refusal that holds the account now, or a paid request served past
   * the spent allowance. Undefined is unknown, which it is again once the
   * hold ends.
   */
  learnedCredits(accountId: string): QuotaCreditsView | undefined {
    const standing = this.cutOff(accountId);
    if (standing?.class === "no_headroom")
      return standing.creditsState ? { state: standing.creditsState } : undefined;
    const account = this.rows.row(accountId);
    return account?.keepGoingOnCredits && account.servedOnCredits
      ? { state: "available", inUse: true }
      : undefined;
  }

  /**
   * The provider served a paid request past the spent allowance while the
   * switch is on and no refusal is held. Answers whether that is news.
   */
  noteServedOnCredits(accountId: string): boolean {
    const account = this.rows.row(accountId);
    if (!account || account.servedOnCredits || !this.servesOnCredits(accountId)) return false;
    account.servedOnCredits = true;
    this.rows.save();
    return true;
  }

  private forgetServedOnCredits(account: AccountRecord | undefined): void {
    if (!account?.servedOnCredits) return;
    delete account.servedOnCredits;
    this.rows.save();
  }

  /**
   * Clear a cut-off a fresh read shows a changed fact for, and adopt the
   * stamp parts its note could not see.
   */
  settleCutOff(accountId: string, stamp: CredentialStamp | undefined): void {
    const account = this.rows.row(accountId);
    if (!account?.cutOff || !this.cutOff(accountId)) return;
    const settled = settledCutOff(account.cutOff, stamp ?? {});
    if (settled) this.keepCutOff(account, settled);
    else this.clearCutOff(accountId);
  }

  /** Save what a standing cut-off became, and answer whether it changed. */
  keepCutOff(account: AccountRecord, next: AccountCutOff): boolean {
    if (next === account.cutOff) return false;
    account.cutOff = next;
    this.rows.save();
    return true;
  }

  /**
   * Keep the login a fresh read saw. The first one seen is adopted; an
   * unreadable one is no change. A different one is a changed login: what
   * stood on the old login (any cut-off) ends, and every listener hears it.
   * Answers whether the login changed.
   */
  noteLogin(accountId: string, login: string | undefined): boolean {
    const account = this.rows.row(accountId);
    if (!account || login === undefined || account.login === login) return false;
    const changed = account.login !== undefined;
    account.login = login;
    // The new login's reading is its own: nothing tried on the old one stands.
    if (changed) {
      delete account.goesByAnswers;
      delete account.servedOnCredits;
      delete account.quotaWait;
    }
    this.rows.save();
    if (!changed) return false;
    // A budget is the account's, whichever login serves it.
    if (!this.cutOff(accountId)?.budget) this.clearCutOff(accountId);
    this.host.modelHolds.end(accountId);
    for (const listener of this.loginListeners) queueMicrotask(() => listener(accountId));
    return true;
  }

  clearCutOff(accountId: string): void {
    const account = this.rows.row(accountId);
    if (!account?.cutOff) return;
    delete account.cutOff;
    this.rows.save();
    this.host.reproject(accountId);
    this.cutOffChanged(accountId);
  }

  cutOffChanged(accountId: string): void {
    for (const listener of this.cutOffListeners) queueMicrotask(() => listener(accountId));
  }

  withholdingReason(accountId: string): string | undefined {
    const standing = this.cutOff(accountId);
    if (standing?.class === "refused") return CUT_OFF_REFUSED;
    if (standing?.class === "signed_out") return CUT_OFF_SIGNED_OUT;
    return undefined;
  }

  /**
   * The backend's health with a withholding cut-off laid over it. Proof of
   * a sign-out still reads as one, and a missing client keeps its own
   * sentence: both already withhold, and each says more than the cut-off.
   */
  withCutOff(accountId: string, health: CredentialHealth): CredentialHealth {
    const standing = this.cutOff(accountId);
    if (!standing || standing.class === "no_headroom") return health;
    if (health.state === "unsigned" || health.state === "needs_reauth") return health;
    if (isClientIssueReason(health.reason)) return health;
    const { detail: _detail, ...rest } = health;
    return {
      ...rest,
      state: "degraded",
      reason: standing.class === "refused" ? CUT_OFF_REFUSED : CUT_OFF_SIGNED_OUT,
    };
  }
}
