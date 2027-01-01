import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AccountView } from "@shared/accounts";
import { type CutOff, isLapsedRefresh } from "@shared/authFailure";
import type { AccountBudget } from "@shared/budget";
import { CLAUDE_ACCESS_ACCOUNT_LABEL, type ClaudeAccessSource } from "@shared/claudeAccess";
import { isClientIssueReason } from "@shared/claudeClient";
import {
  type CustomApiConnectInput,
  type CustomApiInput,
  isCustomApiProvider,
} from "@shared/customApi";
import type { CustomFileConnection, CustomHomeDefinition } from "@shared/customApiFile";
import type { BackendId } from "@shared/providers";
import {
  BEDROCK_PROVIDER_ID,
  backendForProvider,
  CLAUDE_PROVIDER_ID,
  CODE_STEP_WORDS,
  githubEnterpriseHost,
  isComingSoonProvider,
  isOfferedProvider,
  isProviderOff,
} from "@shared/providers";
import type { QuotaCreditsView } from "@shared/quota";
import { cutText } from "@shared/textCut";
import {
  type AccountBackend,
  type AccountBinding,
  type AccountRef,
  type AccountStatus,
  accountViewStatusFields,
  type LogoutOutcome,
  statusFromHealth,
} from "../accounts/accountBackend";
import {
  type CredentialHealth,
  type CredentialStamp,
  isWithheldReason,
  type RenewalOutcome,
  type RenewReason,
  servesModels,
} from "../accounts/credentialHealth";
import type { AppPaths } from "../paths";
import type {
  AccountCutOff,
  AccountRecord,
  AccountRows,
  HoldSeen,
  QuotaWait,
} from "./accountRecord";
import { AccountVaultCustom } from "./accountVaultCustom";
import { AccountVaultCutOffs } from "./accountVaultCutOffs";
import { AccountVaultModelPool, type PooledAccount } from "./accountVaultModelPool";
import type { AccountVaultOptions } from "./accountVaultOptions";
import { AccountVaultSettings } from "./accountVaultSettings";
import { COPILOT_PROVIDER_ID, copilotMeterAuth } from "./copilotMeter";
import { OPENAI_VOICE_MISSES, type OpenAiVoiceMiss } from "./customApiAccounts";
import { type CustomApiSecrets, startCustomApiKeys } from "./customApiKeys";
import { shownCutOff } from "./cutOffChanges";
import { claudeLoginContext, MachineLogins } from "./machineLogins";
import { ModelHoldBook } from "./modelHolds";
import {
  activateAddedOneActive,
  migrateOneActivePins,
  pinOneActiveOnPause,
  readOneActiveMigrated,
} from "./oneActiveRegistry";
import type { OpenAiVoice } from "./openAiVoiceSocket";
import { authPathIn, enforceAuthFileMode, PiAccountBackend } from "./piAccountBackend";
import type { AuthInteractionBridge, ResolvedProviderAuth } from "./piAuth";
import { ProviderSpendingLimits } from "./providerSpendingLimits";

/**
 * The AccountVault: the one owner of the multi-account store matrix
 * (account-broker phases 1+). It generalizes decision D-5 from one
 * app-scoped auth dir to an account-keyed tree of harness-native stores:
 *
 *   userData/accounts/registry.json                  non-secret metadata only
 *   userData/accounts/<providerId>/<accountId>/      0700, one per account
 *       Pi accounts:     auth.json (0600, written by Pi only) + models.json
 *       Claude accounts: bookkeeping only - the credential is the machine's
 *                        default `claude login`, not this directory (CD-1=B)
 *
 * Infinitary owns the matrix - how many accounts exist, where each store
 * lives, isolation, and which run sees which. The harness owns each store's
 * contents (Pi's login()/getAuth refresh; Claude's own client). Infinitary code
 * never reads, parses, or forwards a token; removing an account deletes its
 * directory and structurally cannot touch a sibling. The vault is the sole
 * account-to-store mapper, so least exposure at spawn is enforced in one
 * place: a session bound to account A is handed exactly A's store.
 *
 * Which harness owns a store is the backend's business, not the vault's
 * (account-broker phase 7): the vault holds a backend per id and delegates
 * login, logout, health, renew, status and binding. Adding a subscription
 * that needs its own first-party client is a registration, not a change here.
 */

const REGISTRY_VERSION = 1;

/**
 * How long a status read stays good. Long enough that a polling tab does not
 * respawn a client every tick, short enough that a store which lost its
 * credential surfaces within one poll cycle.
 */
const STATUS_TTL_MS = 30_000;

export type { AccountCutOff, AccountRecord, HoldSeen, QuotaWait } from "./accountRecord";

import { withReadableCutOff } from "./accountRecord";

type Registry = {
  version: number;
  accounts: AccountRecord[];
  /** Per-provider pin: wins while healthy; nearly spent, crew work may leave it (`healthierThanPin`). */
  pins: Record<string, string>;
  /** One-active providers whose pre-update accounts ran the one-time active-pin migration. */
  oneActiveMigrated?: string[];
};

export type { AccountVaultOptions } from "./accountVaultOptions";
export type { AccountBinding, AccountStatus };

export class AccountVault {
  private registry: Registry;
  private readonly backends = new Map<BackendId, AccountBackend>();
  /** Last-known status per account, for synchronous selection-time reads. */
  private readonly lastStatus = new Map<string, AccountStatus>();
  /** When each status was read, so a polling UI does not re-read constantly. */
  private readonly statusReadAt = new Map<string, number>();
  /** A status read in flight, so concurrent callers share one. */
  private readonly statusInFlight = new Map<string, Promise<AccountStatus>>();
  /**
   * Last-known health as the backend reported it, so a throw cannot
   * fabricate a sign-out. A standing cut-off is laid over it on the way out.
   */
  private readonly lastHealth = new Map<string, CredentialHealth>();
  private readonly healthReadAt = new Map<string, number>();
  private readonly healthInFlight = new Map<string, Promise<CredentialHealth>>();
  /** Pi accounts whose last credential read the provider refused the refresh token for. */
  private readonly lapsedRefresh = new Set<string>();

  private readonly pi: PiAccountBackend;
  private readonly now: () => number;
  /** The registry's rows as the owners below read and write them. */
  private readonly rows: AccountRows = {
    row: (id) => this.registry.accounts.find((entry) => entry.id === id),
    requireRow: (id) => this.requireRegistryAccount(id),
    get: (id) => this.get(id),
    save: () => this.saveRegistry(),
    now: () => this.now(),
  };
  /** Spent allowances held on one model of an account (`./modelHolds`). */
  readonly modelHolds = new ModelHoldBook({
    ...this.rows,
    changed: (id) => this.cutOffs.cutOffChanged(id),
  });
  /** Limits set at a provider on an account's own key (`./providerSpendingLimits`). */
  readonly spendingLimits = new ProviderSpendingLimits({
    vault: this,
    custom: () => this.pi.custom,
    replace: (id, cutOff) => {
      this.requireLiveAccount(id).cutOff = cutOff;
      this.saveRegistry();
      this.cutOffs.cutOffChanged(id);
    },
    clear: (id) => this.cutOffs.clearCutOff(id),
  });
  private readonly cutOffs = new AccountVaultCutOffs(this.rows, {
    modelHolds: this.modelHolds,
    spendingLimits: this.spendingLimits,
    keepsGoingOnCredits: (id) => this.keepsGoingOnCredits(id),
    reproject: (id) => this.reproject(id),
    health: (id, healthOptions) => this.health(id, healthOptions),
    forgetHealthRead: (id) => this.healthReadAt.delete(id),
  });
  private readonly settings = new AccountVaultSettings(this.rows, {
    cutOffs: this.cutOffs,
    customAllowanceReader: (id) => this.pi.custom.allowanceReader(id),
  });
  private readonly modelPool: AccountVaultModelPool;
  private readonly readerListeners = new Set<(accountId: string) => void>();
  /** A failed sign-in's second sweep, once its backend's own work settles. */
  private readonly sweeping = new Set<Promise<void>>();
  /** The sign-in running now for each provider that keeps one login. */
  private readonly machineLogins = new MachineLogins();
  /** The registry file is there but could not be read (`mayHoldAccounts`). */
  private registryUnread = false;
  private readonly customConnections: AccountVaultCustom;

  private constructor(
    private readonly paths: Pick<AppPaths, "accountsDir">,
    private readonly options: AccountVaultOptions,
  ) {
    this.registry = this.loadRegistry();
    if (!this.registryUnread && migrateOneActivePins(this.registry)) this.saveRegistry();
    this.now = options.now ?? Date.now;
    this.pi = options.pi ?? new PiAccountBackend();
    for (const account of this.registry.accounts) {
      if (isCustomApiProvider(account.providerId))
        this.pi.custom.attach(this.refFor(account), account.enabled);
    }
    for (const backend of [this.pi, ...(options.backends ?? [])]) {
      this.backends.set(backend.id, backend);
    }
    this.modelPool = new AccountVaultModelPool(this.pi, options, {
      liveAccounts: () => this.liveAccounts(),
      get: (accountId) => this.get(accountId),
      refFor: (account) => this.refFor(account),
      lastStatus: (accountId) => this.lastStatus.get(accountId),
      withheldReason: (accountId) => this.withheldReason(accountId),
    });
    this.customConnections = new AccountVaultCustom(this.pi.custom, {
      registry: () => this.registry,
      accountsDir: paths.accountsDir,
      readerListeners: this.readerListeners,
      liveAccounts: () => this.liveAccounts(),
      requireAccount: (accountId) => this.requireLiveAccount(accountId),
      refFor: (account) => this.refFor(account),
      saveRegistry: () => this.saveRegistry(),
      status: (accountId, statusOptions) => this.status(accountId, statusOptions),
      runtimeFor: (accountId) => this.runtimeFor(accountId),
      removeStoreDir: (providerId, accountId) => this.removeStoreDir(providerId, accountId),
      holdSeat: (accountId) => options.holdSeat?.(accountId),
    });
  }

  static create(
    paths: Pick<AppPaths, "accountsDir">,
    options: AccountVaultOptions = {},
  ): AccountVault {
    mkdirSync(paths.accountsDir, { recursive: true, mode: 0o700 });
    return new AccountVault(paths, options);
  }

  async warm(): Promise<void> {
    await Promise.all(
      this.liveAccounts()
        .filter((account) => account.enabled)
        .map(async (account) => {
          await this.status(account.id).catch(() => undefined);
          if (isCustomApiProvider(account.providerId) && this.pi.custom.checked(account.id))
            await this.runtimeFor(account.id).catch(() => undefined);
        }),
    );
  }

  list(providerId?: string): AccountRecord[] {
    const accounts = providerId
      ? this.liveAccounts().filter((account) => account.providerId === providerId)
      : this.liveAccounts();
    return accounts.map((account) => ({ ...account }));
  }

  /**
   * One registered account. A retired or coming-soon provider's row reads as unknown, the
   * way a removed account does: nothing binds, routes or resumes onto it.
   */
  get(accountId: string): AccountRecord | undefined {
    const account = this.liveAccounts().find((entry) => entry.id === accountId);
    return account ? { ...account } : undefined;
  }

  bedrockProfileUnavailable(accountId: string): boolean {
    const account = this.get(accountId);
    return (
      account?.providerId === BEDROCK_PROVIDER_ID &&
      this.pi.bedrockProfileUnavailable(accountId, this.refFor(account).dir)
    );
  }

  pinnedAccount(providerId: string): string | undefined {
    return this.registry.pins[providerId];
  }

  backendIdOf(accountId: string): BackendId | undefined {
    const account = this.get(accountId);
    return account ? backendForProvider(account.providerId) : undefined;
  }

  /** Account views for the renderer: metadata plus live connected status. */
  async views(): Promise<AccountView[]> {
    const accounts = this.liveAccounts();
    const statuses = await Promise.all(accounts.map((account) => this.status(account.id)));
    return accounts.map((account, index) => this.viewOf(account, statuses[index]));
  }

  /**
   * The rows of `views` from each account's last status, reading nothing now, for the
   * account rules (`ownAccountFacts`); an unread account reads connected (`connectedSync`).
   */
  viewsNow(): AccountView[] {
    return this.liveAccounts().map((account) =>
      this.viewOf(account, this.lastStatus.get(account.id)),
    );
  }

  private viewOf(account: AccountRecord, status: AccountStatus | undefined): AccountView {
    // Read after the status, so the row says what stands as it is sent.
    const cutOff = this.cutOff(account.id);
    const modelHolds = this.modelHolds.standing(account.id);
    return {
      id: account.id,
      providerId: account.providerId,
      kind: account.kind,
      label: account.label,
      enabled: account.enabled,
      connected: status?.connected ?? true,
      pinned: this.registry.pins[account.providerId] === account.id,
      ...(account.keepGoingOnCredits === true ? { keepGoingOnCredits: true } : {}),
      ...(account.useSavedResets === true ? { useSavedResets: true } : {}),
      ...(account.allowanceReader ? { allowanceReader: account.allowanceReader } : {}),
      ...(this.budget(account.id) ? { budget: this.budget(account.id) } : {}),
      ...(account.useOn ? { useOn: [...account.useOn] } : {}),
      createdAt: account.createdAt,
      ...(account.lastConnectedAt ? { lastConnectedAt: account.lastConnectedAt } : {}),
      ...(status ? accountViewStatusFields(status) : {}),
      ...(status?.detail && isClientIssueReason(status.reason) ? { detail: status.detail } : {}),
      ...(cutOff ? { cutOff: shownCutOff(cutOff) } : {}),
      ...(modelHolds.length > 0 ? { modelHolds } : {}),
    };
  }

  /**
   * Add an account: create its isolated store, then run the provider's own
   * harness login into it - the harness mints and stores the credential; we
   * never see it. A failed or cancelled login leaves nothing behind.
   */
  async add(
    providerId: string,
    type: "oauth" | "api_key",
    bridge: AuthInteractionBridge,
    options: { enterpriseHost?: string } = {},
  ): Promise<AccountRecord> {
    if (!isOfferedProvider(providerId)) {
      throw new Error("This provider is not available to connect.");
    }
    const enterpriseHost =
      options.enterpriseHost === undefined
        ? undefined
        : githubEnterpriseHost(options.enterpriseHost);
    if (options.enterpriseHost !== undefined && !enterpriseHost)
      throw new Error(CODE_STEP_WORDS.badEnterprise);
    this.machineLogins.refuseSecond(providerId, this.list(providerId).length);
    // Set before any await, so a second click cannot start another login
    // while this one still holds the client. The button's own busy flag
    // lives in the mounted tab and does not survive leaving it.
    const releaseLogin = this.machineLogins.claim(providerId);
    let backend: AccountBackend | undefined;
    let id: string | undefined;
    try {
      backend = this.requireBackend(providerId);
      id = `acct_${randomBytes(4).toString("hex")}`;
      const dir = this.storeDir(providerId, id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const ref: AccountRef = { providerId, accountId: id, dir };
      await backend.login({
        ...ref,
        type,
        bridge,
        ...(enterpriseHost ? { enterpriseHost } : {}),
        ...claudeLoginContext(providerId, id, this.liveAccounts(), (a) => this.refFor(a)),
      });
      const record: AccountRecord = {
        id,
        providerId,
        kind: type === "oauth" ? "subscription_oauth" : "api_key",
        label: await this.suggestedLabel(providerId, backend, ref),
        enabled: true,
        createdAt: Date.now(),
        lastConnectedAt: Date.now(),
      };
      const isFirstOfProvider = !this.registry.accounts.some(
        (entry) => entry.providerId === providerId,
      );
      this.registry.accounts.push(record);
      activateAddedOneActive(this.registry, providerId, record.id, isFirstOfProvider);
      this.saveRegistry();
      return { ...record };
    } catch (caught) {
      // Sweep now, and again once the backend's in-flight work settles: an aborted login rejects
      // while its runtime creation is still running, and that work re-creates the store dir after a
      // lone immediate sweep - the orphan-store leak (fm3000-devmode-auth-message-s1).
      if (backend && id) {
        const accountId = id;
        const owner = backend;
        const sweep = () => {
          owner.forget?.(accountId);
          this.removeStoreDir(providerId, accountId);
        };
        sweep();
        const settled = owner.settled?.(accountId);
        if (settled) {
          const swept = settled.then(sweep, sweep);
          this.sweeping.add(swept);
          void swept.finally(() => this.sweeping.delete(swept));
        }
      }
      throw caught;
    } finally {
      releaseLogin?.();
    }
  }

  /**
   * Resolves once every failed sign-in's store is gone for good: whoever
   * stops the vault's owner, and then removes its folder, waits here first.
   */
  async swept(): Promise<void> {
    while (this.sweeping.size > 0) await Promise.allSettled([...this.sweeping]);
  }

  /** Custom credentials are submitted once to their Pi-bound owner, never returned. */
  customPrepare(input: CustomApiInput) {
    return this.pi.custom.prepare(input);
  }
  customProfiles() {
    return this.pi.custom.profiles();
  }
  /** Whoever stops the vault's owner, and then removes its folder, waits here first. */
  closeCustomCatalog(): Promise<void> {
    return this.pi.custom.closeCatalog();
  }
  customAddress(baseUrl: string) {
    return this.pi.custom.address(baseUrl);
  }
  customConnect(input: CustomApiConnectInput) {
    return this.pi.custom.connect(input);
  }
  customReview(baseUrl: string, mode: CustomApiInput["mode"], pem?: string) {
    return this.pi.custom.review(baseUrl, mode, pem);
  }
  customCheck(draftId: string, modelId: string) {
    return this.pi.custom.check(draftId, modelId);
  }
  customDiscover(draftId: string) {
    return this.pi.custom.discover(draftId);
  }
  customCancel(draftId: string) {
    this.pi.custom.cancel(draftId);
  }
  customViews() {
    return this.list()
      .filter((account) => isCustomApiProvider(account.providerId))
      .map((account) => this.pi.custom.view(account.id, account.label, account.enabled));
  }
  /** Each saved custom connection's credential settings as `customViews` gives them, building no view. */
  customCredentialFacts() {
    return this.list()
      .filter((account) => isCustomApiProvider(account.providerId))
      .map((account) => this.pi.custom.credentialFacts(account.id, account.enabled));
  }
  customChecked(accountId: string, modelId?: string) {
    return this.pi.custom.checked(accountId, modelId);
  }
  /** The connections whose key reaches OpenAI's live voices (docs/live-voice.md, "OpenAI"). */
  openAiVoiceAccounts(): string[] {
    return this.list()
      .filter(
        (account) =>
          isCustomApiProvider(account.providerId) && this.pi.custom.openAiVoices(account.id),
      )
      .map((account) => account.id);
  }
  /**
   * Why the nearest connection to OpenAI's own host reaches no live voice,
   * when one is saved and none reaches one: off, without a key, with a key
   * from a command, or at another address on that host.
   */
  openAiVoiceMiss(): OpenAiVoiceMiss | undefined {
    const misses = this.list()
      .filter((account) => isCustomApiProvider(account.providerId))
      .flatMap((account) => this.pi.custom.openAiVoiceMiss(account.id) ?? []);
    return OPENAI_VOICE_MISSES.find((miss) => misses.includes(miss));
  }
  /** One live voice connection, opened by the owner of its key. */
  openAiVoiceSocket(accountId: string, voice: OpenAiVoice) {
    return this.pi.custom.openAiVoiceSocket(accountId, voice);
  }
  customUnchecked(accountId: string) {
    return this.pi.custom.unchecked(accountId);
  }

  customRecheck(accountId: string, only?: readonly string[]) {
    return this.customConnections.customRecheck(accountId, only);
  }
  applyCustomFile(connections: CustomFileConnection[] | null): Promise<void>[] {
    return this.customConnections.applyCustomFile(connections);
  }
  applyCustomHome(definitions: CustomHomeDefinition[]): Promise<void>[] {
    return this.customConnections.applyCustomHome(definitions);
  }
  reapplyCustomHome(): Promise<void>[] {
    return this.customConnections.reapplyCustomHome();
  }
  customReplacement(draftId: string) {
    return this.pi.custom.draftReplacement(draftId);
  }
  customClose(accountId: string) {
    this.pi.custom.close(accountId);
  }

  /**
   * Keeps the keys given from Secrets there and takes further ones
   * (`customApiKeys.ts`); `save` is Settings' own save of a checked draft.
   */
  keepCustomKeysIn(keys: CustomApiSecrets, save: (draftId: string) => Promise<unknown>): void {
    startCustomApiKeys({
      keys,
      save,
      custom: this.pi.custom,
      accounts: () => this.list().filter((account) => isCustomApiProvider(account.providerId)),
      unread: () => this.registryUnread,
    });
  }

  customSave(draftId: string, paused: boolean): Promise<AccountRecord> {
    return this.customConnections.customSave(draftId, paused);
  }

  /**
   * Sign an EXISTING account in again, into the store it already owns: the
   * row's inline "Sign in" after the vendor rejected a credential that a
   * renewal could not fix, or after a store lost its credential. Same
   * provider flow as `add`, same bridge tagging, but the registry row, its
   * label, its pin and its siblings all stay exactly where they are - only
   * the store's contents change, and only the harness writes them. The
   * backend hears `again` and `another`: it does not reuse a refused login
   * (Antigravity asks its program live first, docs/antigravity-client.md).
   */
  async signIn(accountId: string, bridge: AuthInteractionBridge, another = false): Promise<void> {
    const account = this.requireAccount(accountId);
    if (isCustomApiProvider(account.providerId))
      throw new Error("Review or replace this connection's key in Intelligence.");
    if (another) this.machineLogins.refuseAnother(account.providerId);
    const backend = this.requireBackend(account.providerId);
    const type = account.kind === "api_key" ? "api_key" : "oauth";
    // A second press while this login is open would start a second login.
    const releaseLogin = this.machineLogins.claim(account.providerId);
    let release: (() => void) | undefined;
    try {
      // The seat is released once the fresh read is in, so its next turn
      // reads the account as the sign-in left it.
      release = await this.options.holdSeat?.(accountId);
      await backend.login({
        ...this.refFor(account),
        type,
        bridge,
        again: true,
        another,
        ...claudeLoginContext(account.providerId, accountId, this.liveAccounts(), (a) =>
          this.refFor(a),
        ),
        ...(account.providerId === BEDROCK_PROVIDER_ID
          ? {
              onRelatedRechecked: async (siblingId: string) => {
                if (!this.get(siblingId)) return;
                if (this.cutOff(siblingId)?.class === "signed_out")
                  this.cutOffs.clearCutOff(siblingId);
                await this.status(siblingId, { refresh: true });
              },
              relatedAccounts: this.liveAccounts()
                .filter(
                  (entry) => entry.id !== accountId && entry.providerId === account.providerId,
                )
                .map((entry) => this.refFor(entry)),
            }
          : {}),
      });
      account.lastConnectedAt = Date.now();
      this.registry.accounts = this.registry.accounts.map((entry) =>
        entry.id === accountId ? { ...entry, lastConnectedAt: account.lastConnectedAt } : entry,
      );
      this.saveRegistry();
      // A sign-out waiting on a new write time may not see one: a store the
      // app cannot read now has none to compare. The captain's Sign in is
      // itself the way back. A refusal is not.
      if (this.cutOff(accountId)?.class === "signed_out") this.cutOffs.clearCutOff(accountId);
      // The next read must see the fresh credential, not the cached rejection.
      await this.status(accountId, { refresh: true });
    } finally {
      release?.();
      releaseLogin?.();
    }
  }

  /**
   * Remove an account: best-effort harness logout (upstream revocation),
   * then delete the store directory. Sibling accounts are untouchable by
   * construction - each lives in its own directory. Resolves with what the
   * logout did to a login the vendor's client keeps for the whole macOS user,
   * when the backend says.
   */
  async remove(accountId: string): Promise<LogoutOutcome | undefined> {
    const account = this.requireAccount(accountId);
    const backend = this.requireBackend(account.providerId);
    const release = await this.options.holdSeat?.(accountId);
    let outcome: LogoutOutcome | undefined;
    try {
      outcome = await backend.logout(this.refFor(account));
    } catch {
      // Logout is best-effort; deletion is the guarantee.
    } finally {
      release?.();
    }
    const codexHome = this.codexHomeDir(account.providerId, accountId);
    if (this.options.signOutCodex && existsSync(codexHome))
      await this.options.signOutCodex(codexHome).catch(() => undefined);
    backend.forget?.(accountId);
    this.lastStatus.delete(accountId);
    this.statusReadAt.delete(accountId);
    this.lastHealth.delete(accountId);
    this.healthReadAt.delete(accountId);
    this.removeStoreDir(account.providerId, accountId);
    this.registry.accounts = this.registry.accounts.filter((entry) => entry.id !== accountId);
    if (this.registry.pins[account.providerId] === accountId) {
      delete this.registry.pins[account.providerId];
    }
    this.saveRegistry();
    return outcome;
  }

  /**
   * Synchronous connected check from the last status read, for
   * selection-time candidate building. undefined = not yet checked (the
   * account stays eligible; uncertainty is not ineligibility).
   */
  connectedSync(accountId: string): boolean | undefined {
    if (!this.get(accountId)) return false;
    return this.lastStatus.get(accountId)?.connected;
  }

  /**
   * Whether the account serves models, from the last status read: the one
   * serveability predicate (`servesModels`) the routing pool, the flagship
   * and crew delivery read. undefined = not yet checked, which stays
   * eligible where eligibility is asked.
   */
  servesSync(accountId: string): boolean | undefined {
    const account = this.get(accountId);
    if (!account) return false;
    if (isCustomApiProvider(account.providerId))
      return account.enabled && this.pi.custom.checked(accountId);
    const status = this.lastStatus.get(accountId);
    if (status) return servesModels(status);
    // Nothing read yet (a restart): the durable fact still withholds.
    return this.cutOffs.withholdingReason(accountId) ? false : undefined;
  }

  /**
   * Why a connected account serves nothing right now, as its health reason
   * (`client_missing`, `refused`, ...), for the ledger row that skips it.
   * Before the first read, a standing cut-off's own reason.
   */
  withheldReason(accountId: string): string | undefined {
    const status = this.lastStatus.get(accountId);
    if (!status) return this.cutOffs.withholdingReason(accountId);
    return status.connected && isWithheldReason(status.reason) ? status.reason : undefined;
  }

  /**
   * The one sentence a missing or outdated client carries (F14), when that
   * is what withholds the account: what the person can do about it.
   */
  withheldDetail(accountId: string): string | undefined {
    const status = this.lastStatus.get(accountId);
    return status?.connected && isClientIssueReason(status.reason) ? status.detail : undefined;
  }

  // What an account was refused and what its answers say since (`./accountVaultCutOffs`).
  noteCutOff(accountId: string, cutOff: CutOff, seen?: HoldSeen): void {
    this.cutOffs.noteCutOff(accountId, cutOff, seen);
  }
  onCutOffChange(listener: (accountId: string) => void): () => void {
    return this.cutOffs.onCutOffChange(listener);
  }
  onLoginChange(listener: (accountId: string) => void): () => void {
    return this.cutOffs.onLoginChange(listener);
  }
  heldSpent(accountId: string): boolean {
    return this.cutOffs.heldSpent(accountId);
  }
  heldModels(accountId: string): string[] {
    return this.cutOffs.heldModels(accountId);
  }
  cutOff(accountId: string): AccountCutOff | undefined {
    return this.cutOffs.cutOff(accountId);
  }
  noteReading(accountId: string, leftPercent: number): boolean {
    return this.cutOffs.noteReading(accountId, leftPercent);
  }
  noteAccepted(accountId: string, by: "turn" | "reading" = "turn"): boolean {
    return this.cutOffs.noteAccepted(accountId, by);
  }
  noteRejected(accountId: string): void {
    this.cutOffs.noteRejected(accountId);
  }
  acceptedMark(accountId: string): number {
    return this.cutOffs.acceptedMark(accountId);
  }
  tryAgain(accountId: string): boolean {
    return this.cutOffs.tryAgain(accountId);
  }
  tryPastSpent(accountId: string): void {
    this.cutOffs.tryPastSpent(accountId);
  }
  goesByAnswers(accountId: string): boolean {
    return this.cutOffs.goesByAnswers(accountId);
  }
  servesOnCredits(accountId: string): boolean {
    return this.cutOffs.servesOnCredits(accountId);
  }
  noteCreditsAvailable(accountId: string): boolean {
    return this.cutOffs.noteCreditsAvailable(accountId);
  }
  learnedCredits(accountId: string): QuotaCreditsView | undefined {
    return this.cutOffs.learnedCredits(accountId);
  }
  noteServedOnCredits(accountId: string): boolean {
    return this.cutOffs.noteServedOnCredits(accountId);
  }

  /** The login the account's store last named, when its backend can say. */
  loginSync(accountId: string): string | undefined {
    return this.registry.accounts.find((entry) => entry.id === accountId)?.login;
  }

  /** Where an account's access comes from when not a subscription (`CredentialHealth.access`). */
  accessSync(accountId: string): ClaudeAccessSource | undefined {
    return this.lastStatus.get(accountId)?.access;
  }

  /** Who the account's own client last said is signed in (an email), when it says. */
  identitySync(accountId: string): string | undefined {
    return this.lastStatus.get(accountId)?.identity?.label;
  }

  organizationSync(accountId: string): string | undefined {
    return this.lastStatus.get(accountId)?.identity?.organization;
  }

  /**
   * A fresh credential read (health or allowance) names the current store; no token crosses here.
   * Refusals keep their stamps; Claude's row follows the current identity, never an old label.
   */
  noteCredentialRead(
    accountId: string,
    stamp: CredentialStamp | undefined,
    identity?: { label?: string },
    access?: ClaudeAccessSource,
  ): void {
    this.cutOffs.settleCutOff(accountId, stamp);
    if (this.cutOffs.noteLogin(accountId, stamp?.login)) {
      this.healthReadAt.delete(accountId);
      this.statusReadAt.delete(accountId);
    }
    const account = this.registry.accounts.find((entry) => entry.id === accountId);
    const current = access ? CLAUDE_ACCESS_ACCOUNT_LABEL : identity?.label;
    if (account?.providerId === CLAUDE_PROVIDER_ID && current && account.label !== current) {
      account.label = current;
      this.saveRegistry();
      this.healthReadAt.delete(accountId);
      this.statusReadAt.delete(accountId);
    }
  }

  /** The allowance wait saved on the account's row, if one stands. */
  quotaWait(accountId: string): QuotaWait | undefined {
    const wait = this.registry.accounts.find((entry) => entry.id === accountId)?.quotaWait;
    return wait ? { ...wait } : undefined;
  }

  /** Save, replace or end the account's allowance wait; an unchanged one writes nothing. */
  setQuotaWait(accountId: string, wait: QuotaWait | undefined): void {
    const account = this.registry.accounts.find((entry) => entry.id === accountId);
    if (!account) return;
    const saved = account.quotaWait;
    if (!wait && !saved) return;
    if (wait && saved?.until === wait.until && saved.login === wait.login) return;
    if (wait) account.quotaWait = { ...wait };
    else delete account.quotaWait;
    this.saveRegistry();
  }

  /**
   * A status read, cached briefly and single-flighted. The Subscriptions tab
   * polls while it is open and a spawned-client backend answers by starting
   * a process, so an uncached read would mean one process per account every
   * few seconds. `refresh` forces one where the answer must be current -
   * right after a login, or on the liveness sweep.
   *
   * Projection of `health()` (spec §11.2.5): a throw or unreadable store
   * is never `{ connected: false }`.
   */
  async status(accountId: string, options: { refresh?: boolean } = {}): Promise<AccountStatus> {
    return statusFromHealth(await this.health(accountId, options));
  }

  /**
   * Credential health for this account: the source `status()` projects.
   * A backend throw keeps last-known-good (or degrades); it never becomes
   * a fabricated sign-out.
   */
  async health(accountId: string, options: { refresh?: boolean } = {}): Promise<CredentialHealth> {
    const account = this.requireAccount(accountId);
    const readAt = this.healthReadAt.get(accountId);
    const cached = this.lastHealth.get(accountId);
    if (!options.refresh && cached && readAt !== undefined && Date.now() - readAt < STATUS_TTL_MS) {
      return this.cutOffs.withCutOff(accountId, cached);
    }
    const inFlight = this.healthInFlight.get(accountId);
    if (inFlight) return inFlight;
    const pending = (async () => {
      // However this read ends - a failed registry write included - it
      // leaves the flight, so the next read asks again instead of
      // re-answering this one's failure until restart.
      try {
        let health: CredentialHealth;
        let read = false;
        try {
          health = await this.requireBackend(account.providerId).health(this.refFor(account));
          read = true;
        } catch {
          health = this.lastHealth.get(accountId) ?? { state: "degraded", reason: "unknown" };
        }
        // A fresh read is where a changed login or client clears a cut-off.
        if (read) {
          this.noteCredentialRead(accountId, health.stamp, health.identity, health.access);
        }
        this.lastHealth.set(accountId, health);
        const reported = this.cutOffs.withCutOff(accountId, health);
        this.lastStatus.set(accountId, statusFromHealth(reported));
        this.healthReadAt.set(accountId, Date.now());
        this.statusReadAt.set(accountId, Date.now());
        return reported;
      } finally {
        this.healthInFlight.delete(accountId);
        this.statusInFlight.delete(accountId);
      }
    })();
    this.healthInFlight.set(accountId, pending);
    return pending;
  }

  /**
   * Ask this account's own credential owner to renew. Claude delegates to
   * its client; Pi's `getAuth` is the renewal. Never a secret.
   */
  async renew(accountId: string, reason: RenewReason): Promise<RenewalOutcome> {
    const account = this.requireAccount(accountId);
    // A refusal is not a credential problem: renewing cannot fix it, and
    // asking again is retrying into the wall. Nothing renews it, ever.
    if (this.cutOff(accountId)?.class === "refused") return { outcome: "withheld" };
    const outcome = await this.requireBackend(account.providerId).renew(
      this.refFor(account),
      reason,
    );
    if (outcome.outcome === "renewed") {
      this.healthReadAt.delete(accountId);
      this.statusReadAt.delete(accountId);
    }
    return outcome;
  }

  /**
   * The injection binding for a spawn/attach. Locations only - never a
   * secret, and never a sibling account's path.
   */
  binding(accountId: string): AccountBinding {
    const account = this.requireAccount(accountId);
    return this.requireBackend(account.providerId).binding(this.refFor(account));
  }

  /** The account's own ModelRuntime (cached): the in-process Pi injection. */
  runtimeFor(accountId: string): Promise<ModelRuntime> {
    const account = this.requireAccount(accountId);
    if (backendForProvider(account.providerId) !== "pi") {
      throw new Error(`Account "${accountId}" does not run on Pi.`);
    }
    return this.pi.runtimeFor(this.refFor(account));
  }

  /**
   * Request auth for the quota sensor, resolved through the account's own
   * runtime (Pi refreshes OAuth inside getAuth, locked, and persists the
   * rotated credential into the account's store). Pi accounts only: Claude
   * never hands Infinitary a credential through this method.
   */
  async resolveForQuota(accountId: string): Promise<ResolvedProviderAuth | undefined> {
    const account = this.get(accountId);
    if (
      !account ||
      isCustomApiProvider(account.providerId) ||
      backendForProvider(account.providerId) !== "pi"
    )
      return undefined;
    // Copilot's allowance is read with the GitHub sign-in itself, not the
    // Copilot token Pi resolves for requests (copilotMeter.ts).
    if (account.providerId === COPILOT_PROVIDER_ID) {
      return copilotMeterAuth(authPathIn(this.storeDir(account.providerId, accountId)));
    }
    try {
      const runtime = await this.runtimeFor(accountId);
      const result = await runtime.getAuth(account.providerId);
      if (!result) return undefined;
      this.lapsedRefresh.delete(accountId);
      enforceAuthFileMode(this.storeDir(account.providerId, accountId));
      const headers = result.auth.headers
        ? Object.fromEntries(
            Object.entries(result.auth.headers).flatMap(([key, value]) =>
              typeof value === "string" ? [[key, value] as const] : [],
            ),
          )
        : undefined;
      return {
        ...(typeof result.auth.apiKey === "string" ? { apiKey: result.auth.apiKey } : {}),
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
        ...(typeof result.auth.baseUrl === "string" ? { baseUrl: result.auth.baseUrl } : {}),
        usingOAuth: runtime.isUsingOAuth(account.providerId),
      };
    } catch (caught) {
      // Only the provider refusing the refresh token is proof; any other
      // failure leaves what the last read established.
      if (
        caught instanceof Error &&
        isLapsedRefresh((caught as { code?: unknown }).code, caught.message)
      )
        this.lapsedRefresh.add(accountId);
      return undefined;
    }
  }

  /**
   * Whether this Pi account's last credential read was refused at its
   * refresh token: the lapsed-sign-in proof, until a read succeeds again.
   */
  refreshLapsed(accountId: string): boolean {
    return this.lapsedRefresh.has(accountId);
  }

  // The models the accounts serve now (`./accountVaultModelPool`).
  availableModels(): { provider: string; id: string }[] {
    return this.modelPool.availableModels();
  }
  poolRead(): boolean {
    return this.modelPool.poolRead();
  }
  availableModelsByAccount(): PooledAccount[] {
    return this.modelPool.availableModelsByAccount();
  }
  listedModels(account: { id: string; providerId: string }): { provider: string; id: string }[] {
    return this.modelPool.listedModels(account);
  }
  piCatalogIds(accountId: string): string[] | undefined {
    return this.modelPool.piCatalogIds(accountId);
  }
  piCatalogDate(accountId: string): Promise<number | undefined> {
    return this.modelPool.piCatalogDate(accountId);
  }
  piModelRuntimes(): ModelRuntime[] {
    return this.modelPool.piModelRuntimes();
  }
  refreshPiCatalogs(): Promise<void> {
    return this.modelPool.refreshPiCatalogs();
  }

  rename(accountId: string, label: string): void {
    const trimmed = label.trim();
    if (!trimmed) throw new Error("An account label cannot be empty.");
    const account = this.requireRegistryAccount(accountId);
    account.label = cutText(trimmed, 64);
    this.saveRegistry();
  }

  setEnabled(accountId: string, enabled: boolean): void {
    const account = this.requireRegistryAccount(accountId);
    if (isCustomApiProvider(account.providerId)) this.pi.custom.setEnabled(accountId, enabled);
    account.enabled = enabled;
    pinOneActiveOnPause(this.registry, account.providerId, accountId, enabled);
    if (enabled && isCustomApiProvider(account.providerId))
      void this.runtimeFor(accountId).catch(() => undefined);
    this.saveRegistry();
    this.cutOffs.cutOffChanged(accountId);
  }

  // What the person set on an account (`./accountVaultSettings`).
  setKeepGoingOnCredits(accountId: string, on: boolean): void {
    this.settings.setKeepGoingOnCredits(accountId, on);
  }
  keepsGoingOnCredits(accountId: string): boolean {
    return this.settings.keepsGoingOnCredits(accountId);
  }
  setAllowanceReader(accountId: string, command: string | undefined): void {
    this.settings.setAllowanceReader(accountId, command);
  }
  allowanceReader(accountId: string): string | undefined {
    return this.settings.allowanceReader(accountId);
  }
  setBudget(accountId: string, budget: AccountBudget | undefined): void {
    this.settings.setBudget(accountId, budget);
  }
  budget(accountId: string): AccountBudget | undefined {
    return this.settings.budget(accountId);
  }
  setUseSavedResets(accountId: string, on: boolean): void {
    this.settings.setUseSavedResets(accountId, on);
  }
  usesSavedResets(accountId: string): boolean {
    return this.settings.usesSavedResets(accountId);
  }
  setUseOn(accountId: string, projects: readonly string[] | null): void {
    this.settings.setUseOn(accountId, projects);
  }
  allowNewProject(accountId: string, projectId: string): void {
    this.settings.allowNewProject(accountId, projectId);
  }
  limitedToSync(accountId: string): readonly string[] | undefined {
    return this.settings.limitedToSync(accountId);
  }
  savedResetAttempt(accountId: string): { key: string; creditId?: string } | undefined {
    return this.settings.savedResetAttempt(accountId);
  }
  setSavedResetAttempt(
    accountId: string,
    attempt: { key: string; creditId?: string } | undefined,
  ): void {
    this.settings.setSavedResetAttempt(accountId, attempt);
  }

  /** A custom connection's Save changed or removed its allowance reader. */
  onAllowanceReaderChange(listener: (accountId: string) => void): () => void {
    this.readerListeners.add(listener);
    return () => this.readerListeners.delete(listener);
  }

  /** A turn on a custom connection was refused with a 429 (`CustomApiAccountOwner.onLimitRefused`). */
  onCustomLimitRefused(listener: (accountId: string) => void): () => void {
    return this.pi.custom.onLimitRefused(listener);
  }

  /**
   * The account's own Codex home (docs/codex-client.md): a folder in its
   * store, created private on first use, where the Codex CLI keeps its own
   * sign-in for this account. Removing the account removes it.
   */
  codexHome(accountId: string): string {
    const account = this.requireRegistryAccount(accountId);
    const dir = this.codexHomeDir(account.providerId, accountId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return dir;
  }

  codexSignedIn(accountId: string): boolean {
    const account = this.get(accountId);
    return account
      ? existsSync(join(this.codexHomeDir(account.providerId, accountId), "auth.json"))
      : false;
  }

  /** Pin one account per provider (the selection override); null clears. */
  setPin(providerId: string, accountId: string | null): void {
    if (accountId === null) {
      delete this.registry.pins[providerId];
    } else {
      const account = this.requireAccount(accountId);
      if (account.providerId !== providerId) {
        throw new Error("The pinned account must belong to the provider.");
      }
      this.registry.pins[providerId] = accountId;
    }
    this.saveRegistry();
  }

  /** Selection bookkeeping: the round-robin cursor among unknown quota. */
  markSelected(accountId: string): void {
    const account = this.registry.accounts.find((entry) => entry.id === accountId);
    if (!account) return;
    account.lastSelectedAt = this.now();
    this.saveRegistry();
  }

  /**
   * The low-frequency liveness sweep (app start + daily): a harness-owned
   * auth status read per enabled account. For Pi, getAuth makes it
   * self-refresh OAuth that is close to lapsing; for every backend, a store
   * that lost its credential surfaces as stale so a Reconnect card can
   * appear before a spawn hits it.
   */
  async sweepLiveness(): Promise<{ accountId: string; providerId: string; label: string }[]> {
    const stale: { accountId: string; providerId: string; label: string }[] = [];
    for (const account of this.liveAccounts()) {
      if (!account.enabled) continue;
      const alive =
        backendForProvider(account.providerId) === "pi"
          ? Boolean(await this.resolveForQuota(account.id))
          : (await this.status(account.id, { refresh: true })).connected;
      if (!alive) {
        stale.push({ accountId: account.id, providerId: account.providerId, label: account.label });
      }
    }
    return stale;
  }

  /** Re-derive the synchronous status from the last read after a cut-off moved. */
  private reproject(accountId: string): void {
    const raw = this.lastHealth.get(accountId);
    if (raw)
      this.lastStatus.set(accountId, statusFromHealth(this.cutOffs.withCutOff(accountId, raw)));
  }

  /** Coming-soon providers with a saved sign-in here, which no live read lists until on again. */
  comingSoonHeld(): string[] {
    const held = this.registry.accounts.map((account) => account.providerId);
    return [...new Set(held.filter(isComingSoonProvider))];
  }

  /** Registry rows for providers this build runs. Retired and coming-soon rows stay on disk. */
  private liveAccounts(): AccountRecord[] {
    return this.registry.accounts.filter((account) => !isProviderOff(account.providerId));
  }

  private requireBackend(providerId: string): AccountBackend {
    const backend = this.backends.get(backendForProvider(providerId));
    if (!backend) throw new Error("This provider is not available to connect.");
    return backend;
  }

  private refFor(account: AccountRecord): AccountRef {
    return {
      providerId: account.providerId,
      accountId: account.id,
      dir: this.storeDir(account.providerId, account.id),
    };
  }

  private codexHomeDir(providerId: string, accountId: string): string {
    return join(this.storeDir(providerId, accountId), "codex");
  }

  private storeDir(providerId: string, accountId: string): string {
    return join(this.paths.accountsDir, providerId, accountId);
  }

  private removeStoreDir(providerId: string, accountId: string): void {
    rmSync(this.storeDir(providerId, accountId), { recursive: true, force: true });
    try {
      rmdirSync(join(this.paths.accountsDir, providerId));
    } catch {
      // Non-empty (sibling accounts remain) or already gone - both fine.
    }
  }

  /**
   * The starting label. Where the harness reports an identity we suggest it
   * (a Claude account arrives knowing its own email); where it does not,
   * the label is positional and the user is invited to rename.
   */
  private async suggestedLabel(
    providerId: string,
    backend: AccountBackend,
    ref: AccountRef,
  ): Promise<string> {
    const identity = await backend
      .health(ref)
      .then((health) => {
        // The login just changed this store, so seed the cache from the read
        // rather than leaving the first poll to discover it.
        this.lastHealth.set(ref.accountId, health);
        this.lastStatus.set(ref.accountId, statusFromHealth(health));
        this.healthReadAt.set(ref.accountId, Date.now());
        this.statusReadAt.set(ref.accountId, Date.now());
        // Claude on access set up for Claude Code is named for the access.
        return health.access ? CLAUDE_ACCESS_ACCOUNT_LABEL : health.identity?.label;
      })
      .catch(() => undefined);
    if (identity) return cutText(identity, 64);
    const siblings = this.registry.accounts.filter(
      (account) => account.providerId === providerId,
    ).length;
    return siblings === 0 ? "Personal" : `Account #${siblings + 1}`;
  }

  private requireAccount(accountId: string): AccountRecord {
    const account = this.get(accountId);
    if (!account) throw new Error(`Unknown account "${accountId}".`);
    return account;
  }

  /** The live registry row itself, so a change to it is what `saveRegistry` writes. */
  private requireLiveAccount(accountId: string): AccountRecord {
    const account = this.liveAccounts().find((entry) => entry.id === accountId);
    if (!account) throw new Error(`Unknown account "${accountId}".`);
    return account;
  }

  private requireRegistryAccount(accountId: string): AccountRecord {
    const account = this.registry.accounts.find((entry) => entry.id === accountId);
    if (!account) throw new Error(`Unknown account "${accountId}".`);
    return account;
  }

  private registryPath(): string {
    return join(this.paths.accountsDir, "registry.json");
  }

  /**
   * Whether an account may be saved here: one is, or the registry file is
   * there but could not be read, so it is never read as having none.
   */
  mayHoldAccounts(): boolean {
    return this.registryUnread || this.liveAccounts().length > 0;
  }

  private loadRegistry(): Registry {
    this.registryUnread = false;
    try {
      const raw = JSON.parse(readFileSync(this.registryPath(), "utf8")) as Partial<Registry>;
      if (raw && typeof raw === "object" && Array.isArray(raw.accounts)) {
        return {
          version: REGISTRY_VERSION,
          accounts: raw.accounts.map(withReadableCutOff),
          pins: raw.pins && typeof raw.pins === "object" ? raw.pins : {},
          ...readOneActiveMigrated(raw.oneActiveMigrated),
        };
      }
    } catch (error) {
      // Missing or unreadable: start empty (never crash on leftovers), but
      // note a file that is there, so it is never read as no accounts.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.registryUnread = true;
      return { version: REGISTRY_VERSION, accounts: [], pins: {} };
    }
    this.registryUnread = true;
    return { version: REGISTRY_VERSION, accounts: [], pins: {} };
  }

  private saveRegistry(): void {
    this.registryUnread = false;
    writeFileSync(this.registryPath(), `${JSON.stringify(this.registry, null, 2)}\n`, {
      mode: 0o600,
    });
    chmodSync(this.registryPath(), 0o600);
  }
}
