import type { ChangePresentationRecord, OpenChangeInput } from "@shared/changePresentation";
import { hasChangeRequests } from "@shared/forge";
import { isForkReview, type MergeReview } from "@shared/mergeReview";
import {
  hostedPresentation,
  type PresentationDestination,
  sameProjectAnyAudience,
} from "@shared/presentationDestination";
import type { RepoView } from "@shared/repos";
import { type Forge, type ForgeChange, presentationLines, readPresentationRegion } from "../forge";
import { storyLedgers } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { git } from "../workspace/git";
import { numberLabel } from "./changeContext";
import { taskContributesUpstream } from "./workShape";

/**
 * The published story a closed task left on an already-open pull request,
 * so a follow-up task replaces that region in place and checks title and
 * human edits against it instead of treating the pull request as predating
 * saved stories.
 */
export type PriorPublishedStory = {
  /** The closed task that last published or reconciled this pull request's story. */
  taskId: string;
  /** The pull request number it wrote to. */
  number: number;
  /** The exact story region expected on the pull request now (reconciled or published). */
  region: string;
  /** Every region that closed task wrote, for finding the story after a person's edit. */
  written: readonly string[];
  /** Whether a reconciled prior region was the story alone rather than the whole description. */
  storyAlone?: true;
  /** The title that closed task last left on the pull request, when it owned the title. */
  title?: string;
  /** Whether that closed task's story had already requested the Careful review record. */
  pipelineRecord?: true;
};

export type PriorStoryLookup =
  | { kind: "prior"; prior: PriorPublishedStory }
  | { kind: "active"; owner: string }
  | { kind: "none" };

export type PriorStoryTask = Pick<
  TaskRecord,
  "id" | "key" | "status" | "branch" | "updatedAt" | "closedAt" | "delivery"
>;

export type PriorStoryInput = {
  currentTaskId: string;
  branch: string;
  number: number;
  destination: PresentationDestination;
  body?: string;
  tasks: readonly PriorStoryTask[];
};

/**
 * Finds whether an open pull request without a ledger on `currentTaskId`
 * carries a saved story published by a closed task on the same hosted project.
 * Any other open or active task holding a story ledger for that pull request
 * blocks adoption so two live tasks cannot write competing ledgers to one PR.
 */
export function priorPublishedStory({
  currentTaskId,
  branch,
  number,
  destination,
  body,
  tasks,
}: PriorStoryInput): PriorStoryLookup {
  if (!hostedPresentation(destination)) return { kind: "none" };
  const active: { owner: string; updatedAt: number; id: string }[] = [];
  const candidates: {
    prior: PriorPublishedStory;
    closedAt: number;
    updatedAt: number;
    id: string;
    findable: readonly string[];
  }[] = [];

  for (const task of tasks) {
    if (task.id === currentTaskId) continue;
    const closed = task.status === "done" || task.status === "dropped";
    for (const ledger of storyLedgers(task.delivery)) {
      if (ledger.forkNumber !== undefined) continue;
      if ((ledger.branch ?? task.branch) !== branch) continue;
      const published = ledger.published?.number === number ? ledger.published : undefined;
      const publication = ledger.publication?.number === number ? ledger.publication : undefined;
      const reconciled = ledger.reconciled?.number === number ? ledger.reconciled : undefined;
      const ledgerDestination =
        (published
          ? ledger.revisions.find((saved) => saved.revision === published.revision)?.destination
          : undefined) ??
        (publication
          ? ledger.revisions.find((saved) => saved.revision === publication.revision)?.destination
          : undefined) ??
        ledger.revisions.at(-1)?.destination;
      if (
        !ledgerDestination ||
        !hostedPresentation(ledgerDestination) ||
        !sameProjectAnyAudience(ledgerDestination, destination)
      )
        continue;

      if (!closed) {
        if (published || publication || reconciled) {
          active.push({
            owner: task.key ?? task.id,
            updatedAt: task.updatedAt,
            id: task.id,
          });
        }
        continue;
      }

      if (!published && !reconciled) continue;
      const region = reconciled
        ? reconciled.region
        : (published as NonNullable<typeof published>).region;
      const written = [publication?.region, published?.region].filter(
        (value): value is string => value !== undefined,
      );
      const storyAlone = reconciled?.story === true ? true : undefined;
      const findable = storyAlone ? [...written, region] : written;
      const title =
        published?.title ??
        (published
          ? ledger.revisions.find(
              (saved) => saved.revision === published.revision && saved.version === 2,
            )?.title
          : undefined);
      candidates.push({
        prior: {
          taskId: task.id,
          number,
          region,
          written,
          ...(storyAlone ? { storyAlone } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(ledger.pipelineRecord ? { pipelineRecord: true } : {}),
        },
        closedAt: task.closedAt ?? task.updatedAt,
        updatedAt: task.updatedAt,
        id: task.id,
        findable,
      });
    }
  }

  const [firstActive] = active;
  if (firstActive) {
    active.sort((a, b) => b.updatedAt - a.updatedAt || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
    const chosen = active[0];
    if (chosen) return { kind: "active", owner: chosen.owner };
  }
  if (candidates.length === 0) return { kind: "none" };
  candidates.sort(
    (a, b) =>
      b.closedAt - a.closedAt ||
      b.updatedAt - a.updatedAt ||
      (b.id < a.id ? -1 : b.id > a.id ? 1 : 0),
  );
  if (body !== undefined) {
    const matched = candidates.find(
      (candidate) =>
        readPresentationRegion(body, candidate.prior.taskId, candidate.findable) ===
        presentationLines(candidate.prior.region),
    );
    if (matched) return { kind: "prior", prior: matched.prior };
  }
  const newest = candidates[0];
  return newest ? { kind: "prior", prior: newest.prior } : { kind: "none" };
}

/**
 * Resolves the adopted closed-task story boundary during publication so
 * `ChangePresentations` replaces the prior region in place and checks edits
 * and renames against it.
 */
export function publishPriorContext(
  taskId: string,
  ledger: ChangePresentationRecord,
  openingPrior: PriorPublishedStory | undefined,
  existingNumber: number | undefined,
  replaceRegion: string | undefined,
): {
  prior: PriorPublishedStory | undefined;
  regionTaskId: string;
  previousRegion: string | undefined;
  written: (string | undefined)[];
  priorStoryAlone: boolean;
} {
  const prior =
    !ledger.published && openingPrior && existingNumber === openingPrior.number
      ? openingPrior
      : undefined;
  return {
    prior,
    regionTaskId: prior ? prior.taskId : taskId,
    previousRegion:
      replaceRegion ?? ledger.reconciled?.region ?? ledger.published?.region ?? prior?.region,
    written: [ledger.publication?.region, ledger.published?.region, ...(prior?.written ?? [])],
    priorStoryAlone: ledger.reconciled
      ? ledger.reconciled.story === true
      : prior?.storyAlone === true,
  };
}

/**
 * Resolves the adopted closed-task story boundary while reconciling an
 * uncertain write against the host's current description.
 */
export function reconcilePriorContext(
  taskId: string,
  ledger: ChangePresentationRecord,
  publicationRegion: string,
  prior: PriorPublishedStory | undefined,
  foundNumber: number | undefined,
): {
  priorHere: PriorPublishedStory | undefined;
  regionTaskId: string;
  written: (string | undefined)[];
} {
  const priorHere = prior && foundNumber === prior.number ? prior : undefined;
  return {
    priorHere,
    regionTaskId: priorHere ? priorHere.taskId : taskId,
    written: [
      publicationRegion,
      ledger.published?.region,
      ...(priorHere?.written ?? []),
      ...(ledger.reconciled
        ? ledger.reconciled.story
          ? [ledger.reconciled.region]
          : []
        : priorHere?.storyAlone
          ? [priorHere.region]
          : []),
    ],
  };
}

/** A selected fork PR on an upstream contribution is the author's own PR, not a review comment. */
export function isMaintainerForkReview(
  review: MergeReview | undefined,
  elsewhere: boolean | undefined,
  record: TaskRecord,
  repo: RepoView | undefined,
): boolean {
  return Boolean(
    review && isForkReview(review) && !(!elsewhere && taskContributesUpstream(record, repo)),
  );
}

/** Whether an open PR without a ledger on `taskId` has a closed-task story or an active owner. */
export async function lookupPriorStory(
  taskId: string,
  forge: Forge,
  branch: string,
  existing: ForgeChange,
  record: TaskRecord | undefined,
  candidates: (
    repoId: string | null | undefined,
    branch: string,
    number: number,
  ) => readonly PriorStoryTask[],
): Promise<
  | { kind: "prior"; prior: PriorPublishedStory }
  | { kind: "active"; said: string }
  | { kind: "none" }
> {
  if (existing.number === undefined || !hasChangeRequests(forge.kind) || !record)
    return { kind: "none" };
  const destination = forge.storyDestination
    ? await forge.storyDestination()
    : forge.attachments
      ? await forge.attachments.destination()
      : undefined;
  if (!destination) return { kind: "none" };
  const found = priorPublishedStory({
    currentTaskId: taskId,
    branch,
    number: existing.number,
    destination,
    body: existing.body,
    tasks: candidates(record.repoId, branch, existing.number),
  });
  if (found.kind !== "active") return found;
  return {
    kind: "active",
    // i18n-exempt: a tool refusal served to the crewmate
    said: `${numberLabel(forge, existing.number)} already has an active saved story on task ${found.owner}. Close that task before publishing another story to this pull request.`,
  };
}

const hasLocalCommit = (dir: string, rev: string) =>
  git(dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]).then(
    (out) => Boolean(out),
    () => false,
  );

/** Falls back to the open PR's commit on a placed carry when the closed task's branch was pruned. */
export async function resolvePlacedBranchRead(
  dir: string,
  existing: ForgeChange | null,
  carryPath: boolean,
  hasValidateRange: boolean,
  otherBranchHome: () => Promise<string>,
  bringOwnHome: () => Promise<void>,
): Promise<string> {
  try {
    return await otherBranchHome();
  } catch (caught) {
    if (!carryPath || !existing) throw caught;
    await bringOwnHome();
    if (!hasValidateRange && !(await hasLocalCommit(dir, existing.headSha))) throw caught;
    return existing.headSha;
  }
}

/** A title-only open_change leaves the PR description untouched, so only writing calls conflict with an active owner. */
export const writesChangeDescription = (
  input: Pick<OpenChangeInput, "presentation" | "body" | "around" | "record">,
): boolean =>
  input.presentation !== undefined ||
  input.body !== undefined ||
  input.around !== undefined ||
  Boolean(input.record);

/** A closed task's local branch can still resolve to an older commit than the open PR head after a follow-up pushes. */
export async function resolveRangeHead(
  dir: string,
  read: string,
  own: boolean,
  existing: ForgeChange | null,
  hasValidateRange: boolean,
): Promise<string> {
  if (hasValidateRange || own || !existing) return read;
  return (await hasLocalCommit(dir, existing.headSha)) ? existing.headSha : read;
}
