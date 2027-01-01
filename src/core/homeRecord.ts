import { join } from "node:path";
import { installSshHostName, type KnownForgeHost } from "@shared/forge";
import { BOARD_RECENT_MS } from "@shared/tasks";
import type { CoreServices } from "./coreServices";
import type { CoreEventSink } from "./events";
import { startHomeForges } from "./forge/homeForges";
import type { HomeLate } from "./homeLate";
import { clearHomeSignIns } from "./homeMove/ownSignIns";
import { attachHomeProjectGit, homeProjectWorkspace, openHomeProjectGit } from "./homeProjectGit";
import type { HostCapabilities } from "./host";
import { openHomeTicker } from "./orchestrator/homeTicker";
import { ShellPreferencesService } from "./preferences/shellPreferences";
import { RecordReader } from "./recordReads/recordReader";
import { startHomeRunbooks } from "./runbooks/homeRunbooks";
import { resolveSelfSourceDir } from "./selfSource/resolve";
import { startHomeSql } from "./sql/homeSql";
import { SettledBeforeAct } from "./standby/settled";
import type { StartTimings } from "./startTimings";
import { CardStore } from "./storage/cardStore";
import type { AppDatabase } from "./storage/db";
import { DecisionStore } from "./storage/decisionStore";
import { readLiveTasksAhead } from "./storage/liveTasksAhead";
import { startReadsAhead } from "./storage/startReads";
import { TaskService } from "./tasks/taskService";
import { sshHostName } from "./workspace/sshHostName";

/**
 * The start's second part: what the home keeps, from the decision ledger to the tasks and
 * their cards, with the projects and the places they live.
 */
export async function openHomeRecord({
  host,
  emit,
  paths,
  policy,
  startTimings,
  db,
  late,
}: {
  host: HostCapabilities;
  emit: CoreEventSink;
  startTimings: StartTimings;
  db: AppDatabase;
  late: HomeLate;
} & Pick<CoreServices, "paths" | "policy">) {
  // The one decision ledger (P6): routing, account and whose-turn sort rows,
  // one writer.
  const ledger = new DecisionStore(db);
  const recordReader = new RecordReader(host.recordProcess, join(paths.userData, "firstmate.db"));
  // The person's own-server hosts the app knows (GitHub Enterprise), read from the sign-ins below.
  let knownForgeHosts: () => KnownForgeHost[] = () => [];
  const knownHosts = () => knownForgeHosts();
  // Before any project's address is read: an ssh address through a host alias
  // of this computer's SSH config lives on the forge the alias names, a known
  // host included (docs/forge.md, "An SSH host alias").
  installSshHostName(sshHostName, knownHosts);
  const runbookSource = resolveSelfSourceDir({
    isPackaged: host.app.packaged,
    resourcesPath: host.app.resourcesDir,
    appPath: host.app.appDir,
  });
  const workspace = homeProjectWorkspace(
    paths,
    knownHosts,
    () => tasks,
    () => repos,
  );
  const {
    settingsAndRunbooks,
    pluginRecords,
    projectRunbooks,
    projectPanels,
    repos,
    fseventsdWatched,
  } = await startHomeRunbooks({
    db,
    host,
    paths,
    runbookSource,
    policy,
    knownHosts,
    startTimings,
  });
  const { settings, runbooks } = settingsAndRunbooks;
  late.settings = () => settings;
  // The app's own sign-ins and forges where projects live (docs/forge.md).
  // The wait before an act that cannot be taken back, for the home's own
  // disk and the copies on other computers while they run (docs/devices.md,
  // "Before an act that cannot be undone").
  const settledBeforeAct = new SettledBeforeAct();
  const beforeAct = () => settledBeforeAct.settled();
  const forges = startHomeForges({
    host,
    paths,
    repos,
    push: (view) => emit("inf:forges", view),
    beforeAct,
  });
  startTimings.mark("forges");
  const forgeSignIns = forges.signIns;
  // Before the project git endpoint opens: until TaskService is built and attached to it, it answers
  // as if no task had a branch, so nothing slow may wait between the two. A failed read costs only its
  // head start: the lists read the same rows themselves.
  await readLiveTasksAhead(db).catch((error: unknown) =>
    console.warn(`[start] could not read the open tasks ahead: ${String(error)}`),
  );
  // Read beside the rest of the start: boot recovery's idle sweep and the first board wait for theirs.
  const startReads = startReadsAhead(db, Date.now() - BOARD_RECENT_MS);
  const gitRoute = await openHomeProjectGit(host.app, paths, forgeSignIns);
  const forgeFor = forges.forgeFor;
  knownForgeHosts = () => forgeSignIns.knownHosts();
  const { ticker, passSteps, step } = openHomeTicker({
    packaged: host.app.packaged,
    holdUpdates: () => late.holdUpdates(),
  });
  // The one task writer (task-system P0): records, keys, timeline. The
  // dev boot assertion is strict off a packaged build.
  late.readTaskFacts = (read) => settings.readProjection(() => repos.readProjection(read));
  const tasks = new TaskService({
    db,
    repos,
    strict: !host.app.packaged,
    now: ticker.now,
    readFacts: (read) => late.readTaskFacts(read),
  });
  // A project's batch branch name takes no name one of its tasks' branches has.
  repos.knowTaskBranches((repoId) =>
    tasks
      .listLive()
      .filter((task) => task.repoId === repoId)
      .flatMap(
        (task) => [task.branch, task.shape?.branch].filter((branch) => !!branch) as string[],
      ),
  );
  attachHomeProjectGit(gitRoute, tasks, repos);
  // Before the crew below can open any Antigravity program.
  await clearHomeSignIns(paths, tasks);
  const { sql, agentSql, agentSqlService } = startHomeSql({
    sqlProcess: host.sqlProcess,
    databasePath: join(paths.userData, "firstmate.db"),
    db,
    tasks,
  });
  const cardStore = new CardStore(db);
  const preferences = new ShellPreferencesService(settings, emit);
  return {
    ledger,
    recordReader,
    runbookSource,
    workspace,
    settings,
    runbooks,
    pluginRecords,
    projectRunbooks,
    projectPanels,
    repos,
    fseventsdWatched,
    beforeAct,
    forges,
    forgeSignIns,
    forgeFor,
    startReads,
    gitRoute,
    ticker,
    passSteps,
    step,
    tasks,
    sql,
    agentSql,
    cardStore,
    preferences,
    services: {
      ...settingsAndRunbooks,
      projectRunbooks,
      projectPanels,
      ticker,
      step,
      tasks,
      sql,
      agentSqlService,
      recordReader,
      repos,
      forges: forgeSignIns,
      forgeChanges: forges.changes,
      homeForges: forges,
      forgeAccountToAdd: forges.accountToAdd,
      settledBeforeAct,
      stopStartReads: startReads.stop,
      preferences,
    } satisfies Partial<CoreServices>,
  };
}
