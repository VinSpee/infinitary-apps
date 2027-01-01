import { runAntigravityMultiAccount, runComingSoonProviders } from "@shared/providers";
import { initAttachmentsDir } from "./attachments";
import { readClaudeWorkSettings, resolvePlacedClaudePolicyFixture } from "./claude/claudeAccess";
import { claudeCrewMode } from "./claude/claudePermissionMode";
import type { CoreServiceOptions, CoreServices } from "./coreServices";
import type { CoreEventSink } from "./events";
import { startHomeAccounts } from "./homeAccountStartup";
import { homeLate } from "./homeLate";
import type { HostCapabilities } from "./host";
import { captureLoginPath } from "./hostEnv";
import { initOverflowDir } from "./overflow";
import { appPathsFor } from "./paths";
import { standInCatalog } from "./pi/modelRuntime";
import { PiAuthService } from "./pi/piAuth";
import { startHomePolicy } from "./policy/homePolicy";
import { claudeLoginFoldersOf } from "./quota/homeQuota";
import type { ModelSlots } from "./routing/modelSlots";
import { readStandIns } from "./standIns";
import { StartTimings } from "./startTimings";
import type { AppDatabase } from "./storage/db";
import { assertSavedDataCompatible, openDatabaseForStart } from "./storage/db";
import { adoptBundledGit } from "./workspace/bundledGit";

/**
 * The start's first part: the saved-data check, the administrator's policy, the accounts and
 * the database.
 */
export async function openHomeStart({
  host,
  emit,
  options,
  slots,
}: {
  host: HostCapabilities;
  emit: CoreEventSink;
  options: CoreServiceOptions;
  /** The model slots, made once the quota sensor is (`startHomeRouting`). */
  slots: () => ModelSlots;
}) {
  const late = homeLate();
  const startTimings = new StartTimings(undefined, undefined, options.progress);
  const paths = appPathsFor(host.app.userDataDir);
  // Refuse before account warming, shell probes, counters or any service writes.
  assertSavedDataCompatible(paths.userData);
  startTimings.mark("saved-data-check");
  options.accepted?.();

  // A message-length cap that truncates spills its full text here (2026-09-04
  // captain decision) rather than just dropping it - wire the app-scoped dir
  // before anything can call capWithOverflow.
  initOverflowDir(paths.overflowDir);
  initAttachmentsDir(paths.attachmentsDir);
  // Every development and end-to-end stand-in this run names, read once; a
  // packaged app reads none of them (standIns.ts).
  const standIns = readStandIns(host.app.packaged, process.env);
  if (standIns.comingSoonRuns) runComingSoonProviders(true);
  if (standIns.antigravityMultiAccount) runAntigravityMultiAccount(true);
  // The administrator's policy, read whole before any browser or listener
  // below starts, and followed from here on (docs/managed-policy.md).
  const { policy, stopPolicyPush, saidPolicies, devicePolicy } = await startHomePolicy({
    host,
    paths,
    emit,
    standIns,
    given: options.policy,
  });
  // A journey's Claude Code policy, read where the organization's
  // server-managed settings would be (docs/harness-policies.md, "In a journey").
  const claudeWorkSettings = standIns.claudePolicy
    ? resolvePlacedClaudePolicyFixture(standIns.claudePolicy)
    : undefined;
  // Before the first Pi runtime below, so none of them asks the real pi.dev
  // or, on a made-up sign-in, the provider's real address.
  if (standIns.piCatalogUrl) standInCatalog(standIns.piCatalogUrl);
  // The person's shell's search path, asked once (a run asked as its code
  // loaded, main/runCommand.ts): every child the core starts runs on it
  // (hostEnv.ts). Awaited below, before anything that can dispatch work.
  const loginPath = captureLoginPath();
  // The app's own git (git integration phase 2): every host git runs it and
  // a crewmate's shell finds it first, before anything below runs git.
  adoptBundledGit(host.app);
  const auth = await PiAuthService.create(paths);
  // A check answers only once the news has taken its read in, so it names
  // the models the board marks new by then: this computer's own accounts'
  // and, from their rows, a computer that runs work's.
  const boardNewModels = async (providerId: string) => {
    await late.modelNews();
    return slots().newModels(providerId);
  };
  const { own, claudeBackend } = startHomeAccounts({
    atHome: () => late.atHome(),
    host,
    paths,
    standIns,
    loginPath,
    settings: () => late.settings(),
    protectedIds: (providerId) => slots().protectedIds(providerId),
    holdSeat: (accountId) => late.holdSeat?.(accountId),
    onCatalogSettled: () => late.onCatalogSettled(),
    newModels: boardNewModels,
  });
  const { vault, served, checkAccount } = own;
  startTimings.mark("pi-accounts");
  await vault.warm();
  startTimings.mark("account-warm");
  await loginPath;
  startTimings.mark("shell-path");
  const claudeLoginFolders = () => claudeLoginFoldersOf(vault);
  // Checked at the top of this start, before anything could write to it.
  // Optional query index builds run after startCore returns (INF-9443, INF-9464).
  // On a typed record, since this function's declaration writes its return type out and
  // TypeScript cannot name an inferred better-sqlite3 database there (TS4058).
  const opened: { db: AppDatabase } = { db: await openDatabaseForStart(paths.userData) };
  startTimings.mark("database-open");
  return {
    startTimings,
    paths,
    standIns,
    policy,
    stopPolicyPush,
    saidPolicies,
    devicePolicy,
    claudeWorkSettings,
    auth,
    own,
    vault,
    claudeBackend,
    boardNewModels,
    claudeLoginFolders,
    ...opened,
    late,
    services: {
      auth,
      vault,
      codexSignedIn: (accountId) => vault.codexSignedIn(accountId),
      policy,
      saidPolicies,
      claudePolicy: async () => {
        const read = await readClaudeWorkSettings(claudeWorkSettings).catch(() => undefined);
        return read ? claudeCrewMode(read) : null;
      },
      servedModels: served,
      checkModels: checkAccount,
    } satisfies Partial<CoreServices>,
  };
}
