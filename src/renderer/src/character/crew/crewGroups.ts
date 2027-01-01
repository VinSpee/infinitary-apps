import { type CloudProvider, knownProvider } from "@shared/cloudSandboxes";
import type { CrewGrouping } from "@shared/preferences";

/**
 * Grouping the crew animation (docs/crew-orbits.md, "Grouping the crew"; the
 * captain's answers on INF-6955 and INF-14053): which group each crewmate
 * sits in while Appearance groups the crew by project or not at all. Pure,
 * so the desktop's stage and the phone's scene, which replays this rule's
 * own readings (scripts/generate-phone-scene.ts), read one rule.
 *
 * - A crewmate whose computer is away (out of reach, updating, connecting
 *   or removed) stays in that computer's frozen group, whatever the grouping.
 * - With no grouping, every other crewmate sits on the first mate's ring.
 * - By project, the built-in projects, Scratch and the app's own workspace,
 *   always sit with the first mate.
 * - So does the middle project: the only project of the person's own with
 *   crew, else the focused one, else none.
 * - Every other crewmate sits in its project's group.
 * - A crewmate whose project nothing names yet keeps its computer's group.
 *   The stage names a starting crewmate's project from its start's change,
 *   ahead of its board row; an older core's change names none.
 * - A crewmate in a cloud sandbox has its provider's group in its computer's
 *   place, and is never away: the first mate's computer reports it.
 */

/** The first mate's own ring, as the stage names it. */
export const HOME_GROUP = "home";
/** A project group's id is this, then the project's id: never a computer's id. */
export const PROJECT_GROUP = "project:";

/** A cloud sandbox provider's group is this, then the provider's id: never a computer's id. */
export const CLOUD_GROUP = "cloud:";

export const providerGroup = (provider: CloudProvider): string => CLOUD_GROUP + provider;

/** The group of the provider a task's row names; none for one this build does not know. */
export function cloudGroupOf(provider: string | null | undefined): string | undefined {
  const known = knownProvider(provider ?? undefined);
  return known && providerGroup(known);
}

export type GroupProject = {
  id: string;
  name: string;
  /** Scratch (no repository) or the app's own workspace (a `personal` repository). */
  builtIn: boolean;
};

export type CrewGroupingInput = {
  grouping: CrewGrouping;
  /** The board's projects, in its order. */
  projects: readonly GroupProject[];
  projectOf: (taskId: string) => string | undefined;
  /** The project the window or phone is focused on; null is All projects. */
  focus: string | null;
};

/** A crewmate on the stage: the computer or cloud provider's group it works in, and whether that is away. */
export type GroupCrew = { id: string; computer: string; away: boolean };

/** What grouping by project, or not at all, settled for one roster. */
export type GroupPlan = {
  /** Every crewmate in reach on the first mate's ring (`none`), or each by its project. */
  none: boolean;
  /** The project that orbits the first mate at full size, or none. */
  middle: string | null;
  /** The project groups that hold crew, in the board's order. */
  groups: Array<{ id: string; name: string }>;
};

/** Whether a project from the board is one of the built-in ones. */
export function builtInProject(project: { repo: { kind?: string } | null }): boolean {
  return project.repo === null || project.repo.kind === "personal";
}

/**
 * The plan for this roster, or null for grouping by computer: the choice is
 * by computer, or by project while the board names no projects yet (an older
 * home, or before the first board arrives). No grouping needs no board.
 */
export function groupPlanOf(
  input: CrewGroupingInput | null,
  crew: readonly GroupCrew[],
): GroupPlan | null {
  if (input?.grouping === "none") return { none: true, middle: null, groups: [] };
  if (input?.grouping !== "project" || input.projects.length === 0) return null;
  const byId = new Map(input.projects.map((project) => [project.id, project]));
  const placed = crew.filter((cm) => !cm.away);
  const own = new Set<string>();
  for (const cm of placed) {
    const project = byId.get(input.projectOf(cm.id) ?? "");
    if (project && !project.builtIn) own.add(project.id);
  }
  const focused = input.focus === null ? undefined : byId.get(input.focus);
  const middle =
    own.size === 1 ? ([...own][0] ?? null) : focused && !focused.builtIn ? focused.id : null;
  return {
    none: false,
    middle,
    groups: input.projects
      .filter((project) => own.has(project.id) && project.id !== middle)
      .map((project) => ({ id: PROJECT_GROUP + project.id, name: project.name })),
  };
}

/** The group a crewmate sits in under `plan`; by project, a project the board does not name keeps its computer. */
export function groupOf(plan: GroupPlan, input: CrewGroupingInput, cm: GroupCrew): string {
  if (cm.away) return cm.computer;
  if (plan.none) return HOME_GROUP;
  const projectId = input.projectOf(cm.id);
  const project = input.projects.find((p) => p.id === projectId);
  if (!project) return cm.computer;
  return project.builtIn || project.id === plan.middle ? HOME_GROUP : PROJECT_GROUP + project.id;
}
