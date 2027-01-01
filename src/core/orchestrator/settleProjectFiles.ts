import { type Said, said, saidList, saidMark } from "@shared/i18n/said";
import {
  type ProjectFileChange,
  type ProjectSettingChange,
  projectFileReach,
  projectSettingSaid,
} from "@shared/projectFiles";
import { crewSectionsOf, projectRunbookId, type RunbookManifest } from "@shared/runbooks";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

/** What the project files line reads of the host: the rules, runbooks and panels each repository brought. */
type ProjectFilesReading = Pick<
  CrewSupervisorOptions,
  "fileRules" | "projectPanels" | "projectRunbooks"
>;

/**
 * What merging does to one runbook a repository's own folder brings
 * (docs/project-files.md, "On a merge card"): a new one arrives off in
 * the repository's project, and a change names the parts it reaches,
 * which apply at once since the captain's merge brings them.
 */
function projectRunbookSaid(
  options: ProjectFilesReading,
  repoId: string | undefined,
  reach: Extract<ReturnType<typeof projectFileReach>[number], { kind: "runbook" }>,
): Said {
  const known =
    repoId === undefined
      ? undefined
      : options.projectRunbooks?.folderOf(projectRunbookId(repoId, reach.folder));
  const runbook = known?.manifest.name ?? reach.folder;
  const project =
    repoId === undefined ? undefined : options.projectRunbooks?.projectOf(repoId)?.name;
  if (reach.change === "add")
    return project
      ? said("projectFilesMergeRunbookAdd", { runbook, project })
      : said("projectFilesMergeRunbookAddHere", { runbook });
  if (reach.change === "remove") return said("projectFilesMergeRunbookRemove", { runbook });
  const parts = runbookPartsOf(reach.files, known?.manifest);
  return said("projectFilesMergeRunbookChange", {
    runbook,
    parts: saidList(parts),
  });
}

/**
 * What merging does to one panel a repository's own folder brings
 * (docs/project-files.md, "On a merge card"): a new one arrives off, and a
 * change applies at once only within what was agreed.
 */
function projectPanelSaid(
  options: ProjectFilesReading,
  repoId: string | undefined,
  reach: Extract<ReturnType<typeof projectFileReach>[number], { kind: "panel" }>,
): Said {
  const known =
    repoId === undefined
      ? undefined
      : options.projectPanels
          ?.views()
          .find((view) => view.repository.id === repoId && view.folder === reach.folder);
  const panel = known?.title ?? reach.folder;
  const project =
    known?.project.name ??
    (repoId === undefined ? undefined : options.projectRunbooks?.projectOf(repoId)?.name);
  if (reach.change === "add")
    return project
      ? said("projectFilesMergePanelAdd", { panel, project })
      : said("projectFilesMergePanelAddHere", { panel });
  if (reach.change === "remove") return said("projectFilesMergePanelRemove", { panel });
  return said("projectFilesMergePanelChange", { panel });
}

/** One sentence per rule or file the change reaches under `.infinitary/`, or nothing. */
export function projectFilesLine(
  options: ProjectFilesReading,
  repoId: string | undefined,
  changes: readonly ProjectFileChange[],
  settings: readonly ProjectSettingChange[],
): string {
  const names = new Map(
    (repoId ? (options.fileRules?.(repoId) ?? []) : []).flatMap((rule) =>
      rule.source && rule.name ? [[rule.source.key, rule.name] as const] : [],
    ),
  );
  const sentences = projectFileReach(changes).flatMap((reach) => {
    if (reach.kind === "settings")
      return settings.length > 0
        ? settings.map(projectSettingSaid)
        : [said("projectFilesMergeSettings")];
    if (reach.kind === "other") return said("projectFilesMergeOther", { path: reach.path });
    if (reach.kind === "runbook") return projectRunbookSaid(options, repoId, reach);
    if (reach.kind === "panel") return projectPanelSaid(options, repoId, reach);
    const rule = names.get(reach.key) ?? reach.key;
    if (reach.change === "add") return said("projectFilesMergeAdd", { rule });
    if (reach.change === "remove") return said("projectFilesMergeRemove", { rule });
    return reach.part === "prompt"
      ? said("projectFilesMergePrompt", { rule })
      : reach.part === "times"
        ? said("projectFilesMergeTimes", { rule })
        : said("projectFilesMergeBoth", { rule });
  });
  return sentences.length
    ? `<div class="inf-foot-files" data-project-files>${sentences.map((words) => saidMark(words, "p")).join("")}</div>`
    : "";
}

/**
 * The parts of a project's runbook a change reaches, by its changed files
 * inside the runbook's folder and the manifest the app last read, in the
 * order its line names them; a file the manifest does not name is among
 * its other files.
 */
function runbookPartsOf(
  files: readonly string[],
  manifest: RunbookManifest | undefined,
): [RunbookPartWord, ...RunbookPartWord[]] {
  const crew = new Set(manifest ? crewSectionsOf(manifest).map((section) => section.file) : []);
  const skills = manifest?.skills?.replace(/\/+$/, "");
  const parts = new Set<RunbookPartWord>();
  for (const file of files) {
    if (file === "runbook.json") parts.add("projectFilesRunbookPartManifest");
    else if (file === manifest?.firstmate) parts.add("projectFilesRunbookPartGuide");
    else if (crew.has(file)) parts.add("projectFilesRunbookPartCrew");
    else if (skills && file.startsWith(`${skills}/`)) parts.add("projectFilesRunbookPartSkills");
    else parts.add("projectFilesRunbookPartOther");
  }
  const ordered = RUNBOOK_PART_ORDER.filter((part) => parts.has(part));
  return ordered.length
    ? (ordered as [RunbookPartWord, ...RunbookPartWord[]])
    : ["projectFilesRunbookPartOther"];
}

const RUNBOOK_PART_ORDER = [
  "projectFilesRunbookPartGuide",
  "projectFilesRunbookPartCrew",
  "projectFilesRunbookPartSkills",
  "projectFilesRunbookPartManifest",
  "projectFilesRunbookPartOther",
] as const;
type RunbookPartWord = (typeof RUNBOOK_PART_ORDER)[number];
