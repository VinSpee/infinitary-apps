import { said } from "@shared/i18n/said";
import { type HooksGap, hooksGap } from "../workspace/copyHooks";
import { installSaid } from "../workspace/installText";
import type { DependencyInstall } from "../workspace/workspaceService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

/**
 * Records how a working copy's install went, a first turn's or a moved
 * task's, and whether the project's Git hooks run there. Returns what the
 * crewmate's next turn is told, when something was left undone: a missing
 * hook lets a commit pass with no word from Git (#2875). A quit meanwhile
 * closes the record (`disposed`), so nothing is read or written after one.
 */
export async function recordInstall(
  { options, disposed }: { options: CrewSupervisorOptions; disposed: () => boolean },
  taskId: string,
  install: DependencyInstall,
): Promise<string | undefined> {
  if (disposed()) return undefined;
  const repoId = options.tasks.get(taskId)?.repoId;
  const gap = install.hooks
    ? await hooksGap(repoId ? options.repos.get(repoId)?.path : undefined, install.hooks)
    : null;
  // It can close while the project's folder is read.
  if (disposed() || !options.tasks.get(taskId)) return undefined;
  if (install.outcome !== "skipped")
    // A failed install is news: the crewmate's turn runs without it.
    options.tasks.note(taskId, installSaid(install), {
      news: install.outcome === "failed",
      data: {
        install: install.outcome,
        ms: install.ms,
        ...(install.outcome === "failed" ? { error: install.error } : {}),
      },
    });
  if (gap)
    options.tasks.note(taskId, said("recordNoteCrewHooksMissing"), {
      news: true,
      data: { hooksGap: gap },
    });
  const told = [
    ...(install.outcome === "failed" ? [installFailedNote(install.error)] : []),
    ...(gap ? [hooksMissingNote(gap)] : []),
  ];
  return told.length > 0 ? told.join("\n\n") : undefined;
}

function installFailedNote(error: string): string {
  // i18n-exempt: served to the crewmate's model
  return `The app could not install the project's dependencies in your working copy: ${error}. What the install sets up may be missing or half done.`;
}

function hooksMissingNote({ missing, names }: HooksGap): string {
  // i18n-exempt: served to the crewmate's model
  const what = [
    ...(missing !== undefined
      ? [
          `the project's settings name the folder ${missing} for them, and no hook runs from it in your working copy`,
        ]
      : []),
    ...(names.length > 0
      ? [`the project's own folder runs ${names.join(", ")}, and your working copy does not`]
      : []),
  ].join("; ");
  // i18n-exempt: served to the crewmate's model
  return `Git hooks of the project are missing from your working copy: ${what}. Git skips a missing hook without a word, so a commit or a push here passes checks the project relies on, such as one that keeps secrets out. Before your first commit, set them up the way the project does, such as with its own install or prepare script, and check that they are there. If you cannot, say so in your report, and make those checks yourself before you commit or push.`;
}
