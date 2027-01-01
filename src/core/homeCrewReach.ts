import { join } from "node:path";
import type { CrewApproval } from "@shared/approvalMode";
import { startHomeBrowsers } from "./browser/homeBrowsers";
import type { CoreServices } from "./coreServices";
import { startHomeQuestions } from "./decisions/homeQuestions";
import { homeEnvironments } from "./environments/homeEnvironments";
import type { CoreEventSink } from "./events";
import type { HomeForges } from "./forge/homeForges";
import type { HomeLate } from "./homeLate";
import type { HostCapabilities } from "./host";
import type { IntegrationKeys } from "./integrations";
import { directionYeses } from "./integrations/directionYeses";
import { startHomeIntegrations } from "./integrations/homeIntegrations";
import { homePanelFiles, startHomePersonal } from "./personal/homePersonal";
import { PanelOutsideData } from "./personal/panelOutsideData";
import { PersonalStore } from "./personal/personalStore";
import type { ActionGate } from "./policy/actionGateService";
import type { HomeRouting } from "./routing/homeRouting";
import { lateSecretKeys } from "./secrets/lateSecretKeys";
import { LOCAL_MACHINE_ID } from "./session/session";
import type { StandIns } from "./standIns";
import type { StartTimings } from "./startTimings";
import type { AppDatabase } from "./storage/db";
import type { DecisionStore } from "./storage/decisionStore";

type Integrations = Parameters<typeof startHomeIntegrations>[0];
type Panels = Parameters<typeof startHomePersonal>[0];
type Questions = Parameters<typeof startHomeQuestions>[0];
type Browsers = Parameters<typeof startHomeBrowsers>[0];

/**
 * What the crew reaches outside its own work, made before the crew: the containers, the
 * integrations, the personal panels, the decision models and the tasks' browsers.
 */
export async function openHomeCrewReach({
  host,
  emit,
  startTimings,
  paths,
  standIns,
  policy,
  saidPolicies,
  devicePolicy,
  auth,
  vault,
  db,
  late,
  ledger,
  pluginRecords,
  projectRunbooks,
  projectPanels,
  repos,
  settings,
  runbooks,
  forges,
  forgeSignIns,
  ticker,
  tasks,
  sql,
  preferences,
  personalPanelsEnabled,
  knowledge,
  org,
  broadcastEvent,
  taskFacts,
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
  keysReady,
  actionGate,
  supervisor,
}: {
  host: HostCapabilities;
  emit: CoreEventSink;
  startTimings: StartTimings;
  standIns: StandIns;
  db: AppDatabase;
  late: HomeLate;
  ledger: DecisionStore;
  forges: Pick<HomeForges, "attachIntegrations">;
  personalPanelsEnabled: boolean;
  org: { telemetry: NonNullable<Browsers["audit"]> };
  crewApproval: (machineId: string) => Pick<CrewApproval, "mode">;
  homeRouting: HomeRouting;
  usageRoutes: { keys: (keys: IntegrationKeys) => IntegrationKeys };
  /** The tree the first mate reads itself from. */
  selfSourceDir: string;
  /** The home's action gate, built once the decision models exist. */
  actionGate: () => ActionGate;
  /** The crew, built after everything here. */
  supervisor: () => CoreServices["supervisor"];
} & Pick<
  CoreServices,
  | "paths"
  | "policy"
  | "saidPolicies"
  | "auth"
  | "vault"
  | "projectRunbooks"
  | "projectPanels"
  | "repos"
  | "settings"
  | "runbooks"
  | "ticker"
  | "tasks"
  | "sql"
  | "preferences"
  | "broadcastEvent"
  | "quota"
  | "workDevices"
  | "loadLine"
  | "devices"
> &
  Pick<Panels, "pluginRecords" | "knowledge"> &
  Pick<Integrations, "forgeSignIns" | "keysReady"> &
  Pick<Questions, "noteCutOff" | "recordUsage" | "sessionFactories"> &
  Pick<Browsers, "placed" | "taskFacts"> & {
    devicePolicy: Integrations["policy"]["on"];
    githubGateway: Integrations["gateway"];
    sampleHere: Parameters<typeof homeEnvironments>[0]["sample"];
  }) {
  // The panels' own saved data (one plugin vehicle, Phase A) and how long each holds outside words.
  const personalStore = new PersonalStore(db);
  const panelFiles = homePanelFiles(host, paths);
  const panelOutside = new PanelOutsideData(paths.integrationsDir, personalStore, panelFiles);
  // The app's own task commands, the inbox's among them (docs/axi-commands.md).
  const axiBinDir = host.app.packaged
    ? join(host.app.resourcesDir, "axi-bin")
    : join(host.app.appDir, "resources", "axi-bin");
  // Secrets is built after the crew it raises cards through, so these keys reach it late.
  const secretKeys = lateSecretKeys(() => host.secrets !== undefined);
  const integrationKeys = usageRoutes.keys(secretKeys.keys);
  vault.keepCustomKeysIn(integrationKeys, (draftId) =>
    late.computerPort().at(null).signIns.custom.save(draftId, false),
  );
  const { cloud, environments } = homeEnvironments({
    host,
    paths,
    standIns,
    db,
    tasks,
    secrets: integrationKeys,
    integrations: () => integrations,
    load: loadLine,
    sample: sampleHere,
  });
  // Integrations (docs/integrations.md): every binding, the inbox and the asks.
  const {
    integrations,
    inbox: integrationInbox,
    discord: integrationDiscord,
    panelAsks,
    outsideReads,
    moveKeys: moveIntegrationKeys,
    offerPanels,
    onConnectionsChanged,
    onRowsChanged,
  } = startHomeIntegrations({
    host,
    paths,
    standIns,
    axiBinDir,
    forgeSignIns,
    keys: integrationKeys,
    keysReady,
    gateway: githubGateway,
    tasks,
    panelOutside,
    crew: () => supervisor(),
    decisions: () => decisions,
    deleteOutside: (label) => late.savedOutsideData().deleteNow(label),
    policy: { home: policy, on: devicePolicy },
    cloud,
    now: ticker.now,
    emit,
    port: () => late.computerPort(),
    directionYeses: () => directionYeses(knowledge.directions, (repoId) => repos.get(repoId)?.name),
    audit: (owner, call) => org.telemetry.audit(owner, call),
    // The one consent check reads the crew's mode where the task runs, and
    // under Automatic review the action gate's reviewer, built below.
    crewMode: {
      mode: (taskId) => crewApproval(tasks.get(taskId)?.deviceId ?? LOCAL_MACHINE_ID).mode,
      review: (taskId, call) =>
        actionGate().reviewWrite(taskId, tasks.get(taskId)?.deviceId ?? LOCAL_MACHINE_ID, call),
    },
  });
  forges.attachIntegrations(() => integrations.changed());
  // Personal extensions: seed the workspace, compile what is there, watch it
  // (personal/homePersonal.ts); started before the supervisor because the
  // live build loop (Step 4) is the supervisor's delegate.
  const homePersonal = await startHomePersonal({
    host,
    paths,
    db,
    settings,
    store: personalStore,
    keptFiles: panelFiles,
    repos,
    knowledge,
    skillsSourceDir: selfSourceDir,
    enabled: personalPanelsEnabled,
    tasks,
    preferences,
    sql,
    integrations,
    offerPanels,
    panelAsks,
    crew: () => supervisor(),
    pluginRecords,
    runbooks,
    projectPanels,
    projectRunbooks,
    clock: ticker,
    emit,
  });
  const { personal, panelMounts } = homePersonal;
  startTimings.mark("personal-workspace");
  const { decisions, moveDecisionKeys, programQuestions, classifier } = startHomeQuestions({
    mergeUseOff: () => ledger.endMergeDecisions(ticker.now()),
    paths,
    standIns,
    settings,
    secrets: integrationKeys,
    vault,
    auth,
    routing: homeRouting,
    quota,
    sessionFactories,
    noteCutOff,
    recordUsage,
    broadcastEvent,
  });
  const { browserData, readBrowsers, browserDisabled } = startHomeBrowsers({
    host,
    paths,
    tasks,
    workDevices,
    devices,
    taskFacts,
    broadcastEvent,
    policy,
    saidPolicies,
    placed,
    emit,
    audit: org.telemetry,
    environments,
  });
  late.browsersThere = browserData?.there;
  return {
    personalStore,
    panelOutside,
    axiBinDir,
    secretKeys,
    integrationKeys,
    cloud,
    environments,
    integrations,
    integrationInbox,
    panelAsks,
    outsideReads,
    moveIntegrationKeys,
    onConnectionsChanged,
    onRowsChanged,
    homePersonal,
    personal,
    panelMounts,
    decisions,
    moveDecisionKeys,
    programQuestions,
    classifier,
    browserData,
    readBrowsers,
    browserDisabled,
    services: {
      cloudSandboxes: cloud,
      integrations,
      integrationInbox,
      integrationDiscord,
      personal,
      panelMounts,
      decisions,
      ...(browserData ? { browserData } : {}),
      browserDisabled,
    } satisfies Partial<CoreServices>,
  };
}
