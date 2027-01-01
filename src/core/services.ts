import { join } from "node:path";
import { settingFrom } from "@shared/envSettings";
import { saidLine } from "@shared/i18n/said";
import { speakChoice } from "@shared/i18n/start";
import { closeInterruptedSetups } from "./accounts/clientSetup";
import { sweepAtBoot } from "./bootRecovery";
import { openTaskChannel } from "./browser/homeTaskBrowsers";
import { startPairedBrowsers } from "./browsers/startPairedBrowsers";
import { openHomeCalls } from "./call/homeCalls";
import { homeCallCardDoors } from "./call/homeCardActs";
import { startHomeCardLinks } from "./cardLinks/homeCardLinks";
import type { CoreServiceOptions, CoreServices } from "./coreServices";
import { startCorrections } from "./decisions/startCorrections";
import { startTaskTagger } from "./decisions/taskTagger";
import { CaptainPlaces } from "./devices/captainPlaces";
import { ownComputerName } from "./devices/computerName";
import { homeDeviceServices, startHomeDevices } from "./devices/homeDevices";
import { homeSourceOf, ownSourceLocation, starterBuild } from "./devices/sourceArchive";
import type { CoreEventSink } from "./events";
import { startHomeFeedback } from "./feedback/feedbackHost";
import { homeCardFileReads } from "./files/cardFileReads";
import { startHomeFiles } from "./files/homeFiles";
import { startHomeSignIns } from "./forge/signInValues";
import { openHomeCrewReach } from "./homeCrewReach";
import { sweepHomeContainers } from "./homeMove/joinedContainers";
import { startHomeNotifier } from "./homeNotifier";
import { startHomeProjects } from "./homeProjects";
import { openHomeRecord } from "./homeRecord";
import { openHomeStart } from "./homeStart";
import { endHomeStart } from "./homeStartEnd";
import { startHomeWork } from "./homeWork";
import { openHomeHooks } from "./hooks/openHomeHooks";
import type { HostCapabilities } from "./host";
import { type KeysReady, keysReadyGate } from "./integrations/keysReady";
import { startHomeKnowledge } from "./knowledge/homeKnowledge";
import { homeSharedCopies } from "./listings/homeSharedCopies";
import { SETTINGS_READ_GAP_TICKS } from "./models/accountStore";
import { CardDrafts } from "./orchestrator/cardDrafts";
import type { CrewSupervisor } from "./orchestrator/crewSupervisor";
import { confirmEarlierDirections } from "./orchestrator/directionsUpgrade";
import type { FirstmateAgent } from "./orchestrator/firstmateAgent";
import { startHomeAutomation } from "./orchestrator/homeAutomation";
import { startHomeChangeDelivery } from "./orchestrator/homeChangeDelivery";
import { startHomeCrew } from "./orchestrator/homeCrew";
import { attachHomeCrewDevices } from "./orchestrator/homeCrewDevices";
import { openHomeCrewTools } from "./orchestrator/homeCrewTools";
import { startHomeDirectionCards } from "./orchestrator/homeDirectionCards";
import { startHomeFirstmate } from "./orchestrator/homeFirstmate";
import { openHomeInbox } from "./orchestrator/homeInbox";
import { settleRestoredCards } from "./orchestrator/homeRestoredCards";
import { startHomeSeat } from "./orchestrator/homeSeat";
import { homeWorkCapacity } from "./orchestrator/homeWorkCapacity";
import { OfferAnswers } from "./orchestrator/offerAnswers";
import { TheirStories } from "./orchestrator/theirStory";
import { printSlowPass } from "./orchestrator/ticker";
import type { TypedWake } from "./orchestrator/wakes";
import { WatchGate } from "./orchestrator/watchGate";
import { crewmateCardPicturesDir, crewmateSessionsDir } from "./paths";
import { watchHomeLaunch } from "./personal/homeLaunchWatch";
import { containerAppsOf } from "./placed/containerApps";
import { startHomeAutomaticPlacement } from "./placed/homeAutomaticPlacement";
import { servePlacedToCrew } from "./placed/homePlacedCrew";
import { startHomePlacedSessions } from "./placed/homePlacedSessions";
import { removeInterruptedReturns } from "./placed/recordCopy";
import { startHomePlugins } from "./plugins/homePlugins";
import { createMediatedFetch } from "./plugins/mediatedFetch";
import { actionGateAtHome } from "./policy/actionGateAtHome";
import type { ActionGate } from "./policy/actionGateService";
import { crewApprovals } from "./policy/crewApprovals";
import { startLocalYes } from "./policy/localYesWiring";
import { type BudgetCopy, budgetCopiesOf } from "./quota/budgetRows";
import { lateHomeCredits } from "./quota/homeCredits";
import { startHomeQuotaReadings } from "./quota/homeQuotaReadings";
import { restClock } from "./restClock";
import { startHomeRouting } from "./routing/homeRouting";
import { PlacedWorkScores } from "./routing/placedWork";
import { startHomeSecrets } from "./secrets/homeSecrets";
import { readSelfSource } from "./selfSource/resolve";
import { SessionBinder } from "./session/binding";
import { startHomeSessionFactories } from "./session/homeSessionFactories";
import type { SessionFactories } from "./session/session";
import { startHomeSharing } from "./sharing/homeSharing";
import { newestProvider, OutputReports } from "./sharing/outputReport";
import { ActivityStore } from "./storage/activityStore";
import { usageReads } from "./storage/homeUsage";
import { OnDisk } from "./storage/onDisk";
import { tasksWithPendingAwayCopies } from "./storage/savedWork";
import { startHomeTailscale } from "./tailscale/homeTailscale";
import { startHomeLeftovers } from "./tasks/homeLeftovers";
import { startHomeTaskFiles } from "./tasks/homeTaskFiles";
import { attachCrewFacts } from "./tasks/homeTaskProtocol";
import { startHomeWorkPresentation } from "./tasks/homeWorkPresentation";
import { HomeAdminSteps } from "./terminalStep/homeAdminSteps";
import { startTerminalSteps } from "./terminalStep/startTerminalSteps";
import { homeTerminals } from "./terminals/terminalRoutes";
import { DEV_STARTER_SETTING, readStarterSession } from "./update/devStarter";
import { startHomeUpdateChecker } from "./update/homeUpdateChecker";
import { UnsentWords } from "./update/unsentWords";

/**
 * Boot order belongs here; only `host` and `emit` cross the boundary to the
 * desktop shell, keeping the core independent of Electron (docs/architecture.md §17).
 */
export async function createServices(
  host: HostCapabilities,
  emit: CoreEventSink,
  options: CoreServiceOptions = {},
): Promise<CoreServices> {
  const keysReady = keysReadyGate();
  // A start that fails answers the connection calls waiting on it, so none waits forever.
  return buildServices(host, emit, options, keysReady).catch((caught: unknown) => {
    keysReady.end();
    throw caught;
  });
}

async function buildServices(
  host: HostCapabilities,
  emit: CoreEventSink,
  options: CoreServiceOptions,
  keysReady: KeysReady,
): Promise<CoreServices> {
  const start = await openHomeStart({ host, emit, options, slots: () => slots });
  const { startTimings, paths, standIns, policy, saidPolicies, devicePolicy } = start;
  const { claudeWorkSettings, auth, own, claudeLoginFolders, db, late } = start;
  const { vault, served, readStale, antigravity } = own;
  const record = await openHomeRecord({ host, emit, ...start });
  const { ledger, recordReader, runbookSource, workspace, settings, runbooks, repos } = record;
  const { pluginRecords, projectRunbooks, projectPanels, fseventsdWatched, beforeAct } = record;
  const { forges, forgeSignIns, forgeFor, gitRoute, ticker, passSteps, step, tasks } = record;
  const { agentSql, cardStore, preferences } = record;
  // Boot recovery and the inbox below word their turns in the captain's choice.
  await speakChoice(settings.getAppearance().language, options.computerLanguage);
  if (!options.paused) closeInterruptedSetups(tasks);
  const sharing = startHomeSharing({ host, settings, emit, tasks, policy, standIns });
  const { launchWatch, enteredSafeMode, personalPanelsEnabled } = watchHomeLaunch({
    settings,
    standIns,
    preferences,
  });
  const activity = new ActivityStore(db);
  const knowledge = startHomeKnowledge({
    db,
    paths,
    repos,
    tasks,
    closingResolutionOf: (taskId) => late.closingResolutionOf(taskId),
    broadcastEvent: (event) => broadcastEvent(event),
    now: ticker.now,
  });
  const { saved: onDisk } = new OnDisk(() => [db, knowledge.openConnection()]);
  record.services.settledBeforeAct.keptOnDisk(onDisk);
  const inbox = openHomeInbox({ db, now: ticker.now, standIns });
  confirmEarlierDirections({ directions: knowledge.directions, inbox, cards: cardStore });
  // This run's note, and what reads how the run before it ended.
  const work = startHomeWork({
    host,
    emit,
    options,
    ...start,
    ...record,
    sharing,
    activity,
    inbox,
    slots: () => slots,
  });
  const { runNote, org, eventSeam, broadcastEvent } = work;
  const { crewRecords, crewmateTranscript, timeline, taskProtocol, taskFacts, taskReads } = work;
  const { jobs, jobEnds, shellGroups } = work;
  const yesAtHome = startLocalYes({
    paths,
    host,
    policy,
    emit,
    shellGroups,
    devices: () => devices,
  });
  let sayOnCall: (askId: string, words: string) => boolean = () => false;
  const placedWork = new PlacedWorkScores(
    db,
    settings,
    host.recordProcess ? (input) => recordReader.placed(input) : undefined,
  );
  // A home connection's copies on computers that run work count against its
  // one budget and are routed there by it (docs/quota.md, "A spending budget").
  let budgetCopies: () => BudgetCopy[] = () => [];
  // The quota sensor, its catalog and the readings sessions push (docs/quota.md).
  const { homeQuota, laidBudgets } = startHomeQuotaReadings({
    paths,
    standIns,
    db,
    placedWork,
    settings,
    own,
    auth,
    ticker,
    step,
    emit,
    onRefreshed: () => {
      late.onQuotaRefreshed();
      late.reconcileFirstRun();
    },
    copies: () => budgetCopies(),
    computers: () => late.workComputers(),
  });
  const { quota, recordClaudeRateLimit, noteCutOff } = homeQuota;
  const quotaCatalogModels = homeQuota.catalogModels;
  // The run-out cards and saved-reset use (docs/quota.md); attached once the
  // card stack and the computers' sign-ins exist.
  const credits = lateHomeCredits();
  // The crew's approval mode on each computer (docs/managed-policy.md, "Approval modes").
  const crewApproval = crewApprovals({
    homePolicy: () => policy.current(),
    saidPolicy: (deviceId) => saidPolicies.of(deviceId),
    pick: () => settings.getCrewApprovalMode(),
  });
  const homeRouting = startHomeRouting({
    onSpentAt: credits.onSpentAt,
    onCreditsAt: credits.onCreditsAt,
    servedStarters: own.servedStarters,
    settings,
    vault,
    served,
    auth,
    quota,
    placedWork,
    ledger,
    tasks,
    contained: (taskId) => tasks.placement.runsInOf(taskId),
    // A resume or pick on a computer that runs work narrows its last report once per run of reads.
    readFacts: (read) => tasks.readProjection(read),
    ticker,
    say: (line) => broadcastEvent({ type: "firstmate_note", ...saidLine(line) }),
    computerName: (deviceId) => devices.list().find((each) => each.id === deviceId)?.name,
  });
  const { availableModels, slots, router } = homeRouting;
  const homeFactories = startHomeSessionFactories({
    paths,
    version: host.app.version,
    clock: ticker,
    jobs,
    vault,
    served,
    antigravity,
    loginFolders: claudeLoginFolders,
    recordClaudeRateLimit: (accountId, reading) => recordClaudeRateLimit(accountId, reading),
    homeQuota,
    addBypassCard: () => supervisor.cards.hostCards.addClaudeBypassCard(),
    ...(claudeWorkSettings ? { resolveWorkSettings: claudeWorkSettings } : {}),
  });
  const sessionFactories: SessionFactories = org.telemetry.factories(homeFactories);
  // A clean copy `pnpm dev`'s starter started names its commit (docs/alpha.md, "Updates from source").
  const starterDir = host.app.packaged ? undefined : settingFrom(process.env, DEV_STARTER_SETTING);
  const starter = starterDir ? readStarterSession(starterDir.trim()) : null;
  startTimings.mark("stores-quota");
  const sourceComputer = await ownComputerName({ packaged: host.app.packaged, env: process.env });
  // The home's devices, each named where they are taken apart below (docs/devices.md).
  const homeDevices = await startHomeDevices({
    ownName: sourceComputer,
    host,
    paths,
    standIns,
    policy,
    repos,
    fseventsdWatched,
    keepsStable: (deviceId) => saidPolicies.of(deviceId)?.effective.updateChannel === "stable",
    tasks,
    shellGroups,
    emit,
    broadcastEvent,
    // A computer's Codex and Grok lists are judged by this Mac's rail.
    protectedIds: (providerId) => slots.protectedIds(providerId),
    laid: laidBudgets,
    // Late-bound: the board's presentation refresh is set up with the crew below.
    scheduleWorkPresentation: () => late.scheduleWorkPresentation("devices"),
    someoneAnywhere: () => late.someoneAnywhere(),
    step,
    // The build this Mac runs, which each computer is matched to (docs/devices.md, "Matching the home's build").
    ...(starter ? { homeBuild: starterBuild(starter) } : {}),
  });
  startTimings.mark("devices");
  const paired = startPairedBrowsers(
    { paths, app: host.app, standIns, policy, emit, pairing: homeDevices.pairing },
    { localYes: yesAtHome.localYes, computer: homeDevices.computer },
  );
  const {
    work: workDevices,
    loadLine,
    sampleHere,
    scheduler: loadScheduler,
    computerLoads,
    pairing: devices,
    reachOf,
    signIns: deviceSignIns,
  } = homeDevices;
  budgetCopies = () => deviceSignIns.view().flatMap((computer) => budgetCopiesOf(computer.signIns));
  const deviceById = (id: string) => devices.list().find((device) => device.id === id);
  // A phone that left the list drops its Diagnostics install ID
  // (docs/sharing.md, "A phone's events"); an unreadable list drops none.
  const keepPhones = () => {
    if (devices.readable()) sharing.keepPhones((deviceId) => devices.holds(deviceId));
  };
  keepPhones();
  devices.subscribe(keepPhones);
  const { tailscale, stopTailscalePolicy } = startHomeTailscale({
    policy,
    paths,
    host,
    devices,
    computerName: () => devices.names.own() ?? sourceComputer,
    emit,
  });
  paired.pairedBrowsers.attachBuiltIn(tailscale);
  late.readTaskFacts = (read) =>
    settings.readProjection(() =>
      repos.readProjection(() =>
        devices.readProjection(() =>
          deviceSignIns.readProjection(() =>
            computerLoads.readProjection(() => knowledge.directions.readProjection(read)),
          ),
        ),
      ),
    );
  const homeOwn = openHomeHooks(settings, paths.userData, repos, ticker.now, policy);
  try {
    await removeInterruptedReturns(
      tasksWithPendingAwayCopies(db).map((taskId) => crewmateSessionsDir(paths, taskId)),
      (error) =>
        console.warn("[record copy] could not remove interrupted returning history:", error),
    );
  } catch (error) {
    console.warn("[record copy] could not find interrupted returns:", error);
  }
  const placed = startHomePlacedSessions({
    tasks,
    paths,
    beforeAct,
    onDisk,
    homeDevices,
    browsers: () => late.browsersThere,
    copyReturnedRecord: (...record) => late.savedOutsideData().copyReturnedRecord(...record),
    sessionFactories,
    repos,
    workspace,
    // The crew is not built yet; its repair path is needed only when a branch is refused.
    folderMissing: (repoId, taskId): string =>
      supervisor.inPlaceWork.folderMissing(repoId, "branch-home", tasks.get(taskId)),
    quotaCatalogModels,
    scheduleWorkPresentation: () => late.scheduleWorkPresentation("device-reach"),
    broadcastEvent,
    now: ticker.now,
    homePersonalSet: homeOwn.homePersonalSet,
    // A task there binds the account the one account rule picks there.
    selectors: () => homeRouting.selectors,
    policyOf: devicePolicy,
    saidPolicies,
  });
  homeRouting.attachComputerSignIns(deviceSignIns);
  /**
   * A crewmate's account to its binding: the account's own Pi runtime, or
   * the machine's Claude login, by the account's provider. Direct injection
   * (broker phase 4): exactly one store in reach.
   */
  const crewBinder = new SessionBinder({
    runtimeFor: (accountId) => vault.runtimeFor(accountId),
    baseRuntime: auth.modelRuntime,
  });
  const { usageRoutes, usageStore, costLimitStore, appCostLimitView, recordUsage, ...usage } =
    org.usage(db, crewmateTranscript, eventSeam, {
      appLimit: () => settings.getTaskCostLimit(),
      projectLimit: (repoId) => repos.get(repoId)?.costLimit,
      records: recordReader,
      spent: homeQuota.noteSpend,
    });
  taskFacts.cost = usage.taskCostOf;
  const homeName = (): string => devices.names.own() ?? sourceComputer;
  const { notifier, someoneHere } = startHomeNotifier({
    host,
    settings,
    devices,
    relayUrl: standIns.pushRelayUrl,
    remoteAccessSignal: () => policy.remoteAccessSignal(["phones"]),
    browsers: paired.browserPushes,
    tasks,
    repos,
    cardStore,
    stack: () => supervisor.cards.ended.stack(),
    board: () => taskProtocol.builtBoard(),
    homeName,
  });
  late.atHome = () => someoneHere.atHome();
  late.someoneAnywhere = () => someoneHere.anywhere();
  const sourceLocation = ownSourceLocation(host.app, sourceComputer, starter);
  const source = () => readSelfSource(sourceLocation);
  const selfSourceDir = runbookSource;
  // What someone else's Infinitary wrote about their pull request (docs/forge.md, "Someone else's own story").
  const theirStories = new TheirStories({
    dir: (taskId) => crewmateCardPicturesDir(paths, taskId),
    ...(host.mediaProbe ? { probe: host.mediaProbe } : {}),
  });
  const { changeDelivery, githubGateway, ...ownBatches } = startHomeChangeDelivery({
    step,
    holdUpdates: () => late.holdUpdates(),
    tasks,
    repos,
    forgeFor,
    accountForge: forges.accountForge,
    accountOfSignIn: (key) => forges.signIns.userOf(key),
    directions: knowledge.directions,
    placed,
    paths,
    workspace,
    runbooks,
    ticker,
    inbox,
    broadcastEvent,
    beforeAct,
    boardRows: () => taskProtocol.builtBoard()?.tasks ?? null,
    forgeAccounts: (at) => forges.signIns.accounts(at),
    theirStories,
    gitCreated: gitRoute.endpoint,
    later: {
      supervisor: () => supervisor,
      firstmate: () => firstmateForSeat,
      projectContributions: () => projectContributions,
    },
  });
  // The home's action gate, built once the decision models exist below.
  let actionGate: ActionGate;
  const reach = await openHomeCrewReach({
    host,
    emit,
    keysReady,
    ...start,
    ...record,
    ...work,
    personalPanelsEnabled,
    knowledge,
    quota,
    noteCutOff,
    crewApproval,
    homeRouting,
    sessionFactories,
    workDevices,
    loadLine,
    sampleHere,
    devices,
    placed,
    usageRoutes,
    recordUsage,
    selfSourceDir,
    githubGateway,
    actionGate: () => actionGate,
    supervisor: () => supervisor,
  });
  const { personalStore, axiBinDir, secretKeys, integrationKeys, cloud, environments } = reach;
  const { integrations, integrationInbox, panelAsks, outsideReads, moveIntegrationKeys } = reach;
  const { onConnectionsChanged, onRowsChanged, homePersonal, personal, panelMounts } = reach;
  const { decisions, moveDecisionKeys, programQuestions, classifier } = reach;
  const { browserData, readBrowsers, browserDisabled } = reach;
  const taskCommands = await openTaskChannel({
    // A journey's channel that does not open is one with no command process to open it with.
    host: standIns.taskChannelRefused ? { app: host.app } : host,
    paths,
    axiBinDir,
    tasks,
    jobs,
    shellGroups,
    browsers: browserData,
    browserDisabled,
    onDisk,
  });
  taskFacts.browserDisabled = browserDisabled;
  taskFacts.browser = (taskId) => readBrowsers()?.fact(taskId);
  startTimings.mark("task-channel");
  // Files on the captain's other computers, for every crewmate (docs/files.md).
  const files = startHomeFiles({
    paths,
    homeName,
    homeOwnName: sourceComputer,
    machines: placed,
    onThisMac: (deviceId) => devices.onThisMac(deviceId),
    work: workDevices,
    tasks,
    crew: () => supervisor,
    ...(host.setAsideProcess ? { setAsideProcess: host.setAsideProcess } : {}),
  });
  // A computer connected on an older Firstmate takes no new work: answered
  // by the devices list, which is made after the supervisor.
  const { takesNoWorkUntilUpdated } = homeDevices;
  const { placement: automaticPlacement, directed: computerDirections } =
    startHomeAutomaticPlacement({
      homeDevices,
      tasks,
      router,
      repos,
      quotaCatalogModels,
      slots,
      laid: laidBudgets,
      homeRouting,
      supervisor: () => supervisor,
      forgeSignIns,
      projectReading: forges.projectReading,
      homeName,
      decisions,
      knowledge,
      places: { environments, cloud },
    });
  const { keptRunning, leftoverPrograms, leftBehind } = startHomeLeftovers({
    paths,
    keptJobs: placed.keptJobs,
    tasks,
    workDevices,
    devices,
    homeName,
    runs: () => loadLine.snapshot().runs,
    environments,
  });
  // Where the captain's input comes from, for a crewmate's card that needs
  // them at a named computer (docs/devices.md, "Where the captain is").
  const captainPlaces = new CaptainPlaces({
    devices: () => devices.list(),
    homeName,
    now: ticker.now,
    onPhone: () => emit("inf:window:captain-on-phone", {}),
  });
  // What a /feedback report's command reads and keeps (docs/feedback.md).
  const feedbackHost = startHomeFeedback({
    host,
    computerName: sourceComputer,
    chosenName: () => devices.names.own(),
    computers: () => computers,
    vault,
    repos,
    forgeSignIns,
    accountForge: forges.accountForge,
    secrets: () => secrets,
    integrations,
    tasks,
    timeline,
    githubGateway,
  });
  // What the share command and Settings' Share reach (docs/listing-share.md).
  const shares = homeSharedCopies({
    db,
    paths,
    builtinRunbooksDir: join(runbookSource, "resources/runbooks"),
    runbooks,
    forgeSignIns,
    accountForge: forges.accountForge,
    githubGateway,
    held: feedbackHost.held,
    drawPreview: host.panelPreviewer,
    tasks,
    personal,
    ticker,
    crew: () => supervisor,
  });
  const { shareHost, sharedCopies, newVersions } = shares;
  // A call's voice reads the card in front with its picks, so a change to its draft reaches the call too.
  let draftChanged = () => {};
  const cardDrafts = new CardDrafts(db, (draft) => {
    emit("inf:cards:draft", draft);
    draftChanged();
  });
  // The crew's web search, pictures and videos, on the person's own accounts and keys.
  const crewTools = openHomeCrewTools({
    host,
    paths,
    standIns,
    integrationKeys,
    settings,
    vault,
    sessionFactories,
    crewBinder,
    homeRouting,
    quota,
    placed,
    deviceSignIns,
    recordUsage,
  });
  const { webSearchKeys, webSearch, images, videos } = crewTools;
  // The crew's restore draws each open merge card's project-files line, which
  // names rules the scheduler keeps, but startHomeAutomation makes the
  // scheduler only once the supervisor exists: until then the line names each
  // rule by its file, and reading the scheduler itself would fail the start.
  let automationScheduler: ReturnType<typeof startHomeAutomation>["scheduler"] | undefined;
  actionGate = actionGateAtHome(tasks, crewApproval, crewRecords, decisions);
  const watchGate = new WatchGate(forges.calls);
  const supervisor: CrewSupervisor = startHomeCrew({
    theirStories,
    newVersions: (card) => newVersions.of(card),
    boardTasks: async () => (await taskProtocol.boardRead()).tasks,
    onSpentAt: credits.onSpentAt,
    watchGate,
    actionGate,
    webSearch,
    images,
    videos,
    captainPlaces,
    decisions,
    tasks,
    automaticPlacement,
    host,
    programQuestions,
    slots,
    settings,
    ...homeOwn,
    runbooks,
    sourceLocation,
    sessionFactories,
    placed,
    takesNoWorkUntilUpdated,
    reachOf,
    homeDevices,
    crewBinder,
    vault,
    classifier,
    workspace,
    gitCreated: gitRoute.endpoint,
    prepareReturnedFiles: (taskId, restore) =>
      late.savedOutsideData().prepareReturnedFiles(taskId, restore),
    repos,
    crewRecords,
    ...taskReads,
    cardStore,
    knowledge,
    inbox,
    router,
    auth,
    selectors: homeRouting.selectors,
    recordReader,
    noteCutOff,
    agentSql,
    costLimitStore,
    recordUsage,
    usageStore,
    paths,
    ticker,
    credentialHealth: own.health,
    forgeSignIns,
    jobs,
    jobEnds,
    computerLoads,
    ledger,
    changeDelivery,
    integrations,
    githubGateway,
    panelAsks,
    ...ownBatches,
    forgeFor,
    leftoverPrograms,
    step,
    homePersonal,
    readBrowsers: () => browserData,
    browserDisabled,
    onDisk,
    crewApproval,
    taskCommands,
    feedback: feedbackHost,
    share: shareHost,
    leftBehind,
    loadLine,
    loadScheduler,
    environments,
    cloud,
    files,
    availableModels,
    quota,
    broadcastEvent,
    scheduleWorkPresentation: () => late.scheduleWorkPresentation("crew"),
    // A crewmate's client, or the computer running it, counts its background work through this.
    crewCountsPass: () => {
      late.crewCountsPass();
      late.awakeBackgroundMoved();
    },
    notifier,
    cardDrafts,
    emit,
    onCardsChanged: () => late.onCardsChanged(),
    onCardPlaced: (card) => late.onCardPlaced(card),
    later: {
      projectContributions: () => projectContributions,
      secrets: () => secrets,
      secretBrings: () => secretBrings,
      fileRules: (repoId) => automationScheduler?.fileRules(repoId) ?? [],
      projectRunbooks,
      projectPanels,
      port: () => late.computerPort(),
      firstmate: () => firstmate,
    },
  });
  attachCrewFacts(taskFacts, supervisor, computerLoads);
  onConnectionsChanged(() => supervisor.integrationAsks.withdrawReplaced());
  // An account, its pause, a yes or a limit changed: a task waiting for a cloud sandbox may start now.
  onRowsChanged(() => supervisor.starts.cloud.recheck());
  late.closingResolutionOf = (taskId) => supervisor.cards.newestResolutionForTask(taskId);
  const { secrets, secretBrings } = startHomeSecrets({
    host,
    paths,
    placed,
    beforeAct,
    supervisor,
    tasks,
    projects: repos,
    environments,
    emit,
    homeName,
    deviceById,
    homeDevices,
    broadcastEvent,
    alwaysOff: () => policy.current().effective.disableSecretsWithoutAsking === true,
    pageKeys: () => readBrowsers()?.pageKeys,
    integrations,
    rules: () => automationScheduler?.rules(),
  });
  secretKeys.attach(secrets);
  // The keys an earlier version kept outside Secrets, a Google sign-in's, an
  // MCP server's or a decision model's, move into it now, and the integration
  // keys an earlier run was still ending leave it.
  void moveIntegrationKeys();
  void moveDecisionKeys();
  // Each sign-in where projects live keeps its token in Secrets from now on,
  // and one an earlier version kept in its own file moves in at an unpaused
  // start (`startHomeSignIns` says why a paused one waits). With no native
  // store each file keeps its own token (docs/forge.md, "Where a sign-in is kept").
  if (host.secrets)
    startHomeSignIns(forgeSignIns, integrationKeys, host.secrets.standbyLock, !!options.paused);
  // Connection calls and looks made since the panels started waited for this.
  keysReady.open();
  taskFacts.workPosture = (record) => supervisor.postures.workPosture(record);
  taskFacts.waitFacts = (record) => supervisor.postures.workWaitFacts(record);
  const presentation = startHomeWorkPresentation({
    tasks,
    taskProtocol,
    broadcastEvent,
    measurePass: printSlowPass,
    step,
    passSteps,
    eventSeam,
    inbox,
    ticker,
  });
  const { workPresentation } = presentation;
  late.holdUpdates = presentation.holdUpdates;
  late.scheduleWorkPresentation = presentation.scheduleWorkPresentation;
  late.crewCountsPass = presentation.crewCountsPass;

  settleRestoredCards({ supervisor, notifier, runNote, homeName, integrationInbox });
  const { pluginInstaller, listings, removePanel, removeRunbook, added } = await startHomePlugins({
    pluginRecords,
    runbooks,
    projectRunbooks,
    projectPanels,
    paths,
    personalStore,
    supervisor,
    broadcastEvent,
    personal,
    preferences,
    tasks,
    ticker,
    sharing: {
      listUrl: standIns.listingsUrl,
      made: { ...shareHost, links: () => sharedCopies.links() },
      counter: sharing,
    },
    addedChanged: () => emit("inf:settings:added:changed", {}),
    listRead: () => void newVersions.refresh(),
  });
  shares.start(listings);
  startTimings.mark("crew-plugins");
  const { projectContributions, projectSetups, projectChanges, teamQueueLeft } = startHomeProjects({
    repos,
    tasks,
    devices: () => devices.list(),
    forgeFor,
    supervisor,
    broadcastEvent,
    emit,
    onDisk,
    notify: (notice) => firstmateForSeat?.notifyOp(notice, "agent"),
    // The scheduler starts below; a move card is only asked for later.
    scheduler: () => scheduler,
    projectRunbooks,
    projectPanels,
    workspace,
    batchNames: ownBatches.batchNames,
  });
  // A sign-in where projects live, as the captain meets it (PR 1.2), and
  // the first read of every sign-in, below the UI.
  forges.attachCrew({
    supervisor,
    tasks,
    broadcastEvent,
    settings,
    resumeProjectSetups: (host) => projectSetups.resumeAfterSignIn(host),
  });
  // The quiet-crewmate watchdog (P4): a stalled turn surfaces instead of
  // spinning forever; escalation only, never an automatic interrupt.
  supervisor.watch.startWatchdog(ticker, restClock.every);
  servePlacedToCrew({ placed, supervisor, workDevices, ticker, leftovers: leftoverPrograms });
  // Your devices and staying awake while the crew works, now that the supervisor holds the stack.
  const { awake, computers, deviceSetup, settingPress } = attachHomeCrewDevices({
    host,
    tasks,
    jobs,
    supervisor,
    decisions,
    knowledge,
    workDevices,
    homeName,
    deviceById,
    homeDevices,
    placed,
    keptRunning,
    repos,
    ticker,
    awakeStarted: (started) => {
      late.awakeBackgroundMoved = started.backgroundMoved;
    },
  });
  const directionCards = startHomeDirectionCards({ knowledge, tasks, supervisor });
  sweepAtBoot({ supervisor, workspace, now: ticker.now, version: host.app.version });
  void sweepHomeContainers({ environments, tasks, homeData: paths.userData });
  // What a closed task left on disk goes on its owners' clocks (docs/task-retention.md).
  const keptFiles = startHomeTaskFiles(homeDevices, homeName, supervisor, jobs, {
    paths,
    tasks,
    placed,
    workspace,
    leftoverPrograms,
    ticker,
    settings,
    outsideReads,
    holds: recordReader.available
      ? (candidates) => recordReader.retentionHolds(candidates)
      : undefined,
    awayCopies: () => tasksWithPendingAwayCopies(db),
  });
  let firstmateForSeat: FirstmateAgent | undefined;
  const { flagship, localOrchestrator, localSeat } = await startHomeSeat({
    host,
    paths,
    settings,
    vault,
    quota,
    baseRuntime: auth.modelRuntime,
    ledger,
    broadcastEvent,
    firstmate: () => firstmateForSeat,
  });
  startTimings.mark("local-orchestrator");
  // Persistent cron prompts (R3) wake the first mate through the inbox, late-bound as it is built
  // below; the scheduler follows each delivery's row, and runbooks bring the heartbeat's rule.
  let notifyFirstmate: (wake: TypedWake, origin: "scheduled") => number | null = () => null;
  // One home record of declined app-raised offers, written only by SettingsStore (INF-9313 part 2).
  const offerAnswers = new OfferAnswers(settings, ticker.now);
  supervisor.hostOps.setDeclineOffer((arg) => {
    offerAnswers.recordFromArg(arg);
  });
  const { scheduleStore, eventScreenOffer, scheduler, letRowsWait, projectFiles } =
    startHomeAutomation({
      db,
      decisions,
      supervisor,
      broadcastEvent,
      notifyFirstmate: (wake, origin) => notifyFirstmate(wake, origin),
      inbox,
      now: ticker.now,
      tasks,
      integrations,
      integrationInbox,
      runbooks,
      projectRunbooks,
      projectPanels,
      repos,
      defaultBranchHead: (repoDir, fetch) => workspace.projectFilesHead(repoDir, fetch),
      offerAnswers,
      capacity: homeWorkCapacity({ homeQuota, placed, computerLoads, homeName, workDevices }),
      watchGate,
    });
  automationScheduler = scheduler;
  // Restored cards drew their project-files lines before the rules had names.
  supervisor.cards.refreshSettleFacts();
  const decisionUses = { db, tasks, models: decisions, settings, ticker };
  const corrections = startCorrections({
    ...decisionUses,
    inbox,
    cards: cardStore,
    supervisor,
    knowledge,
    repos,
  });
  const tagging = startTaskTagger({ ...decisionUses, broadcastEvent });
  const unsentWords = host.unsentWords ?? new UnsentWords();
  const updateChecker = startHomeUpdateChecker({ host, supervisor, policy, words: unsentWords });
  // The first mate's allowance line names every computer's accounts; the port is built after it.
  const firstmate = startHomeFirstmate({
    step,
    onDisk,
    corrections,
    decisions,
    workDevices,
    updates: updateChecker,
    computers,
    ownKeyAt: (address) => devices.ownKeyPlacedIn(address),
    homeComputerName: homeName,
    host,
    standIns,
    runbooks,
    paths,
    inbox,
    ticker,
    settings,
    onCaptainTurnAccepted: () => late.onCaptainTurnAccepted(),
    sayOnCall: (askId, words) => sayOnCall(askId, words),
    lowDiskTasks: async (computerId) => late.lowDiskTasks?.now(computerId),
    forges,
    integrations,
    secrets,
    sharing,
    auth,
    flagship,
    quota,
    antigravity,
    vault,
    setKeepGoingOnCredits: credits.setKeepGoingOnCredits,
    redeemSavedReset: credits.redeemSavedReset,
    setUseSavedResets: credits.setUseSavedResets,
    savedResetsSpent: credits.savedResetsSpent,
    broadcastEvent,
    turnTold: (turn) => emit("inf:firstmate:turn", { turn }),
    sessionFactories,
    localSeat,
    routing: homeRouting,
    slots,
    homeQuota,
    repos,
    supervisor,
    tasks,
    batches: ownBatches.batches,
    knowledge,
    scheduler,
    letRowsWait,
    keptJobs: placed.keptJobs,
    selfSourceDir,
    source,
    sourceLocation,
    noteCutOff,
    agentSql,
    recordUsage,
    usageStore,
    ledger,
    preferences,
    personal,
    pluginInstaller,
    panelMounts,
    projectSetups,
    projectChanges,
    settingPress,
    directionCards,
  });
  firstmateForSeat = firstmate;
  notifyFirstmate = (wake, origin) => firstmate.notifyOp(wake, origin);
  homePersonal.attachFirstmate((wake) => firstmate.notifyOp(wake, "agent"));
  // A call with the first mate (docs/live-voice.md): its voice, its key and its bridge to the turn.
  const { liveVoice, voiceSamples, calls } = openHomeCalls({
    build: host.app,
    settings,
    keys: integrationKeys,
    vault,
    bindAccount: (accountId, providerId) => crewBinder.bindAccount(accountId, providerId),
    firstMate: () => firstmate,
    card: (cardId) => cardStore.get(cardId),
    ...homeCallCardDoors({ supervisor, drafts: cardDrafts, tasks }),
    onEvent: eventSeam.listen,
    recordUsage,
    deviceName: (id) =>
      id === undefined
        ? homeName()
        : (deviceById(id) ?? paired.pairedBrowsers.view().browsers.find((one) => one.id === id))
            ?.name,
    tellViews: (now) => emit("inf:call:now", now),
    standIns,
  });
  sayOnCall = (askId, words) => calls.say(askId, words);
  draftChanged = () => calls.cardsChanged();
  homeDevices.cardAdds.attach((wake) => firstmate.notifyOp(wake, "agent"));
  const homeUse = { homeName, tasks, supervisor, devices, workDevices, standIns };
  // Cards shared as links (docs/card-links.md): built, sealed and sent here, whichever window asked.
  const { cardLinks, cardLinkInput } = startHomeCardLinks({
    ...homeUse,
    db,
    paths,
    emit,
    policy,
    cardStore,
    host,
    sourceComputer,
    sharing,
    directionCards,
  });
  const terminals = homeTerminals(workDevices, devices);
  const terminalSteps = startTerminalSteps({
    ...homeUse,
    terminals,
    tell: (wake) => firstmate.notifyOp(wake, "agent"),
  });
  const end = await endHomeStart({
    host,
    emit,
    options,
    ...start,
    ...record,
    ...work,
    ...reach,
    sharing,
    enteredSafeMode,
    inbox,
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
  });
  return {
    paths,
    containerApps: (deviceId, more) =>
      containerAppsOf(deviceId, {
        ...(more && { more }),
        fact: (runtime) => environments.fact(runtime),
        work: workDevices,
      }),
    someoneHere,
    unsentWords,
    recordDatabase: db,
    ...start.services,
    ...record.services,
    ...work.services,
    ...reach.services,
    ...end.services,
    onDisk,
    cardFiles: homeCardFileReads((cardId) => cardStore.get(cardId), paths, files),
    cardDrafts,
    captainPlaces,
    setKeepGoingOnCredits: credits.setKeepGoingOnCredits,
    setBudget: (accountId, budget) => homeQuota.setBudget(accountId, budget),
    redeemSavedReset: credits.redeemSavedReset,
    setUseSavedResets: credits.setUseSavedResets,
    flagship,
    scheduler,
    projectFiles,
    localYes: yesAtHome.localYes,
    hooks: homeOwn.homeHooks,
    availableModels,
    slots,
    eventScreenOffer,
    corrections,
    tagging,
    stopLivenessSweep: () => {
      awake.stop();
      start.stopPolicyPush();
      const browsersSaved = paired.stopPairedBrowsers();
      yesAtHome.stop();
      stopTailscalePolicy();
      if (!options.policy) policy.stop();
      end.stopAccountIntervals();
      // The daily read of each phone's box of letters (docs/phone-push.md, "Letters"), and every card notice
      // still held or due a later try, which would read the record this quit closes.
      notifier.stop();
      // Each shared card's owner connection to the share service.
      cardLinkInput.stop();
      const usageStopped = usageRoutes.stop(() =>
        usage.usageReporter.stop().then(() => org.telemetry.stop()),
      );
      return Promise.all([usageStopped, browsersSaved]).then(() => {});
    },
    stopWorkPresentation: () => workPresentation.dispose(),
    terminalSteps,
    terminals,
    stopContainerAsks: () => void environments.questions.end(),
    stopGitRoute: () => {
      // Each container's relay carries to that endpoint, so it goes first.
      const asksEnded = environments.dispose();
      cloud.dispose();
      gitRoute.close();
      return asksEnded;
    },
    supervisor,
    firstmate,
    localOrchestrator,
    usage: { ...usageReads(usageStore, slots, recordReader), ...usageRoutes.reads },
    costLimit: {
      view: () => appCostLimitView(),
      set: async (limit) => {
        settings.setTaskCostLimit(limit);
        return appCostLimitView();
      },
    },
    pluginFetch: createMediatedFetch(),
    removePanel,
    removeRunbook,
    added,
    listings,
    startShare: shares.startShare,
    sharedCopies,
    get browsers() {
      return readBrowsers();
    },
    ...(taskCommands ? { taskCommands } : {}),
    launchWatch,
    projectSetups,
    projectContributions,
    projectChanges,
    directionCards,
    settingPress,
    teamQueueLeft,
    ...ownBatches,
    workspace,
    secrets,
    secretBrings,
    keptFiles,
    ...homeDeviceServices(homeDevices),
    ownComputerName: sourceComputer,
    ownAwakeLine: () => awake.line(null),
    computers,
    pairedBrowsers: paired.pairedBrowsers,
    // The committed source a computer matched to this run from source builds.
    homeSource: () => (starter ? homeSourceOf(starter) : null),
    tailscale,
    automaticPlacement,
    computerDirections,
    placed,
    keptRunning,
    leftovers: leftoverPrograms,
    webSearchKeys,
    liveVoice,
    voiceSamples,
    calls,
    images,
    videos,
    quota,
    // Settings refreshes each list in the background at most every ten ticks (10 min packaged).
    allowanceOpened: () => {
      void readStale(SETTINGS_READ_GAP_TICKS * ticker.periodMs);
      return antigravity.opened();
    },
    sharing,
    reports: new OutputReports(sharing, {
      card: (cardId) => cardStore.get(cardId) ?? cardStore.past(cardId) ?? null,
      taskProvider: (taskId) => newestProvider(tasks.archive.recordedSessions(taskId)),
      firstmateProvider: () => firstmate.modelRef()?.provider ?? null,
    }),
    cardLinks,
    cardLinkInput,
    activity,
    knowledge,
    updateChecker,
    adminSteps: new HomeAdminSteps({
      host,
      secrets,
      standIns,
      terminalSteps,
      fileEvents: end.fileEvents,
      updateChecker,
      devices: () => devices.list(),
      showing: (id) => supervisor.cards.get(id)?.status === "ready",
    }),
  };
}
