import { savedUseOn } from "@shared/accountUseOn";
import { type AccountBudget, accountBudgetSchema } from "@shared/budget";
import { takesBudget } from "@shared/budgetProviders";
import { isCustomApiProvider } from "@shared/customApi";
import { allowanceProviderOf, CREDITS_SWITCH_PROVIDERS } from "@shared/quota";
import type { AccountRows } from "./accountRecord";
import type { AccountVaultCutOffs } from "./accountVaultCutOffs";
import { holdUnderBudget } from "./cutOffChanges";

/** What the settings ask of the vault they live in. */
export type AccountVaultSettingsHost = {
  /** A new budget may keep or end the hold the last one set. */
  readonly cutOffs: Pick<AccountVaultCutOffs, "cutOff" | "keepCutOff" | "clearCutOff">;
  customAllowanceReader(accountId: string): string | undefined;
};

/** What a person sets on one account in Settings, kept on its row by the AccountVault. */
export class AccountVaultSettings {
  constructor(
    private readonly rows: AccountRows,
    private readonly host: AccountVaultSettingsHost,
  ) {}

  /**
   * Keep going on credits, on or off (docs/quota.md): only an account whose
   * provider offers the switch (`CREDITS_SWITCH_PROVIDERS`) takes it.
   */
  setKeepGoingOnCredits(accountId: string, on: boolean): void {
    const account = this.rows.requireRow(accountId);
    const quotaId = allowanceProviderOf(account.providerId);
    if (on && (!quotaId || !CREDITS_SWITCH_PROVIDERS.includes(quotaId))) {
      throw new Error("This account cannot keep going on credits.");
    }
    if (on) account.keepGoingOnCredits = true;
    else {
      delete account.keepGoingOnCredits;
      delete account.servedOnCredits;
    }
    this.rows.save();
  }

  keepsGoingOnCredits(accountId: string): boolean {
    return this.rows.get(accountId)?.keepGoingOnCredits === true;
  }

  /**
   * The account's allowance reader, saved or removed by the person's Save
   * or Remove in Settings (docs/quota.md, "An allowance reader"): only a
   * Claude account takes one.
   */
  setAllowanceReader(accountId: string, command: string | undefined): void {
    const account = this.rows.requireRow(accountId);
    if (command !== undefined && allowanceProviderOf(account.providerId) !== "claude") {
      throw new Error("Only a Claude account takes an allowance reader.");
    }
    if (command !== undefined) account.allowanceReader = command;
    else delete account.allowanceReader;
    this.rows.save();
  }

  /**
   * The account's allowance reader, if the person saved one: a Claude
   * account's on its registry row, a custom connection's with its token
   * command in its private record (docs/custom-api.md, "An allowance reader").
   */
  allowanceReader(accountId: string): string | undefined {
    const account = this.rows.get(accountId);
    if (!account) return undefined;
    if (isCustomApiProvider(account.providerId)) return this.host.customAllowanceReader(accountId);
    return account.allowanceReader;
  }

  /**
   * The person's Save or Remove of an account's spending budget
   * (docs/quota.md, "A spending budget"): only an account billed by use with
   * no allowance Infinitary reads takes one (`takesBudget`).
   */
  setBudget(accountId: string, budget: AccountBudget | undefined): void {
    const account = this.rows.requireRow(accountId);
    if (budget !== undefined && !takesBudget(account.providerId)) {
      throw new Error("Only an account billed by use takes a spending budget.");
    }
    const before = this.budget(accountId);
    if (budget !== undefined) account.budget = accountBudgetSchema.parse(budget);
    else delete account.budget;
    this.rows.save();
    const hold = this.host.cutOffs.cutOff(accountId) && account.cutOff;
    const next = hold && holdUnderBudget(hold, before, account.budget, this.rows.now());
    if (next) this.host.cutOffs.keepCutOff(account, next);
    else if (hold) this.host.cutOffs.clearCutOff(accountId);
  }

  /** The account's spending budget, when one is saved and still reads as one. */
  budget(accountId: string): AccountBudget | undefined {
    const account = this.rows.row(accountId);
    if (!account?.budget || !this.rows.get(accountId)) return undefined;
    const read = accountBudgetSchema.safeParse(account.budget);
    return read.success ? read.data : undefined;
  }

  /**
   * Use saved resets on their own, on or off (docs/quota.md "Saved resets
   * on their own"): only a Codex account takes it.
   */
  setUseSavedResets(accountId: string, on: boolean): void {
    const account = this.rows.requireRow(accountId);
    if (on && allowanceProviderOf(account.providerId) !== "codex") {
      throw new Error("Only a Codex account can use saved resets on its own.");
    }
    if (on) account.useSavedResets = true;
    else delete account.useSavedResets;
    this.rows.save();
  }

  /** Whether the account's Use saved resets on their own switch is on. */
  usesSavedResets(accountId: string): boolean {
    return this.rows.get(accountId)?.useSavedResets === true;
  }

  /**
   * Use on (`src/shared/accountUseOn.ts`): null puts the account on All
   * projects, a list limits it to those projects.
   */
  setUseOn(accountId: string, projects: readonly string[] | null): void {
    const account = this.rows.requireRow(accountId);
    const useOn = savedUseOn(projects);
    if (useOn) account.useOn = useOn;
    else delete account.useOn;
    this.rows.save();
  }

  allowNewProject(accountId: string, projectId: string): void {
    const account = this.rows.requireRow(accountId);
    if (account.useOn && !account.useOn.includes(projectId)) {
      this.setUseOn(accountId, [...account.useOn, projectId]);
    }
  }

  /** The account's Use on list; undefined is All projects. */
  limitedToSync(accountId: string): readonly string[] | undefined {
    return this.rows.get(accountId)?.useOn;
  }

  /** The saved-reset attempt Codex has not answered clearly yet, if any. */
  savedResetAttempt(accountId: string): { key: string; creditId?: string } | undefined {
    const attempt = this.rows.get(accountId)?.savedResetAttempt;
    return attempt ? { ...attempt } : undefined;
  }

  setSavedResetAttempt(
    accountId: string,
    attempt: { key: string; creditId?: string } | undefined,
  ): void {
    const account = this.rows.requireRow(accountId);
    if (attempt) account.savedResetAttempt = { ...attempt };
    else delete account.savedResetAttempt;
    this.rows.save();
  }
}
