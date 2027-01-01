import { startHomeAccountCards } from "./accounts/homeAccountCards";
import { startHomeAccountUpkeep } from "./accounts/homeAccountUpkeep";
import type { OwnAccounts } from "./accounts/ownAccounts";
import { afterDueTimers, recoverAtBoot } from "./bootRecovery";
import type { ComputerPort } from "./computers/computers";
import { startHomeComputerPort } from "./computers/homeComputerPort";
import { bindHomeFolders } from "./computers/homeFolders";
import type { CoreServiceOptions, CoreServices } from "./coreServices";
import type { EventSeam } from "./eventSeam";
import type { CoreEventSink } from "./events";
import { startFirstLaunch } from "./firstLaunch";
import type { StepRunner } from "./freeze/passSteps";
import type { HomeLate } from "./homeLate";
import { removeLeftStores } from "./homeMove/setAsideTasks";
import type { HostCapabilities } from "./host";
import { startHomeSavedOutsideData } from "./integrations/homeSavedOutsideData";
import { startHomeObserve } from "./observe/homeObserve";
import { startHomeAsks } from "./orchestrator/homeAsks";
import type { UnaskedStopNotice } from "./orchestrator/unaskedStopNotice";
import { startHomeComputerWatches } from "./placed/homeComputerWatches";
import type { PlacedSessions } from "./placed/placedSessions";
import { startHomeCredits } from "./quota/homeCredits";
import type { HomeRouting } from "./routing/homeRouting";
import { readSelfSourceIdentity } from "./selfSource/resolve";
import type { StartTimings } from "./startTimings";
import type { CardStore } from "./storage/cardStore";
import type { AppDatabase } from "./storage/db";
import type { StartReads } from "./storage/startReads";

type Watches = Parameters<typeof startHomeComputerWatches>[0];
type SavedWords = Parameters<typeof startHomeSavedOutsideData>[0];
type Port = Parameters<typeof startHomeComputerPort>[0];
type AccountCards = Parameters<typeof startHomeAccountCards>[0];
type AccountUpkeep = Parameters<typeof startHomeAccountUpkeep>[0];
type Launch = Parameters<typeof startFirstLaunch>[0];

/**
 * The start's last part, once the crew and the first mate are made: what watches them, boot
 * recovery, the accounts' cards and upkeep, the first launch and the first quota reading.
 */
export async function endHomeStart({
  host,
  emit,
  options,
  startTimings,
  paths,
  standIns,
  policy,
  saidPolicies,
  auth,
  boardNewModels,
  own,
  claudeBackend,
  vault,
  claudeLoginFolders,
  db,
  late,
  workspace,
  repos,
  fseventsdWatched,
  settings,
  forgeSignIns,
  startReads,
  ticker,
  passSteps,
  step,
  tasks,
  cardStore,
  sharing,
  enteredSafeMode,
  inbox,
  unaskedStop,
  eventSeam,
  broadcastEvent,
  crewmateTranscript,
  taskProtocol,
  homeJobs,
  jobs,
  jobEnds,
  placedWork,
  homeQuota,
  quota,
  credits,
  homeRouting,
  starter,
  homeDevices,
  workDevices,
  devices,
  deviceSignIns,
  placed,
  homeName,
  notifier,
  sourceLocation,
  panelOutside,
  integrations,
  outsideReads,
  decisions,
  files,
  automaticPlacement,
  leftBehind,
  cardDrafts,
  crewTools,
  supervisor,
  presentation,
  projectSetups,
  deviceSetup,
  flagship,
  localOrchestrator,
  offerAnswers,
  scheduleStore,
  scheduler,
  projectFiles,
  firstmate,
  notifyFirstmate,
  calls,
}: {
  host: HostCapabilities;
  emit: CoreEventSink;
  options: CoreServiceOptions;
  startTimings: StartTimings;
  boardNewModels: Port["newModels"];
  own: OwnAccounts;
  db: AppDatabase;
  late: HomeLate;
  startReads: StartReads;
  step: StepRunner;
  cardStore: CardStore;
  enteredSafeMode: boolean;
  unaskedStop: UnaskedStopNotice | undefined;
  eventSeam: EventSeam;
  crewmateTranscript: Parameters<typeof startHomeObserve>[0]["crewmateTranscript"];
  homeJobs: {
    attachOwners: (
      owners: Pick<CoreServices, "firstmate" | "supervisor" | "broadcastEvent"> & {
        unaskedStop: UnaskedStopNotice | undefined;
      },
    ) => void;
  };
  jobEnds: Parameters<typeof recoverAtBoot>[0]["jobs"];
  placedWork: AccountUpkeep["placedWork"];
  /** The run-out cards and saved-reset use, attached here. */
  credits: {
    attach: (credits: ReturnType<typeof startHomeCredits>) => void;
    onDeviceCredits: (deviceId: string) => void;
  };
  homeRouting: HomeRouting;
  starter: Parameters<typeof startHomeAsks>[0]["starter"];
  notifier: { start: () => void };
  sourceLocation: Parameters<typeof startHomeAsks>[0]["sourceLocation"];
  files: Parameters<typeof bindHomeFolders>[0]["files"] & { own: ReturnType<Port["ownFiles"]> };
  crewTools: { attachComputers: (atMachine: ComputerPort["atMachine"]) => void };
  placed: PlacedSessions;
  presentation: { startEnded: () => void };
  deviceSetup: AccountUpkeep["deviceSetup"] & Launch["deviceSetup"];
  offerAnswers: AccountCards["offerAnswers"];
} & Pick<
  CoreServices,
  | "paths"
  | "policy"
  | "saidPolicies"
  | "auth"
  | "vault"
  | "workspace"
  | "repos"
  | "settings"
  | "ticker"
  | "tasks"
  | "sharing"
  | "broadcastEvent"
  | "taskProtocol"
  | "jobs"
  | "quota"
  | "workDevices"
  | "devices"
  | "deviceSignIns"
  | "integrations"
  | "decisions"
  | "cardDrafts"
  | "supervisor"
  | "projectSetups"
  | "flagship"
  | "localOrchestrator"
  | "scheduler"
  | "projectFiles"
  | "firstmate"
  | "calls"
> &
  Pick<
    Watches,
    | "standIns"
    | "homeDevices"
    | "fseventsdWatched"
    | "inbox"
    | "leftBehind"
    | "automaticPlacement"
    | "passSteps"
    | "homeName"
    | "notifyFirstmate"
  > &
  Pick<SavedWords, "claudeLoginFolders" | "outsideReads" | "panelOutside" | "scheduleStore"> &
  Pick<Port, "claudeBackend" | "forgeSignIns" | "homeQuota">) {
  const { slots, availableModels } = homeRouting;
  const watches = startHomeComputerWatches({
    host,
    paths,
    standIns,
    settings,
    homeName,
    homeDevices,
    workDevices,
    fseventsdWatched,
    supervisor,
    tasks,
    repos,
    inbox,
    leftBehind,
    automaticPlacement,
    build: () => readSelfSourceIdentity(sourceLocation),
    passSteps,
    broadcastEvent,
    notifyFirstmate: (wake, origin) => notifyFirstmate(wake, origin),
  });
  const { fileEvents } = watches;
  late.lowDiskTasks = watches.lowDiskTasks;
  late.holdSeat = (accountId) => firstmate.holdSeatFor(accountId);
  if (!options.paused) {
    scheduler.start(ticker);
    projectFiles.start(ticker);
  }
  // Your asks (docs/task-board.md, "Your asks"), with the tag waits' reader.
  const asks = startHomeAsks({
    tasks,
    taskProtocol,
    supervisor,
    repos,
    sourceLocation,
    starter,
    devices,
    work: workDevices,
    ticker,
    broadcast: broadcastEvent,
  });
  void removeLeftStores(paths.userData, (line) => console.warn(`[infinitary] ${line}`));
  const savedOutsideData = startHomeSavedOutsideData({
    paths,
    outsideReads,
    panelOutside,
    tasks,
    integrations,
    claudeLoginFolders,
    settings,
    firstmate,
    supervisor,
    placed,
    scheduleStore,
    inbox,
    jobs,
    ticker,
  });
  late.savedOutsideData = () => savedOutsideData;
  // Before boot recovery: its cut-off sweep reads accounts through it.
  const { providerViews, computerPort } = startHomeComputerPort({
    own,
    auth,
    claudeBackend,
    forgeSignIns,
    homeQuota,
    settings,
    slots,
    firstmate,
    supervisor,
    emit,
    firstRun: () => firstLaunch.firstRun,
    now: ticker.now,
    tasks,
    workspace,
    policy,
    homeDevices,
    placedCopies: placed.copies,
    saidPolicies,
    newModels: boardNewModels,
    ownFiles: () => files.own,
  });
  late.computerPort = () => computerPort;
  bindHomeFolders({ computerPort, files, repos, projectSetups, homeName });
  if (!options.paused) ticker.start();
  homeJobs.attachOwners({ firstmate, supervisor, broadcastEvent, unaskedStop });
  // Boot recovery (bootRecovery.ts): safe mode, unfinished steer copies, each job end the last
  // run left, then the cut-off, inbox and idle sweeps; supervision-lane wakes go to the first mate.
  const recovered = options.paused
    ? undefined
    : recoverAtBoot({
        enteredSafeMode,
        jobs: jobEnds,
        supervisor,
        inbox,
        sweepRead: startReads.sweep,
        now: ticker.now,
        broadcastEvent,
        tellUnaskedStop: () =>
          unaskedStop?.tell({
            wake: (wake) => firstmate.notifyOp(wake, "agent"),
            broadcastEvent,
          }),
      });
  const { claudeCards, syncClaudeCards, syncSignInAgain } = startHomeAccountCards({
    deviceSignIns,
    computerPort,
    homeRouting,
    tasks,
    placed,
    supervisor,
    ticker,
    broadcastEvent,
    offerAnswers,
    vault,
    homeQuota,
    firstmate,
    scheduleWorkPresentation: (trigger) => late.scheduleWorkPresentation(trigger),
    accountsChanged: () => emit("inf:models:changed", { ok: true }),
  });
  const accountUpkeep = startHomeAccountUpkeep({
    own,
    deviceSignIns,
    computerPort,
    slots,
    flagship,
    broadcastEvent,
    homeDevices,
    placedWork,
    onDeviceCredits: credits.onDeviceCredits,
    scheduleWorkPresentation: (trigger) => late.scheduleWorkPresentation(trigger),
    supervisor,
    deviceSetup,
    syncClaudeCards,
    syncSignInAgain,
    claudeCards,
    ticker,
    quota,
    firstmate,
    reconcileFirstRun: () => late.reconcileFirstRun(),
    step,
  });
  late.workComputers = () => deviceSignIns.deviceIds().map((deviceId) => computerPort.at(deviceId));
  crewTools.attachComputers((machineId) => computerPort.atMachine(machineId));
  firstmate.startDeliveryAtBoot();
  const homeCredits = startHomeCredits({
    homeQuota,
    vault,
    quota,
    deviceSignIns,
    computerPort,
    cards: supervisor.cards.hostCards,
    models: decisions,
    version: host.app.version,
    broadcastEvent,
    offerAnswers,
  });
  credits.attach(homeCredits);
  late.modelNews = accountUpkeep.modelNews;
  const sweeps = accountUpkeep.startSweeps(homeCredits);
  late.onQuotaRefreshed = sweeps.onQuotaRefreshed;
  late.onCatalogSettled = sweeps.onCatalogSettled;
  // The first launch and the startup note (firstLaunch.ts).
  const firstLaunch = startFirstLaunch({
    host,
    paths,
    db,
    standIns,
    settings,
    routing: { firstmateRoutableModels: homeRouting.firstmateRoutableModels, availableModels },
    flagship,
    localOrchestrator,
    vault,
    auth,
    firstmate,
    tasks,
    cards: cardStore,
    repos,
    hasConnections: () => integrations.hasConnections() || devices.mayHoldDevices(),
    supervisor,
    cardDrafts,
    sharing,
    deviceSetup,
    now: ticker.now,
    emit,
  });
  late.reconcileFirstRun = () => firstLaunch.reconcile();
  late.onCardsChanged = () => {
    firstLaunch.cardsChanged();
    // A revision of the card in front reaches a call's voice with its new version.
    calls.cardsChanged();
  };
  late.onCardPlaced = (card) => firstLaunch.cardPlaced(card);
  late.onCaptainTurnAccepted = () => firstLaunch.captainTurnAccepted();
  eventSeam.attachFirstLaunch((taskId) => firstLaunch.crewmateStarted(taskId));
  firstLaunch.begin();
  const stopAccountIntervals = sweeps.startIntervals();
  const observe = startHomeObserve({
    host,
    db,
    tasks,
    settings,
    repos,
    firstmate,
    crewmateTranscript,
    supervisor,
    eventSeam,
  });
  // The daily read of each phone's box of letters (docs/phone-push.md, "Letters").
  if (!options.paused) notifier.start();
  // Boot recovery's idle sweep runs on a turn of its own, after the rest of
  // the start above, and the quota's first reading on the turn after it: the
  // gate sweep and cards a reading moves made the first of those stretches
  // too long on a slow processor (INF-15995). The services return, and the
  // window opens, once both have run, and the start's held presentation pass
  // and board push wait from then.
  await recovered;
  if (!options.paused) {
    await afterDueTimers();
    quota.start();
  }
  presentation.startEnded();
  startTimings.mark("firstmate-wiring");
  startTimings.finish();
  return {
    fileEvents,
    stopAccountIntervals,
    services: {
      ...watches.services,
      askBoard: asks.board,
      stopAsks: asks.stop,
      savedOutsideData,
      providerViews,
      computerPort,
      moveBeforeDisconnect: (key) =>
        claudeCards.disconnect(key, (id) => supervisor.moves.noteDisconnect(id)),
      claudeSignInEnded: claudeCards.signInEnded,
      firstRun: firstLaunch.firstRun,
      observe,
    } satisfies Partial<CoreServices>,
  };
}
