import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { isCustomApiProvider } from "@shared/customApi";
import type { ReasoningCapabilities } from "@shared/modelSlots";
import { BEDROCK_PROVIDER_ID, backendForProvider, isProviderOff } from "@shared/providers";
import type { AccountRef, AccountStatus } from "../accounts/accountBackend";
import { servesModels } from "../accounts/credentialHealth";
import type { AccountRecord } from "./accountRecord";
import type { AccountVaultOptions } from "./accountVaultOptions";
import { modelLookup } from "./modelRuntime";
import type { PiAccountBackend } from "./piAccountBackend";
import { piReasoningCapabilities } from "./reasoning";

/** One account's share of the pool. */
export type PooledAccount = {
  accountId: string;
  accountLabel: string;
  providerId: string;
  /** `name` is the catalog's display name, where the runtime has one. */
  models: {
    provider: string;
    id: string;
    name?: string;
    reasoningCapabilities?: ReasoningCapabilities;
  }[];
};

/** What the pool reads of the vault it lives in, each a closure over it. */
export type AccountVaultModelPoolHost = {
  liveAccounts(): AccountRecord[];
  get(accountId: string): AccountRecord | undefined;
  refFor(account: AccountRecord): AccountRef;
  lastStatus(accountId: string): AccountStatus | undefined;
  withheldReason(accountId: string): string | undefined;
};

/** The AccountVault's model pool: the models each account serves, and the catalogs they come from. */
export class AccountVaultModelPool {
  constructor(
    private readonly pi: PiAccountBackend,
    private readonly options: Pick<AccountVaultOptions, "modelsForAccount" | "piModelFilter">,
    private readonly host: AccountVaultModelPoolHost,
  ) {}

  /**
   * Models the account pool can serve right now: the union over enabled
   * accounts' availability snapshots (deduplicated). Pi accounts report
   * theirs from their own runtime; a Claude account reports the models
   * its subscription serves.
   */
  availableModels(): { provider: string; id: string }[] {
    const seen = new Set<string>();
    const models: { provider: string; id: string }[] = [];
    for (const account of this.availableModelsByAccount()) {
      for (const model of account.models) {
        const key = `${model.provider}/${model.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        models.push(model);
      }
    }
    return models;
  }

  /**
   * Whether the pool above is read: every enabled account has said what it
   * serves - a Pi runtime that settled, another client's status - so an
   * empty pool is known empty, not yet unread.
   */
  poolRead(): boolean {
    return this.host
      .liveAccounts()
      .every(
        (account) =>
          !account.enabled ||
          (backendForProvider(account.providerId) === "pi"
            ? this.pi.settledRuntime(account.id) !== undefined
            : this.host.lastStatus(account.id) !== undefined),
      );
  }

  /**
   * The same pool, still attributed to the account that serves it. The union
   * above loses that. Slots are keyed by offering (provider/model), not
   * account; this attributed form is how Settings lists who can serve a
   * model and how seeding sees the live pool.
   */
  availableModelsByAccount(): PooledAccount[] {
    const rows: PooledAccount[] = [];
    for (const account of this.host.liveAccounts()) {
      if (!account.enabled) continue;
      if (account.providerId === BEDROCK_PROVIDER_ID && this.host.withheldReason(account.id))
        continue;
      const models: PooledAccount["models"] = [];
      if (backendForProvider(account.providerId) !== "pi") {
        // A connected credential still serves nothing when the machine has
        // no client to run it (F14), or while a cut-off stands on it: the
        // account stays, its models do not.
        const status = this.host.lastStatus(account.id);
        if (!status || !servesModels(status)) continue;
        models.push(
          ...(this.options.modelsForAccount?.({
            accountId: account.id,
            providerId: account.providerId,
          }) ?? []),
        );
      } else {
        const runtime = this.pi.settledRuntime(account.id);
        if (!runtime) continue;
        const filter = this.options.piModelFilter?.(account.id);
        const defOf = modelLookup(runtime);
        for (const model of runtime.getAvailableSnapshot()) {
          if (model.provider === "anthropic" || isProviderOff(model.provider)) continue;
          if (
            isCustomApiProvider(account.providerId) &&
            (model.provider !== account.providerId || !this.pi.custom.checked(account.id, model.id))
          )
            continue;
          // The account's own list narrows only its own provider's models;
          // a models.json provider every runtime reads is the user's list.
          if (filter && model.provider === account.providerId && !filter.has(model.id)) continue;
          models.push({
            provider: model.provider,
            id: model.id,
            name: model.name,
            reasoningCapabilities: piReasoningCapabilities(defOf(model.provider, model.id)),
          });
        }
      }
      rows.push({
        accountId: account.id,
        accountLabel: account.label,
        providerId: account.providerId,
        models,
      });
    }
    return rows;
  }

  /**
   * The models a client-served account lists, whatever withholds it now
   * (`AccountVaultOptions.modelsForAccount`): what a withheld account would
   * serve, which routing names when it says why a task took a lower level.
   */
  listedModels(account: { id: string; providerId: string }): { provider: string; id: string }[] {
    if (backendForProvider(account.providerId) === "pi") return [];
    return (
      this.options.modelsForAccount?.({ accountId: account.id, providerId: account.providerId }) ??
      []
    );
  }

  /**
   * What a Pi account's runtime serves of its own provider, before any
   * account-list filter: the ids the filter's safety rail checks an answer
   * against. Undefined while the runtime is still being created.
   */
  piCatalogIds(accountId: string): string[] | undefined {
    const account = this.host.get(accountId);
    if (!account || backendForProvider(account.providerId) !== "pi") return undefined;
    const runtime = this.pi.settledRuntime(accountId);
    if (!runtime) return undefined;
    return runtime
      .getAvailableSnapshot()
      .filter((model) => model.provider === account.providerId)
      .map((model) => model.id);
  }

  /**
   * When the catalog a Pi account's runtime serves of its provider was
   * published (`PiAccountBackend.catalogDate`); undefined for any other
   * account, or when no date is known.
   */
  piCatalogDate(accountId: string): Promise<number | undefined> {
    const account = this.host.get(accountId);
    if (!account || backendForProvider(account.providerId) !== "pi") {
      return Promise.resolve(undefined);
    }
    return this.pi.catalogDate(this.host.refFor(account));
  }

  /**
   * The settled runtimes of enabled Pi accounts. The live pi.dev catalog
   * overlay lands per account (Pi only fetches it for a provider it holds a
   * credential for), so the provider-wide catalog is assembled from these
   * alongside the base runtime - see PiAuthService.catalogModels.
   */
  piModelRuntimes(): ModelRuntime[] {
    const runtimes: ModelRuntime[] = [];
    for (const account of this.host.liveAccounts()) {
      if (!account.enabled) continue;
      if (backendForProvider(account.providerId) !== "pi") continue;
      const runtime = this.pi.settledRuntime(account.id);
      if (runtime) runtimes.push(runtime);
    }
    return runtimes;
  }

  /**
   * Asks pi.dev again for every enabled Pi account's catalog
   * (`PiAccountBackend.refreshCatalog`), so a model its provider published
   * since the runtime was created can land. Resolves once each has settled.
   */
  refreshPiCatalogs(): Promise<void> {
    return Promise.all(
      this.host
        .liveAccounts()
        .filter((account) => account.enabled && backendForProvider(account.providerId) === "pi")
        .map((account) =>
          this.pi.refreshCatalog({ accountId: account.id, providerId: account.providerId }),
        ),
    ).then(() => undefined);
  }
}
