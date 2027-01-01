import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { batchBranchName, keptBatchBranchName } from "@shared/batchBranchName";
import {
  type BatchAsks,
  type BatchRecord,
  batchAsksSchema,
  batchRecordSchema,
  normalizeBatchRecord,
} from "@shared/batches";
import { type BatchNames, batchNamesSchema } from "@shared/batchNames";
import {
  type ContributionRoute,
  contributionOriginMatches,
  contributionRouteSchema,
} from "@shared/contributions";
import { forgeOf, type KnownForgeHost, withoutSignIn } from "@shared/forge";
import * as m from "@shared/i18n/messages.generated";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import {
  type AppliedFileSettings,
  appliedFileSettingsSchema,
  type ProjectFileSettings,
  sameSettings,
  settingKeysOf,
} from "@shared/projectFiles";
import {
  BATCH_HOST_REFUSAL,
  BATCHES_OFF_REFUSAL,
  deliveryChoices,
  type FileSettingsChange,
  NO_CHECKS_REFUSAL,
  type NoChecksChange,
  type NoChecksRecord,
  noChecksRecordSchema,
  type ProjectsFolderView,
  type RepoHost,
  type RepoMoveTarget,
  type RepoPolicyPatch,
  type RepoSetupCheck,
  type RepoSetupResult,
  type RepoSetupSpec,
  type RepoView,
  type ReviewGateRecord,
  readsPullRequestChecks,
  repoHostFrom,
  reviewGateOn,
  reviewGateRecordSchema,
  runsHereOnly,
} from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { workingBranchSchema } from "@shared/workingBranch";
import { seatTool } from "../axi/appToolWords";
import type { FolderComputers } from "../computers/folders";
import type { FileRouter } from "../files/fileRouter";
import { PERSONAL_WORKSPACE_NAME } from "../paths";
import { noteSave, refuseLateSave } from "../storage/changeTurns";
import { CostLimitStore } from "../storage/costLimitStore";
import type { AppDatabase } from "../storage/db";
import { type ProjectRecord, ProjectStore } from "../storage/projectStore";
import type { SettingsStore } from "../storage/settingsStore";
import { prepared } from "../storage/statements";
import { batchBranchNameRefusal, batchBranchRefusal } from "./batchBranchCheck";
import { branchWhereProjectLives } from "./branchWhereProjectLives";
import { git, isGitRepo } from "./git";
import { RepoAccounts } from "./repoAccounts";
import { forgetBatch, holdsNothing, readBatch, saveBatchText } from "./repoBatches";
import {
  appliedFileSettingsOf,
  fileManages,
  fileSettingsRefusal,
  withFileSettings,
} from "./repoFileSettings";
import { insideCheckoutRefusal, sameOrInside } from "./repoFolders";
import { forgetProjectServers, hostOf, hostRows, projectServers } from "./repoHosts";
import { fromRow, ROW_COLUMNS, type Row, saveNewRepo } from "./repoRows";
import { folderOrigin, linkFolder, type NewRepo, RepoSetup, realPath } from "./repoSetup";
import { applyRepositoryMove, planRepositoryMove, type RepositoryMove } from "./repositoryMove";

/**
 * The managed-repo registry (decision D-8, fleet-root revision): local git
 * repos crewmates work on, each task in its own worktree. Setup and policy
 * and removal share the Settings/Firstmate action catalog. SQLite-backed so it survives restarts.
 *
 * The fleet root (userData/fleet) is the app-owned canonical home/index:
 * clone and init create real directories in the projects folder - the
 * fleet root itself unless the person chose another folder in Settings ->
 * Projects, in which case the fleet root links each new directory the way
 * it links an adopted one; adopt keeps an existing folder in place and
 * creates a fleet-root symlink to it (captain's call - adopted data never
 * moves). `path` is always the real working directory, so worktrees and
 * display never care which kind a repo is or where it sits.
 */

export type RepoRegistryOptions = {
  /**
   * Where the person's choice of projects folder is kept. Without it every
   * new project goes in the fleet root and the choice is refused.
   */
  settings?: Pick<SettingsStore, "getProjectsFolder" | "setProjectsFolder">;
  /**
   * The app's own data folder (userData). A projects folder is never inside
   * it: its working copies, sessions and fleet entries are the app's.
   */
  appDataDir?: string;
  /**
   * The hosts on the person's own server the app knows, with each one's
   * kind (`ForgeSignIns.knownHosts`): a new project there is stamped that
   * kind, the way github.com's is GitHub (`docs/forge.md`, "Hosts on your
   * own server").
   */
  knownHosts?: () => readonly KnownForgeHost[];
  /**
   * Reads the SSH config's host for each address's alias before a project's
   * host is stamped or shown (`readSshHostNames`, `docs/forge.md`, "An SSH
   * host alias"); absent, an alias reads as the reading already installed says.
   */
  readSshHosts?: (origins: readonly (string | null | undefined)[]) => Promise<void>;
  /**
   * Whether a runbook that is on offers batched pull requests
   * (`Runbooks.offers`); absent, the deliveries follow the host alone.
   */
  batchesOffered?: () => boolean;
  /** How long a new project's first commit waits on the person's signer; a local merge's limit when absent. */
  signingWaitMs?: number;
};

export type { RepoSetupResult, RepoSetupSpec } from "@shared/repos";

/** A project's id, name and folder (`RepoRegistry.nameAndPath`). */
type RepoNaming = Pick<RepoView, "id" | "name" | "path">;

export class RepoRegistry {
  private projection: Map<string, RepoView | undefined> | undefined;

  /** Placement and policy facts share each project's row during a synchronous read. */
  readProjection<T>(read: () => T): T {
    if (this.projection) return read();
    this.projection = new Map();
    try {
      return read();
    } finally {
      this.projection = undefined;
    }
  }

  /** Each managed repo's project (task-system D5, INF-4220): born with its first row, archived with its last. */
  private readonly projects: ProjectStore;
  private readonly costLimits: CostLimitStore;
  private readonly accounts: RepoAccounts;
  private readonly adding: RepoSetup;
  private taskBranches: (repoId: string) => readonly string[] = () => [];
  /** Who hears a project's Runs on change (`onRunsOn`). */
  private readonly runsOnListeners = new Set<(repo: RepoView) => void>();
  /** Who hears a project renamed, removed or changed by a move (`onNames`). */
  private readonly nameListeners = new Set<() => void>();
  private readonly addressListeners = new Set<(former: RepoView, origin: string | null) => void>();
  /** Who hears a project's line of approved changes or its open batch change (`onBatch`). */
  private readonly batchListeners = new Set<(repo: RepoView) => void>();
  /** Who hears the app start or end a project's no-checks record (`onNoChecks`). */
  private readonly noChecksListeners = new Set<(repo: RepoView, change: NoChecksChange) => void>();
  /** Who hears a repository's settings from its own file change or wait (`onFileSettings`). */
  private readonly fileSettingsListeners = new Set<
    (repo: RepoView, change: FileSettingsChange) => void
  >();
  /**
   * Each repository's change to `.infinitary/settings.json` waiting for the
   * captain's Apply, as the reader last found it; never saved, since the
   * next read finds it again.
   */
  private readonly fileSettingsWaiting = new Map<
    string,
    { commit: string; settings: ProjectFileSettings }
  >();
  /**
   * Whether a runbook offers batched pull requests, as last read. Reading it
   * answers from the runbooks' kept scan, so a single project's read reuses
   * it; the list of projects and the policy check read it afresh, and a
   * runbook change forgets it (`runbooksChanged`).
   */
  private offeredRead: { offered: boolean | undefined } | undefined;

  constructor(
    private readonly db: AppDatabase,
    private readonly fleetRoot: string,
    private readonly options: RepoRegistryOptions = {},
  ) {
    this.projects = new ProjectStore(db);
    this.costLimits = new CostLimitStore(db);
    this.accounts = new RepoAccounts(db);
    this.adding = new RepoSetup(db, fleetRoot, options, this.projects, this.accounts, {
      list: () => this.list(),
      savedView: (row) => this.savedView(row),
      projectsFolder: () => this.projectsFolder(),
      insert: (spec) => this.insert(spec),
    });
  }

  projectsFolder(): ProjectsFolderView {
    const chosen = this.options.settings?.getProjectsFolder() ?? null;
    return chosen ? { path: chosen, custom: true } : { path: this.fleetRoot, custom: false };
  }

  /**
   * Choose where new projects go; null, or the fleet root itself, puts it
   * back to the default. Projects already set up stay where they are. A
   * folder that is not there, one the app cannot write to, one inside the
   * app's own data, or one inside a managed project is refused with a
   * reason the person can read.
   */
  setProjectsFolder(raw: string | null): ProjectsFolderView {
    const settings = this.options.settings;
    if (!settings) throw new Error("New projects can only go in Infinitary's own folder here.");
    if (raw === null) {
      settings.setProjectsFolder(null);
      return this.projectsFolder();
    }
    const trimmed = raw.trim();
    if (!isAbsolute(trimmed)) {
      throw new Error(`Choose a folder by its full path; "${raw}" is not one.`);
    }
    const path = resolve(trimmed);
    let isDirectory = false;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) throw new Error(`No folder exists at ${path}.`);
    const real = realPath(path);
    const fleetRoot = realPath(this.fleetRoot);
    if (real === fleetRoot) {
      settings.setProjectsFolder(null);
      return this.projectsFolder();
    }
    const appData = this.options.appDataDir ? realPath(this.options.appDataDir) : null;
    if (sameOrInside(real, fleetRoot) || (appData && sameOrInside(real, appData))) {
      throw new Error(`${path} is inside Infinitary's own data. Choose a folder outside it.`);
    }
    const project = this.list().find((repo) => sameOrInside(real, realPath(repo.path)));
    if (project) {
      throw new Error(
        `${path} is inside your project ${project.name}. Choose a folder outside your projects.`,
      );
    }
    try {
      accessSync(path, constants.W_OK);
    } catch {
      throw new Error(
        `Infinitary cannot add anything to ${path}. Choose a folder it can write to.`,
      );
    }
    settings.setProjectsFolder(path);
    return this.projectsFolder();
  }

  /**
   * Whether the captain added a project: any repo but the personal
   * workspace, read as one row, never building a view of each.
   */
  hasProject(): boolean {
    // i18n-exempt: a database statement, read by no person
    const any = "SELECT 1 FROM repos WHERE kind != 'personal' LIMIT 1";
    return prepared(this.db, any).get() !== undefined;
  }

  /**
   * A project's id, name and folder from those columns alone. Directions read
   * a project this way several times for each saved direction, and building
   * its whole view each time (its batch, cost limit and settings) held the
   * window (INF-15070).
   */
  nameAndPath(id: string): RepoNaming | undefined {
    // i18n-exempt: a database statement, read by no person
    const one = "SELECT id, name, path FROM repos WHERE id = ?";
    return prepared(this.db, one).get(id) as RepoNaming | undefined;
  }

  /** Every project's id, name and folder, in `list` order, never building a view. */
  namesAndPaths(): RepoNaming[] {
    // i18n-exempt: a database statement, read by no person
    const all = "SELECT id, name, path FROM repos ORDER BY added_at";
    return prepared(this.db, all).all() as RepoNaming[];
  }

  /** Each project's host and recorded account in list order, without building project views. */
  hosts(): { id: string; host: RepoHost; account?: string }[] {
    return hostRows(this.db).map((row) => ({
      id: row.id,
      host: hostOf(row),
      ...(row.forge_account ? { account: row.forge_account } : {}),
    }));
  }

  projectServers(): readonly KnownForgeHost[] {
    return projectServers(this.db);
  }

  /**
   * A host's second account is about to be kept (docs/forge.md, "Several
   * accounts on one host"): every project there that records no account
   * is given `account`, the one it used until now, so the new account
   * serves none of them. Says how many projects were given it.
   */
  stampAccount(host: string, account: string): number {
    const there = this.hosts().flatMap((row) => (row.host?.name === host ? [row.id] : []));
    const stamped = this.accounts.stamp(there, account);
    for (const id of stamped) this.projection?.delete(id);
    return stamped.length;
  }

  /**
   * The account a clone under way uses at this repository on a host: its
   * project has no row yet, and its fetch is sent with that account alone.
   */
  cloningAccount(host: string, repository: string): { account?: string } | undefined {
    return this.accounts.cloningAccount(host, repository);
  }

  /**
   * The accounts the person holds on each host, by the host's permanent
   * number for each: the forge's sign-ins, once they are open. A project's
   * Account takes only one of these (`configure`).
   */
  knowForgeAccounts(accounts: (host: string) => readonly string[]): void {
    this.accounts.know(accounts);
  }

  /**
   * The branches of a project's tasks that are not closed, by its id: the task store, once it is
   * open. A batch branch name clashes with none of them (`checkDetails`).
   */
  knowTaskBranches(branches: (repoId: string) => readonly string[]): void {
    this.taskBranches = branches;
  }

  list(): RepoView[] {
    const rows = prepared(
      this.db,
      `SELECT ${ROW_COLUMNS} FROM repos ORDER BY added_at`,
    ).all() as Row[];
    const offered = this.readOffered();
    return rows.map((row) => {
      const view = this.viewOf(row, offered);
      // A later `get` in this read takes the view just built, as it would build the same.
      if (this.projection && !this.projection.has(row.id)) this.projection.set(row.id, view);
      return view;
    });
  }

  /**
   * A host on the person's own server became known (a key sign-in kept, or
   * the app's start): each project there stamped a plain Git host is
   * stamped the kind it runs - GitHub for a GitHub Enterprise host, or a
   * `.ghe.com` host known by its name, or the forge an ssh address's host
   * alias names (`installSshHostName`). Nothing is ever stamped back: a
   * sign-out leaves the host what it is, the way a github.com project stays
   * GitHub. Says how many projects moved.
   */
  stampKnownHosts(known: readonly KnownForgeHost[]): number {
    // A row written without a stamp reads its origin; it is stamped here too.
    const rows = this.db
      .prepare("SELECT id, origin FROM repos WHERE forge_kind = 'git' OR forge_kind IS NULL")
      .all() as { id: string; origin: string | null }[];
    const stamp = this.db.prepare(
      "UPDATE repos SET forge_kind = ?, forge_host = ? WHERE id = ? AND (forge_kind = 'git' OR forge_kind IS NULL)",
    );
    let moved = 0;
    for (const row of rows) {
      const where = forgeOf(row.origin, known);
      if (where.kind === "git" || where.kind === "none" || !where.host) continue;
      moved += stamp.run(where.kind, where.host, row.id).changes;
      forgetProjectServers(this.db);
      this.projection?.delete(row.id);
    }
    return moved;
  }

  get(id: string): RepoView | undefined {
    if (this.projection?.has(id)) return this.projection.get(id);
    const row = prepared(this.db, `SELECT ${ROW_COLUMNS} FROM repos WHERE id = ?`).get(id) as
      | Row
      | undefined;
    const repo = row ? this.viewOf(row, this.keptOffered()) : undefined;
    this.projection?.set(id, repo);
    return repo;
  }

  private savedView(row: Row): RepoView {
    return fromRow(row, row.batched ? readBatch(this.db, row.id) : {});
  }

  private viewOf(row: Row, offered: boolean | undefined): RepoView {
    const limit = row.kind === "personal" ? null : this.costLimits.limitOf("project", row.id);
    return withFileSettings(
      {
        ...this.savedView(row),
        ...(row.kind === "personal" ? {} : { costLimit: limit }),
        ...(offered !== undefined && row.kind !== "personal" ? { batchesOffered: offered } : {}),
      },
      appliedFileSettingsOf(row.file_settings_json),
      this.fileSettingsWaiting.get(row.id),
    );
  }

  /** The settings a repository's own file last applied, or undefined. */
  fileSettings(id: string): AppliedFileSettings | undefined {
    // i18n-exempt: SQL, never shown
    const row = prepared(this.db, "SELECT file_settings_json FROM repos WHERE id = ?").get(id) as
      | { file_settings_json: string | null }
      | undefined;
    return appliedFileSettingsOf(row?.file_settings_json);
  }

  /**
   * Apply what a repository's `.infinitary/settings.json` sets at `commit`
   * (docs/project-files.md, "Which settings apply"), the reader's alone to
   * call. The app's own saved values stay as they are beneath it. A change
   * that left `requireChecks` as it was keeps when it applied.
   */
  applyFileSettings(
    id: string,
    commit: string,
    settings: ProjectFileSettings,
  ): RepoView | undefined {
    const repo = this.get(id);
    if (!repo || repo.kind === "personal") return undefined;
    const before = this.fileSettings(id);
    const at =
      before && before.settings.requireChecks === settings.requireChecks ? before.at : Date.now();
    // i18n-exempt: SQL, never shown
    this.db
      .prepare("UPDATE repos SET file_settings_json = ? WHERE id = ?")
      .run(JSON.stringify(appliedFileSettingsSchema.parse({ commit, at, settings })), id);
    const waited = this.fileSettingsWaiting.delete(id);
    // A read that only moved the commit, with the same settings, tells nobody.
    const moved = waited || !sameSettings(before?.settings ?? {}, settings);
    const kind = settingKeysOf(settings).length === 0 ? "cleared" : "applied";
    return this.fileSettingsChanged(id, moved ? { kind, commit } : undefined);
  }

  /** Record, or clear with undefined, a change to a repository's settings file waiting for Apply. */
  waitFileSettings(
    id: string,
    pending: { commit: string; settings: ProjectFileSettings } | undefined,
  ): void {
    const kept = this.fileSettingsWaiting.get(id);
    if (
      kept?.commit === pending?.commit &&
      sameSettings(kept?.settings ?? {}, pending?.settings ?? {})
    )
      return;
    if (pending) this.fileSettingsWaiting.set(id, pending);
    else this.fileSettingsWaiting.delete(id);
    const kind =
      kept && pending && sameSettings(kept.settings, pending.settings) ? "moved" : "waiting";
    this.fileSettingsChanged(id, pending ? { kind, commit: pending.commit } : undefined);
  }

  /** Hears a repository's settings from its own file change, or a change to them start waiting. */
  onFileSettings(listener: (repo: RepoView, change: FileSettingsChange) => void): () => void {
    this.fileSettingsListeners.add(listener);
    return () => {
      this.fileSettingsListeners.delete(listener);
    };
  }

  private fileSettingsChanged(
    id: string,
    change: FileSettingsChange | undefined,
  ): RepoView | undefined {
    this.projection?.delete(id);
    const next = this.get(id);
    if (next && change)
      for (const listener of [...this.fileSettingsListeners]) listener(next, change);
    return next;
  }

  private readOffered(): boolean | undefined {
    const offered = this.options.batchesOffered?.();
    this.offeredRead = { offered };
    return offered;
  }

  private keptOffered(): boolean | undefined {
    return this.offeredRead ? this.offeredRead.offered : this.readOffered();
  }

  /** A runbook was switched, copied or kept on: the next project read asks the runbooks again. */
  runbooksChanged(): void {
    this.offeredRead = undefined;
  }

  /** Whether a project may newly choose batched pull requests: a runbook that is on offers them. */
  batchesOffered(): boolean {
    return this.readOffered() ?? true;
  }

  /** True only while this exact path remains a registered project checkout. */
  managesProjectPath(id: string, path: string): boolean {
    const repo = this.get(id);
    return !!repo && repo.kind === "project" && resolve(repo.path) === resolve(path);
  }

  /** Add a project (`RepoSetup.setup`); one already on the list is answered as it is. */
  setup(spec: RepoSetupSpec): Promise<RepoSetupResult> {
    return this.adding.setup(spec);
  }

  /** Binds the computers a folder may be added from, once the computer port is up. */
  bindFolders(computers: FolderComputers, fetchCopy: FileRouter["fetchCopy"]): void {
    this.adding.bindFolders(computers, fetchCopy);
  }

  /** What `setup` would do with a spec, read without writing anything (`RepoSetup.check`). */
  check(spec: RepoSetupSpec): Promise<RepoSetupCheck> {
    return this.adding.check(spec);
  }

  /**
   * The personal workspace as a managed repo (talk-to-personalize Step 4):
   * registered on first need, under the reserved name, at the directory the
   * seeder owns, as the one `personal` KIND with autonomy on - a crewmate
   * there builds in place and the host commits. Its delivery column is
   * written local-only and never read: where a change lands is not a
   * question a workspace that never ships one asks. Idempotent; never clones
   * or inits (the seeder made the repo), and never lands anywhere but that
   * path.
   */
  ensurePersonal(workspaceDir: string): RepoView {
    const existing = this.db
      .prepare(`SELECT ${ROW_COLUMNS} FROM repos WHERE name = ?`)
      .get(PERSONAL_WORKSPACE_NAME) as Row | undefined;
    if (existing) return this.savedView(existing);
    const repo = this.insert({
      name: PERSONAL_WORKSPACE_NAME,
      path: workspaceDir,
      setupKind: "init",
      kind: "personal",
      origin: null,
      delivery: "local-only",
    });
    this.db.prepare("UPDATE repos SET autonomy = 1 WHERE id = ?").run(repo.id);
    this.projection?.delete(repo.id);
    return { ...repo, autonomy: true };
  }

  personal(): RepoView | undefined {
    const row = this.db
      .prepare(`SELECT ${ROW_COLUMNS} FROM repos WHERE name = ?`)
      .get(PERSONAL_WORKSPACE_NAME) as Row | undefined;
    return row ? this.savedView(row) : undefined;
  }

  /** Call before git takes an address: a change past its time leaves a newer choice's there. */
  refuseLateAddress(id: string): void {
    for (const field of ["origin", "contributionDestination"])
      refuseLateSave(this.db, `repo:${id}:${field}`);
  }

  /** The registry is the only writer of verified host identities and contribution consent. */
  setContribution(id: string, route: ContributionRoute): RepoView {
    const repo = this.get(id);
    if (!repo) throw new Error("That project is no longer here.");
    const contribution = contributionRouteSchema.parse(route);
    if (contribution.destination !== (repo.contribution?.destination ?? null))
      noteSave(this.db, `repo:${id}:contributionDestination`);
    this.db
      .prepare("UPDATE repos SET contribution_json = ? WHERE id = ?")
      .run(JSON.stringify(contribution), id);
    this.projection?.delete(id);
    return { ...repo, contribution, contributionChecked: true };
  }

  /** JSON null records a successful inspection without a contribution route; SQL null is undiscovered. */
  markContributionChecked(id: string): RepoView {
    this.db.prepare("UPDATE repos SET contribution_json = 'null' WHERE id = ?").run(id);
    this.projection?.delete(id);
    const repo = this.get(id);
    if (!repo) throw new Error("That project is no longer here.");
    return repo;
  }

  /**
   * Change a repo's delivery posture, autonomy flag, and/or standing rigor
   * (delivery rigor phase 3). Standard is the standing default. The personal
   * workspace takes no policy at all: it is
   * a workspace kind rather than a posture, so every patch on it is refused
   * with one message. The batch branch name is `recordBatchNames`'s alone.
   */
  configure(
    id: string,
    changes: Omit<RepoPolicyPatch, "batchBranch" | "batchBranchRules">,
  ): RepoView {
    const repo = this.checkConfigure(id, changes);
    for (const field of Object.keys(changes)) noteSave(this.db, `repo:${id}:${field}`);
    const name = changes.name ?? repo.name;
    const path = changes.path === undefined ? repo.path : realpathSync(resolve(changes.path));
    const origin =
      changes.origin === undefined ? repo.origin : changes.origin && withoutSignIn(changes.origin);
    const where =
      changes.origin === undefined
        ? { kind: repo.host?.kind ?? "none", host: repo.host?.name ?? null }
        : forgeOf(origin, this.options.knownHosts?.());
    const oldLink = join(this.fleetRoot, repo.name);
    const nextLink = join(this.fleetRoot, name);
    let oldTarget: string | undefined;
    let created = false;
    if (name !== repo.name || path !== repo.path) {
      try {
        if (lstatSync(oldLink).isSymbolicLink()) oldTarget = readlinkSync(oldLink);
      } catch {
        /* A folder moved outside the app. */
      }
      if (join(realpathSync(this.fleetRoot), name) !== path) {
        if (nextLink === oldLink && oldTarget !== undefined) unlinkSync(oldLink);
        try {
          linkFolder(path, nextLink);
          created = true;
        } catch (error) {
          if (nextLink === oldLink && oldTarget !== undefined) linkFolder(oldTarget, oldLink);
          throw error;
        }
      }
    }
    try {
      this.db.transaction(() => {
        this.db
          .prepare(
            "UPDATE repos SET name = ?, path = ?, origin = ?, forge_kind = ?, forge_host = ?, delivery = ?, autonomy = ?, rigor = ?, runs_on = ?, placement_requirements_json = ?, scope = ? WHERE id = ?",
          )
          .run(
            name,
            path,
            origin,
            where.kind,
            where.host,
            changes.delivery ?? repo.delivery,
            (changes.autonomy ?? repo.autonomy) ? 1 : 0,
            // A value the repository's own file sets never reaches the app's saved one.
            changes.rigor === undefined || fileManages(repo, "rigor")
              ? repo.fileSettings
                ? repo.fileSettings.saved.rigor
                : repo.rigor
              : changes.rigor,
            // A project that gains its first origin starts on Automatic, as
            // a new one with an origin does, unless a computer was chosen for
            // it; one that loses its origin keeps where it runs, since its
            // history then crosses from here (docs/helper.md, "Runs on").
            repo.kind === "project"
              ? origin && !repo.origin && repo.runsOn === null
                ? AUTOMATIC_COMPUTER
                : repo.runsOn
              : null,
            JSON.stringify(
              changes.placementRequirements === undefined
                ? (repo.placementRequirements ?? null)
                : changes.placementRequirements,
            ),
            changes.scope === undefined || fileManages(repo, "scope")
              ? repo.fileSettings
                ? repo.fileSettings.saved.scope
                : (repo.scope ?? null)
              : changes.scope,
            id,
          );
        forgetProjectServers(this.db);
        if (
          changes.origin !== undefined &&
          origin !== repo.origin &&
          (!repo.contribution ||
            ![repo.contribution.upstream, repo.contribution.fork].some(
              (project) => project && contributionOriginMatches(project, origin, where.kind),
            ))
        )
          this.db.prepare("UPDATE repos SET contribution_json = NULL WHERE id = ?").run(id);
        if (changes.costLimit !== undefined)
          this.costLimits.setLimit("project", id, changes.costLimit, Date.now());
        // Off keeps a record already there, with the task and evidence that started it.
        if (changes.requireChecks !== undefined && changes.requireChecks === !!repo.noChecks)
          this.db
            .prepare("UPDATE repos SET no_checks_json = ? WHERE id = ?")
            .run(changes.requireChecks ? null : JSON.stringify({ at: Date.now() }), id);
        // The person's own switch, kept either way: an off is never turned on
        // again by a reading, even one said before anything was recorded.
        if (
          changes.reviewGate !== undefined &&
          (repo.reviewGate === undefined || changes.reviewGate !== reviewGateOn(repo))
        )
          this.writeReviewGate(id, {
            state: changes.reviewGate ? "on" : "off",
            at: Date.now(),
            from: "person",
          });
        if (changes.batchGap !== undefined)
          this.db
            .prepare("UPDATE repos SET batch_gap_minutes = ? WHERE id = ?")
            .run(changes.batchGap, id);
        if (changes.contributorDisclosure !== undefined)
          this.db
            // i18n-exempt: SQL, never shown
            .prepare("UPDATE repos SET contributor_disclosure = ? WHERE id = ?")
            .run(changes.contributorDisclosure, id);
        if (changes.decisionCards !== undefined)
          this.db
            // i18n-exempt: SQL, never shown
            .prepare("UPDATE repos SET decision_cards = ? WHERE id = ?")
            .run(changes.decisionCards, id);
        if (changes.mergeNotes !== undefined)
          this.db
            // i18n-exempt: SQL, never shown
            .prepare("UPDATE repos SET merge_notes = ? WHERE id = ?")
            .run(changes.mergeNotes ? 1 : 0, id);
        // Cloud sandbox is a place Runs on names, so an ask for it from before that is kept there.
        if (changes.runsIn === CLOUD) this.writeRunsOn(id, CLOUD);
        else if (changes.runsIn !== undefined)
          this.db
            // i18n-exempt: SQL, never shown
            .prepare("UPDATE repos SET runs_in = ? WHERE id = ?")
            .run(changes.runsIn, id);
        // An account belongs to its host: a project that moves to another host leaves its own
        // behind and takes the one chosen for the new host with the move, if any.
        const account =
          where.host !== (repo.host?.name ?? null)
            ? (changes.forgeAccount ?? null)
            : changes.forgeAccount;
        if (account !== undefined) this.accounts.record(id, account);
        // As for scope and rigor: the app's saved branch stays beneath the file's.
        if (changes.workingBranch !== undefined && !fileManages(repo, "workingBranch"))
          this.db
            // i18n-exempt: SQL, never shown
            .prepare("UPDATE repos SET working_branch = ? WHERE id = ?")
            .run(changes.workingBranch, id);
        this.projects.renameForRepo(id, name);
        if (origin !== repo.origin)
          for (const listener of this.addressListeners) listener(repo, origin);
      })();
    } catch (error) {
      if (created) unlinkSync(nextLink);
      if (nextLink === oldLink && oldTarget !== undefined) linkFolder(oldTarget, oldLink);
      throw error;
    }
    this.projection?.delete(id);
    if (nextLink !== oldLink && oldTarget !== undefined) unlinkSync(oldLink);
    const next = this.get(id) as RepoView;
    if (next.runsOn !== repo.runsOn)
      for (const listener of [...this.runsOnListeners]) listener(next);
    if (next.name !== repo.name) this.namesMoved();
    return next;
  }

  /** Read the checkout's address, never trusting it as the approved destination. */
  async detectedOrigin(id: string): Promise<string | null> {
    const repo = this.get(id);
    if (!repo) throw new Error("That project is no longer here.");
    // A failed read is not proof that origin was removed.
    // Read the configured address, not an insteadOf transport rewrite.
    const remotes = await git(repo.path, ["remote"]);
    return remotes.split("\n").includes("origin") ? await folderOrigin(repo.path) : null;
  }

  /** Check a patch without changing the registry, links, or git configuration. */
  checkConfigure(id: string, changes: RepoPolicyPatch): RepoView {
    const repo = this.get(id);
    if (!repo) throw new Error(`Unknown repo_id "${id}".`);
    if (repo.kind === "personal")
      throw new Error(
        changes.name !== undefined || changes.path !== undefined || changes.origin !== undefined
          ? "The personal workspace builds in place; its details and settings cannot change."
          : "The personal workspace builds in place; its delivery, autonomy and rigor cannot change.",
      );
    if (changes.workingBranch && !workingBranchSchema.safeParse(changes.workingBranch).success)
      throw new Error(m.settingsProjectsWorkingBranchInvalid());
    const batchBranch = keptBatchBranchName(changes.batchBranch ?? "");
    const nameRefused = batchBranch && batchBranchNameRefusal(batchBranch);
    if (nameRefused) throw new Error(nameRefused);
    const accountRefused =
      changes.forgeAccount &&
      this.accounts.refusal(
        changes.origin === undefined
          ? repo.host?.name
          : forgeOf(changes.origin, this.options.knownHosts?.()).host,
        changes.forgeAccount,
      );
    if (accountRefused) throw new Error(accountRefused);
    const fromFile = fileSettingsRefusal(repo, changes);
    if (fromFile) throw new Error(fromFile);
    const name = changes.name ?? repo.name;
    let ownFolder = repo.path;
    if (changes.path !== undefined) {
      let path: string;
      try {
        if (!isAbsolute(changes.path) || !statSync(changes.path).isDirectory())
          throw new Error("Not a project folder.");
        path = realpathSync(changes.path);
      } catch {
        throw new Error("Choose an existing project folder with its full path.");
      }
      ownFolder = path;
      if (this.list().some((other) => other.id !== id && other.path === path))
        throw new Error("That folder already belongs to another project.");
      if (path !== repo.path && existsSync(repo.path)) throw new Error(m.projectsFolderMoveFirst());
    }
    // The delivery the project would have, against the host it would live on:
    // a new address can move a queue-pr project off GitHub too.
    const host =
      changes.origin === undefined
        ? repo.host
        : repoHostFrom(forgeOf(changes.origin, this.options.knownHosts?.()));
    if (
      (changes.delivery ?? repo.delivery) === "queue-pr" &&
      !deliveryChoices(host, true).includes("queue-pr")
    )
      throw new Error(BATCH_HOST_REFUSAL);
    // Only a newly chosen batch needs the runbook on: a batched project's other settings still change.
    if (changes.delivery === "queue-pr" && repo.delivery !== "queue-pr" && !this.batchesOffered())
      throw new Error(BATCHES_OFF_REFUSAL);
    // Only a project that reads pull request checks, as this patch leaves
    // it, may record that it runs none: a local merge reads no checks.
    if (
      changes.requireChecks === false &&
      !readsPullRequestChecks({
        kind: repo.kind,
        delivery: changes.delivery ?? repo.delivery,
        origin: changes.origin === undefined ? repo.origin : changes.origin,
        host,
      })
    )
      throw new Error(NO_CHECKS_REFUSAL);
    if (
      name !== repo.name &&
      (!/^[\w][\w.-]*$/.test(name) || this.adding.nameTaken(name, undefined, ownFolder))
    )
      throw new Error(
        "Choose an unused project name with letters, digits, dot, dash or underscore.",
      );
    return repo;
  }

  /** Also check git for a new folder, address, working branch or batch branch name; failure never clears a saved address. */
  async checkDetails(id: string, changes: RepoPolicyPatch): Promise<void> {
    // Before checkConfigure, which judges the deliveries against the host the
    // new address lives on, and configure, which stamps it.
    if (changes.origin !== undefined) await this.options.readSshHosts?.([changes.origin]);
    const repo = this.checkConfigure(id, changes);
    const path = changes.path ?? repo.path;
    if (changes.path !== undefined) {
      if (
        !(await isGitRepo(path)) ||
        realpathSync(await git(path, ["rev-parse", "--show-toplevel"])) !== realpathSync(path)
      )
        throw insideCheckoutRefusal();
    }
    if (changes.origin !== undefined) {
      if (changes.origin && withoutSignIn(changes.origin) !== changes.origin)
        throw new Error("Use a project address without sign-in material.");
      const remotes = await git(path, ["remote"]);
      const current = remotes.split("\n").includes("origin") ? await folderOrigin(path) : null;
      if (current !== changes.origin)
        throw new Error(
          "Where the folder points changed. Check its current address and ask again.",
        );
    }
    const branch = changes.workingBranch?.trim();
    if (branch && branch !== repo.workingBranch?.trim()) {
      const found = await branchWhereProjectLives(path, branch);
      if (!found) throw new Error(m.projectsWorkingBranchMissing({ branch }));
    }
    const name = keptBatchBranchName(changes.batchBranch ?? "");
    if (name && name !== repo.batchBranch && name !== repo.batchNames?.wait?.name) {
      const taskBranches = this.taskBranches(id);
      const refused = await batchBranchRefusal({ name, path, taskBranches, record: repo.batch });
      if (refused) throw new Error(refused);
    }
  }

  /**
   * Choose where a project's next task starts (multi-machine piece 11,
   * docs/helper.md "Runs on"): a paired computer that runs work by its id,
   * or null for this Mac. The caller checks the device and the captain-held
   * gate; a project that can run only here is refused with its reason
   * (`runsHereOnly`). A task already started keeps the computer it started on.
   */
  setRunsOn(id: string, deviceId: string | null): RepoView {
    const repo = this.get(id);
    if (!repo) throw new Error(`Unknown repo_id "${id}".`);
    const here = runsHereOnly(repo);
    if (here && deviceId !== null) throw new Error(`${repo.name}: ${here}`);
    this.writeRunsOn(id, deviceId);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.runsOnListeners]) listener(next);
    return next;
  }

  /** The one write of a project's Runs on. A Cloud sandbox saved in Runs in would win over it, so it goes. */
  private writeRunsOn(id: string, place: string | null): void {
    noteSave(this.db, `repo:${id}:runsOn`);
    this.db
      // i18n-exempt: SQL, never shown
      .prepare("UPDATE repos SET runs_on = ?, runs_in = NULLIF(runs_in, ?) WHERE id = ?")
      .run(place, CLOUD, id);
  }

  /**
   * A project's line of approved changes and its open batch (docs/forge.md,
   * "Batches of your own"), written whole by `Batches` alone; an empty
   * record clears it. The batch listeners hear a change, so Settings reads
   * the project again.
   */
  recordBatch(id: string, record: BatchRecord): RepoView | undefined {
    const repo = this.get(id);
    if (!repo) return undefined;
    const normalized = normalizeBatchRecord(record);
    const json = holdsNothing(normalized)
      ? null
      : JSON.stringify(batchRecordSchema.parse(normalized));
    // The saved record, never the row's: the row reads a filed repair the record may still lack.
    const { batch: saved } = readBatch(this.db, id);
    if (json === (saved ? JSON.stringify(saved) : null)) return repo;
    saveBatchText(this.db, id, json);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.batchListeners]) listener(next);
    return next;
  }

  /**
   * A project's saved batch controls (docs/forge.md, "Batch controls") and the repair filed for
   * its held batch, written by `Batches` alone and apart from its batch record, which a running
   * pass saves whole. The batch listeners hear a change.
   */
  recordBatchAsks(id: string, asks: BatchAsks): void {
    const repo = this.get(id);
    if (!repo) return;
    const empty = asks.waiting.length === 0 && !asks.failed && !asks.repair;
    const json = empty ? null : JSON.stringify(batchAsksSchema.parse(asks));
    if (json === (repo.batchAsks ? JSON.stringify(repo.batchAsks) : null)) return;
    // i18n-exempt: SQL, never shown
    this.db.prepare("UPDATE repos SET batch_asks_json = ? WHERE id = ?").run(json, id);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.batchListeners]) listener(next);
  }

  /**
   * The project's batch branch name in use with what waits and what is leaving (docs/forge.md,
   * "A new name waits for the checks"), decided by `BatchNames` alone and saved as one, so no
   * reader meets a name in use beside a wait it already ended. The batch listeners hear a change.
   */
  recordBatchNames(id: string, { inUse, wait, leaving }: { inUse: string } & BatchNames): void {
    const repo = this.get(id);
    if (!repo) return;
    const names = { ...(wait ? { wait } : {}), ...(leaving?.length ? { leaving } : {}) };
    const json = Object.keys(names).length ? JSON.stringify(batchNamesSchema.parse(names)) : null;
    if (
      inUse === batchBranchName(repo) &&
      json === (repo.batchNames ? JSON.stringify(repo.batchNames) : null)
    )
      return;
    this.db
      // i18n-exempt: SQL, never shown
      .prepare("UPDATE repos SET batch_branch = ?, batch_names_json = ? WHERE id = ?")
      .run(keptBatchBranchName(inUse) ?? null, json, id);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.batchListeners]) listener(next);
  }

  /**
   * Whether the app already looked in this project for files of the team
   * queue it once shipped (docs/forge.md, "A project that still carries
   * the team queue's files"), so the first mate hears of them once. The
   * mark is 0 in the column the retired queue offer kept its version in,
   * where every version was 1 or more.
   */
  teamQueueLooked(id: string): boolean {
    const row = this.db.prepare("SELECT queue_offered FROM repos WHERE id = ?").get(id) as
      | { queue_offered: number | null }
      | undefined;
    return row?.queue_offered === 0;
  }

  recordTeamQueueLooked(id: string): void {
    this.db.prepare("UPDATE repos SET queue_offered = 0 WHERE id = ?").run(id);
  }

  /**
   * Record that a project runs no pull request checks, from a crewmate's
   * declaration with its task, version and evidence (docs/forge.md, "A
   * project with no checks"). A record already there is kept as it is.
   */
  recordNoChecks(id: string, record: NoChecksRecord): RepoView | undefined {
    const repo = this.get(id);
    if (!repo || repo.kind === "personal") return undefined;
    // The repository's own file decides, so nothing the app reads moves it.
    if (repo.noChecks || fileManages(repo, "requireChecks")) return repo;
    this.db
      .prepare("UPDATE repos SET no_checks_json = ? WHERE id = ?")
      .run(JSON.stringify(noChecksRecordSchema.parse(record)), id);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.noChecksListeners])
      listener(next, { kind: "recorded", record });
    return next;
  }

  /**
   * Record that a project's merges need a person's review, from its default
   * branch's rule sets or a pull request its host read as needing one
   * (docs/forge.md, "A project whose merges need a review"). Anything
   * already recorded is kept as it is, the person's own off included, so
   * only the first finding writes.
   */
  recordReviewGate(id: string, record: Omit<ReviewGateRecord, "state">): RepoView | undefined {
    const repo = this.get(id);
    if (!repo || repo.kind === "personal") return undefined;
    if (repo.reviewGate) return repo;
    this.writeReviewGate(id, reviewGateRecordSchema.parse({ ...record, state: "on" }));
    this.projection?.delete(id);
    return this.get(id);
  }

  private writeReviewGate(id: string, record: ReviewGateRecord): void {
    // i18n-exempt: SQL, never shown
    this.db
      .prepare("UPDATE repos SET review_gate_json = ? WHERE id = ?")
      .run(JSON.stringify(record), id);
  }

  /**
   * End a project's no-checks record because a check ran on one of its
   * changes: its checks hold the merge again. `check` names that check and
   * `change` the change it ran on, in the host's words.
   */
  endNoChecks(id: string, ran: { check: string; change: string }): RepoView | undefined {
    const repo = this.get(id);
    if (!repo?.noChecks || fileManages(repo, "requireChecks")) return undefined;
    this.db.prepare("UPDATE repos SET no_checks_json = NULL WHERE id = ?").run(id);
    this.projection?.delete(id);
    const next = this.get(id) as RepoView;
    for (const listener of [...this.noChecksListeners]) listener(next, { kind: "ended", ...ran });
    return next;
  }

  /** Hears the app start or end a project's no-checks record, after it is written. */
  onNoChecks(listener: (repo: RepoView, change: NoChecksChange) => void): () => void {
    this.noChecksListeners.add(listener);
    return () => {
      this.noChecksListeners.delete(listener);
    };
  }

  /** Keep the local records tied to the approved address in the same transaction. */
  onAddressChange(listener: (former: RepoView, origin: string | null) => void): void {
    this.addressListeners.add(listener);
  }

  /** Hears each change of a project's line or open batch, after it is written; answers its own unsubscribe. */
  onBatch(listener: (repo: RepoView) => void): () => void {
    this.batchListeners.add(listener);
    return () => {
      this.batchListeners.delete(listener);
    };
  }

  /** Hears each change of a project's Runs on, after it is written; answers its own unsubscribe. */
  onRunsOn(listener: (repo: RepoView) => void): () => void {
    this.runsOnListeners.add(listener);
    return () => {
      this.runsOnListeners.delete(listener);
    };
  }

  /** Hears a project renamed, removed or changed by a move, after it is written; answers its own unsubscribe. */
  onNames(listener: () => void): () => void {
    this.nameListeners.add(listener);
    return () => {
      this.nameListeners.delete(listener);
    };
  }

  /**
   * Tells `onNames` listeners. `applyMove` runs inside its caller's
   * transaction, so that caller tells them once the write has committed.
   */
  namesMoved(): void {
    for (const listener of [...this.nameListeners]) listener();
  }

  /**
   * Drop the registration. Never deletes repo data: a repo outside the
   * fleet root - adopted, or cloned or created in a chosen projects folder -
   * loses only its fleet-root symlink; directories stay on disk.
   */
  unregister(id: string): void {
    const repo = this.get(id);
    if (repo?.name === PERSONAL_WORKSPACE_NAME) {
      throw new Error(
        `The personal workspace is the app's own and stays managed; remove a panel with ${seatTool("personalize")} instead.`,
      );
    }
    if (repo) {
      // Only ever a link: a project in the fleet root itself is a real
      // directory, and it stays.
      const link = join(this.fleetRoot, repo.name);
      try {
        if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
      } catch {
        // No link to clean (legacy row, or the user removed it) - fine.
      }
    }
    const drop = this.db.transaction(() => {
      const project = this.projects.forRepo(id);
      this.db.prepare("DELETE FROM repos WHERE id = ?").run(id);
      forgetProjectServers(this.db);
      forgetBatch(this.db, id);
      this.projection?.delete(id);
      if (!project) return;
      // The project archives once its last repository leaves, never deletes:
      // its closed tasks stay readable.
      this.projects.archiveIfEmpty(project.id);
      // One left of several (INF-4220): a project of one is named with its
      // repository, so it takes that repository's name back.
      const left = this.projects.repositoriesOf(project.id);
      if (left.length === 1 && left[0]) this.projects.renameForRepo(left[0].id, left[0].name);
    });
    drop();
    this.namesMoved();
  }

  /**
   * The project a registered repository belongs to, with how many it holds
   * (INF-4220); undefined for a repository no longer here.
   */
  projectOf(
    repoId: string,
  ): { id: string; key: string; name: string; repositories: number } | undefined {
    if (!this.get(repoId)) return undefined;
    const project = this.projects.forRepo(repoId);
    if (!project) return undefined;
    const { id, key, name } = project;
    return { id, key, name, repositories: this.projects.repositoriesOf(id).length };
  }

  /**
   * Check a move of repositories into another project (INF-5005,
   * `project-move`) and say what it would do, or refuse it in words;
   * nothing is written (`planRepositoryMove`).
   */
  planMove(repoIds: readonly string[], target: RepoMoveTarget): RepositoryMove {
    return planRepositoryMove(
      { db: this.db, projects: this.projects, get: (id) => this.get(id) },
      repoIds,
      target,
    );
  }

  /**
   * Write a checked move's repository and project rows inside the caller's
   * transaction (`applyRepositoryMove`): each repository keeps its id, name,
   * folder, settings and cost limit, and only its project changes.
   */
  applyMove(move: RepositoryMove): ProjectRecord {
    const joined = applyRepositoryMove({ db: this.db, projects: this.projects }, move);
    for (const repo of move.repos) this.projection?.delete(repo.id);
    return joined;
  }

  /**
   * Name a project of several repositories (INF-4220). A project of one is
   * named with its repository, through `configure`, as before.
   */
  renameProject(projectId: string, raw: string): { id: string; name: string; was: string } {
    const name = raw.trim();
    if (!name) throw new Error("A project needs a name.");
    const project = this.projects.get(projectId);
    if (project?.kind !== "repo" || project.archivedAt !== null)
      throw new Error("That project is not here. It may have been removed.");
    if (this.projects.repositoriesOf(projectId).length < 2)
      throw new Error(
        `${project.name} is named with its repository; rename the repository instead.`,
      );
    this.projects.rename(projectId, name);
    return { id: projectId, name, was: project.name };
  }

  private insert(spec: NewRepo): RepoView {
    const { account, ...saved } = spec;
    const repo = saveNewRepo(
      this.db,
      { ...saved, id: randomUUID().slice(0, 8) },
      this.options.knownHosts?.() ?? [],
    );
    this.projection?.delete(repo.id);
    if (!account) return repo;
    this.accounts.record(repo.id, account);
    return { ...repo, forgeAccount: account };
  }
}
