import { lstatSync, mkdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { forgeOf, withoutSignIn } from "@shared/forge";
import {
  type ProjectsFolderView,
  type RepoDelivery,
  type RepoHost,
  type RepoKind,
  type RepoSetupCheck,
  type RepoSetupKind,
  type RepoSetupResult,
  type RepoSetupSpec,
  type RepoView,
  repoHostFrom,
} from "@shared/repos";
import type { FolderComputers } from "../computers/folders";
import type { FileRouter } from "../files/fileRouter";
import { PERSONAL_WORKSPACE_NAME } from "../paths";
import { folderLinkType } from "../platform";
import type { AppDatabase } from "../storage/db";
import { joinableProject, type ProjectRecord, type ProjectStore } from "../storage/projectStore";
import { cloneProject } from "./clone";
import { writeFirstCommit } from "./firstCommit";
import { FolderArrivals } from "./folderArrivals";
import { git, isGitRepo } from "./git";
import { HELD, heldFoldersWords, pathKindWithin } from "./heldReads";
import type { RepoAccounts } from "./repoAccounts";
import {
  cleanName,
  insideCheckoutRefusal,
  nameFromOrigin,
  sameOrInside,
  sameProject,
} from "./repoFolders";
import type { RepoRegistryOptions } from "./repoRegistry";
import { ROW_COLUMNS, type Row } from "./repoRows";

/** A folder itself, never a link to one: a fleet-root index link is not a project's folder. */
function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A folder's origin as its git settings hold it, less any sign-in written
 * into it, which stays in the folder's own settings for its git. Rejects when
 * the folder has none.
 */
export async function folderOrigin(dir: string): Promise<string> {
  return withoutSignIn(await git(dir, ["config", "--get", "remote.origin.url"]));
}

/** The remote a folder's own git repository names as origin; undefined inside another repository. */
async function remoteOf(dir: string): Promise<string | undefined> {
  try {
    if (realPath(await git(dir, ["rev-parse", "--show-toplevel"])) !== realPath(dir))
      return undefined;
    return (await folderOrigin(dir)) || undefined;
  } catch {
    return undefined;
  }
}

export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A fleet-root link to a project folder: a junction on Windows (`folderLinkType`). */
export function linkFolder(target: string, path: string): void {
  symlinkSync(target, path, folderLinkType());
}

/** Where a new repository goes: a task key of its own, or the existing project it joins by key. */
type Into = {
  key?: string | undefined;
  project?: string | undefined;
  /** The host's number for the code-host account a clone uses (docs/forge.md, "Several accounts on one host"). */
  account?: string | undefined;
};

/** A large project over a slow line clones in this; a remote that never answers does not hold the setup forever. */
const CLONE_TIMEOUT_MS = 60 * 60 * 1000;

/** What the registry saves for a new project (`RepoRegistry.insert`). */
export type NewRepo = {
  name: string;
  path: string;
  setupKind: RepoSetupKind;
  kind?: RepoKind;
  origin: string | null;
  delivery: RepoDelivery;
  /** The task key chosen for it, checked free; derived from the name when absent. */
  projectKey?: string | undefined;
  /** The existing project it joins, by id, checked joinable. */
  project?: string | undefined;
  /** The code-host account it uses, chosen as it was added. */
  account?: string | undefined;
};

/** What `RepoRegistry` lends this: its reads, and the one write of a project's row. */
type RegistrySide = {
  list: () => RepoView[];
  savedView: (row: Row) => RepoView;
  projectsFolder: () => ProjectsFolderView;
  insert: (spec: NewRepo) => RepoView;
};

/**
 * Adding a project for `RepoRegistry`: what `setup` does and what `check`
 * says it would do, the folder and the name a new project gets, and its link
 * in the fleet root. The registry saves the row.
 */
export class RepoSetup {
  private readonly arrivals = new FolderArrivals();

  constructor(
    private readonly db: AppDatabase,
    private readonly fleetRoot: string,
    private readonly options: Pick<
      RepoRegistryOptions,
      "knownHosts" | "readSshHosts" | "signingWaitMs"
    >,
    private readonly projects: ProjectStore,
    private readonly accounts: RepoAccounts,
    private readonly registry: RegistrySide,
  ) {}

  /**
   * Add a project. A project already on the list is answered as it is, its
   * key unchanged; a chosen task key is checked before anything is cloned,
   * created or linked, so a refused key leaves nothing behind.
   */
  async setup(spec: RepoSetupSpec): Promise<RepoSetupResult> {
    mkdirSync(this.fleetRoot, { recursive: true });
    const into = { key: spec.key, project: spec.project };
    if (spec.kind === "clone")
      return this.clone(spec.origin, spec.name, { ...into, account: spec.forgeAccount });
    if (spec.kind === "init") return this.init(spec.name, into);
    if (spec.computer !== undefined)
      return this.bringOver(spec.computer, spec.path, spec.name, into);
    return this.adopt(spec.path, spec.name, into);
  }

  /** Binds the computers a folder may be added from, once the computer port is up. */
  bindFolders(computers: FolderComputers, fetchCopy: FileRouter["fetchCopy"]): void {
    this.arrivals.bind(computers, fetchCopy);
  }

  /** The project already on the list with this origin, if any. */
  private sameOrigin(origin: string | null): RepoView | undefined {
    if (!origin) return undefined;
    const row = this.db
      .prepare(`SELECT ${ROW_COLUMNS} FROM repos WHERE origin = ? AND kind = 'project'`)
      .get(origin) as Row | undefined;
    return row ? this.registry.savedView(row) : undefined;
  }

  /**
   * Adds a folder on a computer that runs work as a project (docs/fleet.md,
   * "A folder on another computer"): the home copies it into the projects
   * folder (`FolderArrivals`), then adds the copy as adopt adds a folder. A
   * folder with an origin another project already has is answered as that
   * project.
   */
  private async bringOver(
    computerId: string,
    path: string,
    name: string | undefined,
    into: Into,
  ): Promise<RepoSetupResult> {
    const there = await this.arrivals.look(computerId, path);
    const { origin } = there;
    const existing = this.sameOrigin(origin);
    if (existing) return { repo: existing, created: false };
    const place = this.placeOf(into);
    const parent = this.newProjectParent();
    const repoName = this.uniqueName(name ?? there.facts.name, parent);
    const target = join(parent, repoName);
    const folder = await this.arrivals.copy(there, target);
    this.linkFromFleetRoot(parent, repoName);
    const firstCommit = await this.ensureInitialCommit(target);
    const repo = await this.insertReading({
      name: repoName,
      path: target,
      setupKind: "adopt",
      origin,
      delivery: origin ? "direct-pr" : "local-only",
      ...place,
    });
    return {
      repo,
      created: true,
      copiedFrom: { computer: there.source.name, folder },
      ...firstCommit,
    };
  }

  /** What `bringOver` would do, read without bundling anything. */
  private async checkThere(
    computerId: string,
    spec: Extract<RepoSetupSpec, { kind: "adopt" }>,
    lives: (origin: string | null) => Promise<RepoHost>,
  ): Promise<RepoSetupCheck> {
    const { source, facts, origin, keptAs } = await this.arrivals.look(computerId, spec.path);
    const existing = this.sameOrigin(origin);
    if (existing) return { existing };
    return {
      name: this.uniqueName(spec.name ?? facts.name, this.newProjectParent()),
      origin,
      host: await lives(origin),
      startsGit: false,
      from: {
        computer: source.name,
        folder: facts.folder,
        git: facts.git,
        ...(keptAs ? { folderOrigin: keptAs } : {}),
      },
      ...this.chosenPlace(spec),
    };
  }

  /**
   * What `setup` would do with a spec, read without writing anything (the
   * setup card, docs/fleet.md "Asking the first mate to add a project"): the
   * project already on the list - the same folder, or another project with
   * the same origin - or the name it would get and where it lives. A spec
   * setup would refuse throws the same reason now.
   */
  async check(spec: RepoSetupSpec): Promise<RepoSetupCheck> {
    const lives = async (origin: string | null) => {
      await this.options.readSshHosts?.([origin]);
      return repoHostFrom(forgeOf(origin, this.options.knownHosts?.() ?? []));
    };
    if (spec.kind === "clone") {
      const origin = withoutSignIn(spec.origin.trim());
      if (!origin) throw new Error("clone needs a remote URL in origin.");
      const existing = this.sameOrigin(origin);
      if (existing) return { existing };
      const parent = this.newProjectParent();
      const left = await this.leftFolder(spec.name ?? nameFromOrigin(origin), parent, origin);
      if (left)
        return {
          name: left.name,
          origin: left.origin,
          host: await lives(left.origin),
          startsGit: false,
          leftFolder: left.path,
          ...this.chosenPlace(spec),
        };
      const name = this.uniqueName(spec.name ?? nameFromOrigin(origin), parent);
      return {
        name,
        origin,
        host: await lives(origin),
        startsGit: false,
        ...this.chosenPlace(spec),
      };
    }
    if (spec.kind === "init") {
      const name = spec.name.trim();
      if (!/^[\w][\w.-]*$/.test(name)) {
        throw new Error(
          `"${spec.name}" is not a usable project name; use letters, digits, dot, dash, underscore.`,
        );
      }
      if (this.nameTaken(name, this.newProjectParent())) {
        throw new Error(`A fleet entry named "${name}" already exists; pick another name.`);
      }
      return { name, origin: null, host: null, startsGit: false, ...this.chosenPlace(spec) };
    }
    if (spec.computer !== undefined) return this.checkThere(spec.computer, spec, lives);
    const abs = resolve(spec.path.trim());
    const kind = await pathKindWithin(abs);
    if (kind === HELD) throw new Error(heldFoldersWords([abs]));
    if (kind !== "folder") throw new Error(`No folder exists at ${abs}.`);
    const left = this.inFleetRoot(abs);
    const here = left ? this.ownerOf(left) : this.atPath(abs);
    if (here) return { existing: here };
    const top = await this.insideCheckout(left ?? abs);
    if (top) return { existing: top };
    const startsGit = !(await isGitRepo(abs));
    const origin = startsGit
      ? null
      : await folderOrigin(abs)
          .then((url) => url || null)
          .catch(() => null);
    const existing = this.sameOrigin(origin);
    if (existing) return { existing };
    return {
      name: this.uniqueName(spec.name ?? basename(abs), undefined, left && realPath(left)),
      origin,
      host: await lives(origin),
      startsGit,
      ...(left ? { leftFolder: left } : {}),
      ...this.chosenPlace(spec),
    };
  }

  /** A chosen task key as a check reads it: normalized, or refused in words. */
  private chosenKey(key: string | undefined): { key?: string } {
    return key === undefined ? {} : { key: this.projects.freeKey(key) };
  }

  /**
   * Where a new repository goes, as a check reads it: the existing project
   * it joins (INF-4220), or the task key chosen for its own; refused in words.
   */
  private chosenPlace(spec: { key?: string | undefined; project?: string | undefined }): {
    key?: string;
    project?: { key: string; name: string };
  } {
    if (spec.project === undefined) return this.chosenKey(spec.key);
    const joined = this.joining(spec.project, spec.key);
    return { project: { key: joined.key, name: joined.name } };
  }

  private joining(projectKey: string, key: string | undefined): ProjectRecord {
    if (key !== undefined)
      throw new Error("A repository joins a project or gets a task key of its own, never both.");
    const project = this.projects.byKey(projectKey.trim());
    if (!project) throw new Error(`No project has the task key ${projectKey.trim()}.`);
    joinableProject(this.db, project.id);
    return project;
  }

  /** What `insert` saves for a chosen place: the project id it joins, or its own task key. */
  private placeOf(into: Into): { projectKey?: string; project?: string } {
    if (into.project === undefined) return { projectKey: this.chosenKey(into.key).key };
    return { project: this.joining(into.project, into.key).id };
  }

  private async clone(
    originRaw: string,
    name: string | undefined,
    into: Into,
  ): Promise<RepoSetupResult> {
    // Git clones with the address as given, so the folder keeps a sign-in in
    // it for its own git; everything the app keeps names the place without it.
    const given = originRaw.trim();
    const origin = withoutSignIn(given);
    if (!origin) throw new Error("clone needs a remote URL in origin.");
    const existing = this.db
      .prepare(`SELECT ${ROW_COLUMNS} FROM repos WHERE origin = ? AND setup_kind = 'clone'`)
      .get(origin) as Row | undefined;
    if (existing) return { repo: this.registry.savedView(existing), created: false };
    const place = this.placeOf(into);
    const parent = this.newProjectParent();
    const left = await this.leftFolder(name ?? nameFromOrigin(origin), parent, origin);
    if (left) {
      const index = join(this.fleetRoot, left.name);
      if (left.path !== index) linkFolder(left.path, index);
      const firstCommit = await this.ensureInitialCommit(left.path);
      const repo = await this.insertReading({
        name: left.name,
        path: left.path,
        setupKind: "clone",
        origin: left.origin,
        delivery: "direct-pr",
        ...place,
        account: into.account,
      });
      return {
        repo,
        created: true,
        leftFolder: left.path,
        ...firstCommit,
      };
    }
    const repoName = this.uniqueName(name ?? nameFromOrigin(origin), parent);
    const target = join(parent, repoName);
    const cloned = await this.accounts.whileCloning(origin, into.account, () =>
      cloneProject(given, target, { bare: false, timeoutMs: CLONE_TIMEOUT_MS }),
    );
    this.linkFromFleetRoot(parent, repoName);
    // An empty remote's answer here: seed it like init so task worktrees can branch.
    const firstCommit = cloned.empty ? await this.ensureInitialCommit(target) : {};
    const repo = await this.insertReading({
      name: repoName,
      path: target,
      setupKind: "clone",
      origin,
      delivery: "direct-pr",
      ...place,
      account: into.account,
    });
    return { repo, created: true, ...firstCommit };
  }

  private async init(nameRaw: string, into: Into): Promise<RepoSetupResult> {
    const name = nameRaw.trim();
    if (!/^[\w][\w.-]*$/.test(name)) {
      throw new Error(
        `"${nameRaw}" is not a usable project name; use letters, digits, dot, dash, underscore.`,
      );
    }
    const parent = this.newProjectParent();
    if (this.nameTaken(name, parent)) {
      throw new Error(`A fleet entry named "${name}" already exists; pick another name.`);
    }
    const place = this.placeOf(into);
    const target = join(parent, name);
    await git(parent, ["init", "-b", "main", name]);
    this.linkFromFleetRoot(parent, name);
    const firstCommit = await this.ensureInitialCommit(target);
    const repo = this.registry.insert({
      name,
      path: target,
      setupKind: "init",
      origin: null,
      delivery: "local-only",
      ...place,
    });
    return { repo, created: true, ...firstCommit };
  }

  private async adopt(
    pathRaw: string,
    name: string | undefined,
    into: Into,
  ): Promise<RepoSetupResult> {
    const abs = resolve(pathRaw.trim());
    let isDirectory = false;
    try {
      isDirectory = statSync(abs).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) throw new Error(`No folder exists at ${abs}.`);
    const left = this.inFleetRoot(abs);
    const existing = left ? this.ownerOf(left) : this.atPath(abs);
    if (existing) return { repo: existing, created: false };
    const top = await this.insideCheckout(left ?? abs);
    if (top) return { repo: top, created: false };
    const place = this.placeOf(into);
    const path = left ?? abs;

    const initializedGit = !(await isGitRepo(path));
    if (initializedGit) await git(path, ["init", "-b", "main"]);
    const firstCommit = await this.ensureInitialCommit(path);
    const origin = await folderOrigin(path)
      .then((url) => url || null)
      .catch(() => null);
    const repoName = this.uniqueName(name ?? basename(path), undefined, left && realPath(left));
    // The linked reference (captain's call): the fleet root indexes the
    // repo, the data stays put. A folder already in the fleet root indexes
    // itself under its own name.
    if (path !== join(this.fleetRoot, repoName)) linkFolder(path, join(this.fleetRoot, repoName));
    const repo = await this.insertReading({
      name: repoName,
      path,
      setupKind: "adopt",
      origin,
      delivery: origin ? "direct-pr" : "local-only",
      ...place,
    });
    return {
      repo,
      created: true,
      ...(initializedGit ? { initializedGit } : {}),
      ...firstCommit,
      ...(left ? { leftFolder: left } : {}),
    };
  }

  /**
   * A folder picked inside the fleet root, as the fleet root names it: only
   * a real folder directly in it, not the personal workspace's, is added -
   * a removed project's folder, linked where it is (docs/fleet.md, "Adding
   * a removed project back"). The root itself, an index link and a folder
   * inside a project are refused. Undefined for a folder outside the fleet
   * root.
   */
  private inFleetRoot(abs: string): string | undefined {
    const roots = [this.fleetRoot, realPath(this.fleetRoot)];
    if (!roots.some((root) => sameOrInside(abs, root))) return undefined;
    const name = basename(abs);
    if (!roots.includes(dirname(abs)) || name === PERSONAL_WORKSPACE_NAME || !isRealFolder(abs))
      throw new Error(`${abs} is already inside the fleet root; it needs no adoption.`);
    return join(this.fleetRoot, name);
  }

  /**
   * The project registered at the top of the git checkout a folder sits
   * inside (INF-8428). A task's working copy is always the whole repository,
   * so a folder below the top is never a project of its own: it answers the
   * project at the top, or is refused when none is registered there.
   * Undefined for a folder that is the top of its own repository, or in none.
   */
  private async insideCheckout(path: string): Promise<RepoView | undefined> {
    if (!(await isGitRepo(path))) return undefined;
    const top = await git(path, ["rev-parse", "--show-toplevel"]);
    if (realPath(top) === realPath(path)) return undefined;
    const owner = this.ownerOf(top);
    if (!owner) throw insideCheckoutRefusal();
    return owner;
  }

  /** The registered repository at exactly `path`. */
  private atPath(path: string): RepoView | undefined {
    const row = this.db.prepare(`SELECT ${ROW_COLUMNS} FROM repos WHERE path = ?`).get(path) as
      | Row
      | undefined;
    return row && this.registry.savedView(row);
  }

  /** The registered repository whose working folder `path` is, however either path is spelled. */
  private ownerOf(path: string): RepoView | undefined {
    const real = realPath(path);
    return this.registry.list().find((repo) => repo.path === path || realPath(repo.path) === real);
  }

  /**
   * The folder a removed project left where new projects go, or in the
   * fleet root where they went before another folder was chosen: under the
   * name a clone of `origin` would take or a numbered name after it, a real
   * folder no project holds, the top of its own git repository, whose remote
   * is the same project. Removing a project leaves its folder, so adding it
   * back links that folder where it is instead of cloning a second copy
   * beside it named with -2.
   */
  private async leftFolder(
    base: string,
    parent: string,
    origin: string,
  ): Promise<{ name: string; path: string; origin: string } | undefined> {
    const known = this.options.knownHosts?.() ?? [];
    const cleaned = cleanName(base);
    for (let i = 0; ; i += 1) {
      const name = i === 0 ? cleaned : `${cleaned}-${i + 1}`;
      // The numbered names a clone would skip end at the first free one.
      if (!this.nameTaken(name, parent)) return undefined;
      if (name === PERSONAL_WORKSPACE_NAME) continue;
      if (this.named(name)) continue;
      const index = join(this.fleetRoot, name);
      // A folder in a chosen folder is linked from the fleet root under its
      // name, so it is taken only while that name is free there.
      const places = parent === this.fleetRoot ? [index] : [join(parent, name), index];
      for (const path of places) {
        if (path !== index && exists(index)) continue;
        if (!isRealFolder(path) || this.ownerOf(path)) continue;
        const remote = await remoteOf(path);
        if (remote && sameProject(remote, origin, known)) return { name, path, origin: remote };
      }
    }
  }

  /** `insert`, once the SSH config's host for the origin's alias is read. */
  private async insertReading(spec: NewRepo): Promise<RepoView> {
    await this.options.readSshHosts?.([spec.origin]);
    return this.registry.insert(spec);
  }

  /** The first commit `writeFirstCommit` wrote, as a setup's answer says it. */
  private async ensureInitialCommit(
    dir: string,
  ): Promise<Pick<RepoSetupResult, "createdInitialCommit" | "firstCommitNotSigned">> {
    const first = await writeFirstCommit(dir, this.options.signingWaitMs);
    if (!first.created) return {};
    return {
      createdInitialCommit: true,
      ...(first.notSigned
        ? { firstCommitNotSigned: { unanswered: first.notSigned.unanswered } }
        : {}),
    };
  }

  /**
   * The folder a clone or init creates its directory in. A chosen folder
   * that is no longer there - a drive not plugged in, a folder removed -
   * refuses the setup rather than being made anew where nobody picked.
   */
  private newProjectParent(): string {
    const { path, custom } = this.registry.projectsFolder();
    if (!custom) return this.fleetRoot;
    let isDirectory = false;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      throw new Error(
        `The folder chosen for new projects, ${path}, is not there. Reconnect the drive it is on, or choose another folder in Settings under Projects.`,
      );
    }
    return path;
  }

  /** A new project outside the fleet root is indexed there by a link, like an adopted one. */
  private linkFromFleetRoot(parent: string, name: string): void {
    if (parent === this.fleetRoot) return;
    linkFolder(join(parent, name), join(this.fleetRoot, name));
  }

  /** Whether a registered repository has this name. */
  private named(name: string): boolean {
    return this.db.prepare("SELECT 1 FROM repos WHERE name = ?").get(name) !== undefined;
  }

  /**
   * Taken in the registry, in the fleet root's index, or - for a directory
   * about to be created in a chosen projects folder - already there.
   */
  nameTaken(name: string, parent?: string, ownFolder?: string): boolean {
    // The personal workspace's name is reserved even before its directory
    // exists, so a clone or init never lands where the seeder will write.
    if (name === PERSONAL_WORKSPACE_NAME) return true;
    if (this.named(name)) return true;
    return [this.fleetRoot, ...(parent && parent !== this.fleetRoot ? [parent] : [])].some(
      (dir) => {
        try {
          const entry = join(dir, name);
          const stat = lstatSync(entry);
          if (ownFolder && stat.isDirectory() && realpathSync(entry) === ownFolder) return false;
          return true;
        } catch {
          return false;
        }
      },
    );
  }

  /** `ownFolder`, a real path, is the folder being added, which never takes its own name. */
  private uniqueName(base: string, parent?: string, ownFolder?: string): string {
    const cleaned = cleanName(base);
    for (let i = 0; ; i += 1) {
      const candidate = i === 0 ? cleaned : `${cleaned}-${i + 1}`;
      if (!this.nameTaken(candidate, parent, ownFolder)) return candidate;
    }
  }
}
