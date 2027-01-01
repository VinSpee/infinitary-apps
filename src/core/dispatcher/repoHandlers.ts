import { forgeOf } from "@shared/forge";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { opensPullRequest, repoRemovalRefusal } from "@shared/repos";
import { batchesViewOf } from "../batches/viewSources";
import type { CoreServices } from "../coreServices";
import { blockedProjectError, SignInRequiredError, signInRefusal } from "../forge";
import {
  configureWithAccount,
  setupWithAccount,
  withMovedAccount,
} from "../forge/projectAccountChoice";
import { ProjectKeyRefusal } from "../tasks/projectKey";
import { firstCommitNotSignedLine } from "../workspace/firstCommit";
import { projectRefused } from "../workspace/forgeAuth";
import { batchNameFiles, saveWithBatchName } from "./batchNameSave";
import { saveFollowingFolder } from "./projectFolder";
import { moveRepositories } from "./repositoryMove";

type RepoHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:repos:${string}` | "inf:batches:list">]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * The repositories in Settings, Projects: adding, changing, moving and removing one, its
 * batches, and the folder new ones go to (docs/fleet.md). The core dispatcher validates
 * requests and authority before these calls.
 */
export function repoHandlers(services: CoreServices): RepoHandlers {
  return {
    "inf:repos:list": () => services.repos.list(),

    "inf:repos:setup": async (spec, accounts) => {
      try {
        const result = await setupWithAccount(services, spec);
        if (result.repo.kind === "personal")
          throw new Error("Your personal workspace is already managed and cannot be added here.");
        if (result.firstCommitNotSigned)
          services.broadcastEvent({
            type: "firstmate_note",
            ...firstCommitNotSignedLine(result.repo.name, result.firstCommitNotSigned),
          });
        if (result.created) {
          await services.projectContributions.discover(result.repo.id).catch((error: unknown) => {
            services.broadcastEvent({
              type: "firstmate_note",
              text: `Could not read contribution settings: ${error instanceof Error ? error.message : String(error)}`,
            });
          });
        }
        if (result.created && spec.project) services.tasks.invalidatePresentation("projects"); // the board's project names its repositories
        const projectId =
          result.created && !spec.project
            ? services.repos.projectOf(result.repo.id)?.id
            : undefined;
        const accountAccessFailed = [];
        if (projectId && accounts)
          for (const account of accounts) {
            try {
              await services.computerPort.at(account.deviceId ?? null).signIns.set({
                kind: "allow-new-project",
                accountId: account.accountId,
                projectId,
              });
            } catch {
              accountAccessFailed.push(account);
            }
          }
        return {
          ...result,
          repo: services.repos.get(result.repo.id) ?? result.repo,
          ...(accountAccessFailed.length ? { accountAccessFailed } : {}),
        };
      } catch (caught) {
        // A refused task key is checked before any clone, so it is never a sign-in.
        if (spec.kind === "clone" && !(caught instanceof ProjectKeyRefusal)) {
          const where = forgeOf(spec.origin, services.forges.knownHosts());
          // A host the app signs in to: github.com, or one on the person's
          // own server it knows (or knows by its name, a `.ghe.com` host).
          const name = where.host ? services.forges.nameOf(where.host) : undefined;
          if (where.host && name && !services.forges.isSignedIn(where.host))
            throw new SignInRequiredError(
              `${name} did not let this app add ${where.name ?? "this project"}. Sign in to ${name} at the top of this tab, then try again.`,
              signInRefusal({
                host: where.host,
                name,
                context: `${where.name ?? "This project"} could not be cloned. Sign in, then try again.`,
              }),
            );
          if (projectRefused(spec.origin, caught, services.forges.knownHosts())) {
            const block = await services.homeForges.projectBlock(spec.origin, {
              ...(spec.forgeAccount ? { account: spec.forgeAccount } : {}),
            });
            if (block) throw blockedProjectError(block, where.name ?? "This project");
          }
        }
        throw caught;
      }
    },
    "inf:repos:removal": (repoId) => ({
      tasks: services.supervisor.facts.activeTasksOnRepo(repoId),
    }),

    "inf:repos:remove": async (repoId) => {
      const repo = services.repos.get(repoId);
      if (!repo) throw new Error("That project is not here. It may already be removed.");
      const tasks = services.supervisor.facts.activeTasksOnRepo(repo.id);
      if (tasks.length > 0) throw new Error(repoRemovalRefusal(repo.name, tasks));
      await services.projectContributions.clearPushAddress(repo.id);
      services.repos.unregister(repo.id);
      services.tasks.invalidatePresentation("projects"); // its project may hold one fewer, or take its last one's name
      return { id: repo.id, name: repo.name };
    },
    "inf:repos:move": (repoIds, target, expected) =>
      moveRepositories(services, repoIds, target, expected),
    "inf:repos:batch-answer": (repoId, answer) => services.batches.answerOrThrow(repoId, answer),
    "inf:repos:batch-control": (repoId, control, wake?: boolean) =>
      services.batches.controlOrThrow(repoId, control, wake),
    "inf:batches:list": () => batchesViewOf(services),
    "inf:repos:configure": async (repoId, changes) => {
      if (changes.contributionDestination !== undefined) {
        const { contributionDestination, ...rest } = changes;
        const updated = await services.projectContributions.choose(
          repoId,
          contributionDestination,
          false,
        );
        if (Object.keys(rest).length === 0) return updated;
        changes = rest;
      }
      try {
        const before = services.repos.get(repoId);
        changes = await withMovedAccount(services, before, changes);
        await services.repos.checkDetails(repoId, changes);
        const current = services.repos.get(repoId);
        if (
          opensPullRequest(changes.delivery ?? current?.delivery) &&
          !(changes.origin === undefined ? current?.origin : changes.origin)
        )
          throw new Error(
            "This project is kept on this computer. Approve where it lives before choosing pull requests.",
          );
        if (changes.origin !== undefined && changes.origin !== current?.origin)
          await services.projectContributions.clearPushAddress(repoId);
        // A batch keeps one commit for each change, so a project that allows
        // only squash merges is refused batched pull requests with its reason.
        const batched = changes.delivery === "queue-pr" && current?.delivery !== "queue-pr";
        if (batched && changes.origin === undefined)
          await services.batches.refuseSquashOnly(repoId);
        return await saveWithBatchName(services, repoId, changes, (rest) =>
          saveFollowingFolder(services, repoId, rest, () =>
            configureWithAccount(services, before, repoId, rest),
          ),
        );
      } catch (caught) {
        const text = caught instanceof Error ? caught.message : String(caught);
        services.broadcastEvent({
          type: "firstmate_note",
          text: `Could not change the project's settings - ${text}`,
        });
        throw caught;
      }
    },

    "inf:repos:batch-name-files": (repoId, name) => batchNameFiles(services, repoId, name),

    "inf:repos:apply-file-settings": async (repoId, commit) => {
      await services.projectFiles.applySettings(repoId, commit);
      const repo = services.repos.get(repoId);
      if (!repo) throw new Error(`Unknown repo_id "${repoId}".`);
      return repo;
    },

    "inf:repos:offer-folder": (path) => services.projectSetups.offerFolder(path),

    // Where new projects go: refused folders throw their reason, which
    // Settings shows beside the control.
    "inf:repos:folder": () => services.repos.projectsFolder(),

    "inf:repos:folder:set": (path) => services.repos.setProjectsFolder(path),
  };
}
