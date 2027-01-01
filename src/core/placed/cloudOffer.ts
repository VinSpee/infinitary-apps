import { createHash, randomUUID } from "node:crypto";
import {
  directionQuote,
  type PlacementRequirements,
  type PlacementSnapshot,
  publishedSystems,
} from "@shared/placement";
import { providerEnters } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import type { RepoView } from "@shared/repos";
import type { WorkShape } from "@shared/routingPolicy";
import { CLOUD } from "@shared/runsIn";
import {
  keptByUseOn,
  type PlacementCandidate,
  type PlacementDecision,
  pickable,
  type resolvePlacementRequirements,
} from "../routing/placementEngine";
import type { RoutePreview } from "../routing/router";
import type { TaskRecord } from "../storage/taskRecords";
import type { ComputerChoiceComputer, ComputerPick } from "./computerChoice";

/**
 * Whether a cloud sandbox could take a task that is about to start: `room`
 * can now, and `ask` lacks only the person's yes for the project's code.
 */
export type CloudOffer = "room" | "ask";

/** The cloud sandbox as Automatic reaches it; absent, it is never one of the places. */
export type CloudPlaces = {
  offer(record: TaskRecord, repo: RepoView): CloudOffer | undefined;
  /**
   * What the newest comparison of a task found: the standing direction that
   * sends it to a sandbox the person has not allowed yet, or undefined when
   * nothing does. It starts on a computer either way.
   */
  wants(taskId: string, direction: string | undefined): void;
};

// i18n-exempt: told to the decision model and kept in the record; a person reads `placeCloudSandbox`
export const CLOUD_PLACE_NAME = "Cloud sandbox";

/** A snapshot names the machine it chose by a digest; a sandbox is none, so its digest matches no computer's. */
// i18n-exempt: bytes for a digest, never shown
const NO_COMPUTER = createHash("sha256").update("infinitary cloud sandbox").digest("hex");

/**
 * Whether what the project and the task declare lets a sandbox take it. Every
 * provider's machine runs Linux on x64. A system or chip nobody declared was
 * filled in from the first mate's computer, which says nothing of the work. A
 * declared program does rule it out, since nothing can look for it in a
 * machine that is not made yet.
 */
export function cloudMeets(
  declared: readonly (PlacementRequirements | undefined)[],
  resolved: Pick<
    ReturnType<typeof resolvePlacementRequirements>,
    "systems" | "chips" | "inherited"
  >,
): boolean {
  return (
    (resolved.inherited.includes("systems") || resolved.systems.includes("linux")) &&
    (resolved.inherited.includes("chips") || resolved.chips.includes("x64")) &&
    declared.every((each) => (each?.tools ?? []).every((tool) => tool === "git"))
  );
}

/** Work of its own: a review follows its builder, and work built on another task's needs that task's files. */
export function cloudTakes(shape: WorkShape | null | undefined): boolean {
  return shape?.kind !== "review" && !shape?.built_on;
}

/**
 * The model the task would run on in a sandbox, which its crewmate reaches
 * from the first mate's computer: undefined where that computer has none that
 * works there, or where another computer that can take the task serves a
 * better one, so that a pick never changes the task's model.
 */
export function cloudModel(
  candidates: readonly PlacementCandidate[],
  rows: PlacementDecision["candidates"],
): RoutePreview | undefined {
  const home = candidates.find((each) => each.computerId === null);
  const model = home?.model;
  const choice = model?.result.choice;
  if (
    !home ||
    !model ||
    !choice ||
    home.projectAccess !== "available" ||
    model.requiresReasoningWait ||
    model.result.levelsWait ||
    keptByUseOn(model) ||
    model.named?.served === false ||
    !providerEnters(servedProviderOf(choice.provider), CLOUD)
  )
    return undefined;
  const better = rows.some(
    (row) =>
      pickable(row) && row.model?.result.choice && row.model.preferenceRank < model.preferenceRank,
  );
  return better ? undefined : model;
}

export function cloudPlace(model: RoutePreview): ComputerChoiceComputer {
  const choice = model.result.choice;
  return {
    computerId: CLOUD,
    name: CLOUD_PLACE_NAME,
    here: false,
    cloud: true,
    status: "room",
    ...(choice ? { model: `${choice.provider}/${choice.id}` } : {}),
    bestModel: true,
    continued: false,
  };
}

/** What a task keeps of Automatic's choice of a sandbox, which `placeOf` then reads as its place. */
export function cloudSnapshot(chosen: {
  pick: ComputerPick;
  direction: string;
  /** The computers it was compared with, as they were then. */
  computers: PlacementSnapshot["candidates"];
  model: RoutePreview;
  requirements: ReturnType<typeof resolvePlacementRequirements>;
  acceptedFallback: boolean;
  origin?: string | undefined;
}): PlacementSnapshot | undefined {
  const { pick, direction, computers, model, requirements, acceptedFallback, origin } = chosen;
  const { choice } = model.result;
  if (!choice) return undefined;
  const systems = publishedSystems(requirements.systems);
  return {
    version: 1,
    at: Date.now(),
    computerId: CLOUD,
    computerName: CLOUD_PLACE_NAME,
    physicalComputerId: NO_COMPUTER,
    orderId: `prepare:${randomUUID()}`,
    ...(origin ? { origin } : {}),
    picked: {
      ...(pick.source ? { source: pick.source } : {}),
      direction: directionQuote(direction),
    },
    demand: requirements.demand,
    model: choice,
    acceptedFallback,
    requirements: {
      ...(systems ? { systems } : {}),
      chips: requirements.chips,
      tools: requirements.tools,
      profile: requirements.profile,
      ...(requirements.inherited.length ? { inherited: requirements.inherited } : {}),
    },
    candidateCount: computers.length + 1,
    candidates: [
      {
        computerId: CLOUD,
        name: CLOUD_PLACE_NAME,
        physicalComputerId: null,
        rejections: [],
        missingTools: [],
        reading: { status: "unknown", reason: "missing" },
        factsAgeMs: null,
        capacity: null,
        reserved: { cpu: 0, memoryBytes: 0 },
        remaining: null,
        model: choice,
        preferenceRank: Number.isFinite(model.preferenceRank) ? model.preferenceRank : null,
      },
      // The saved summary holds 64 places.
      ...computers.slice(0, 63),
    ],
  };
}
