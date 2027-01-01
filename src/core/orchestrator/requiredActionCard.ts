import type { CardFile } from "@shared/cardFiles";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { said, saidMark } from "@shared/i18n/said";
import type { CaptainAction, RequiredAction } from "@shared/requiredActions";
import {
  type RequiredActionTerminal,
  TERMINAL_HERE_OP,
  TERMINAL_STEP_OP,
  type TerminalHerePress,
  type TerminalStepPress,
} from "@shared/terminalStep";
import type { CardStore } from "../storage/cardStore";
import { stepWaits } from "../tasks/stepWaits";
import type { ProjectShares } from "../tasks/tagProjects";
import type { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";

/**
 * Where each requirement came from and who corrected its words, as the card
 * says it on every view (docs/required-actions.md, "Correcting the words"):
 * the source task's name for its filing. Absent, the card says neither.
 */
export type RequiredActionProvenance = {
  filedFrom: (sourceId: string) => string;
  /** The open work that waits on the step, by title: a plan's later parts (docs/required-actions.md, "A plan's steps"). */
  waitingOn?: (taskId: string) => string[];
  /**
   * How the step's tag wait ended (docs/required-actions.md, "A step's waits"): the tag found
   * holding the work it waited for, the titles of the waits no tag will hold, or for work
   * merged in more than one project each title merged apart from the rest (`projectShares`).
   */
  waitEnded?: (taskId: string) => {
    tag?: string;
    unmerged?: string[];
    apart?: { task: string; project: string; rest: string }[];
  };
  /** A computer's name by the id a terminal step names it with; absent, the card shows the id. */
  computerName?: (id: string) => string;
  /**
   * The files on the version of the card a requirement's offer recorded, as the captain saw
   * them (docs/required-actions.md, "The step's own card"); absent or undefined, none.
   */
  offerFiles?: (offerId: string) => readonly CardFile[] | undefined;
};

export function requiredActionProvenance(
  tasks: Pick<TaskService, "get" | "graph" | "delivery">,
  cards?: Pick<CardStore, "observationById">,
): RequiredActionProvenance {
  return {
    filedFrom: (sourceId) => tasks.get(sourceId)?.key || sourceId,
    waitingOn: (taskId) => tasks.graph.liveWaiters(taskId).map((waiter) => waiter.title),
    waitEnded: (taskId) => {
      const waits = stepWaits(tasks.graph, tasks.get(taskId));
      return {
        ...(waits.tag ? { tag: waits.tag } : {}),
        ...(waits.unmerged ? { unmerged: waits.unmerged.map((wait) => wait.title) } : {}),
        ...(waits.projects ? { apart: apartLines(waits.projects) } : {}),
      };
    },
    computerName: (id) => tasks.delivery.terminalComputers.name(id),
    ...(cards
      ? {
          offerFiles: (offerId: string) => {
            const offer = cards.observationById(offerId);
            return offer?.kind === "offer" ? offer.payload.files : undefined;
          },
        }
      : {}),
  };
}

/** Each wait merged apart from the project holding the most merges, the first share (`projectShares`). */
function apartLines([rest, ...apart]: ProjectShares) {
  return apart.flatMap((share) =>
    share.merged.map((task) => ({ task: task.title, project: share.project, rest: rest.project })),
  );
}

/**
 * Every file the step's requirements' offers carried, each once in the order first named: a
 * step goes up on a card of its own after the merge, so the files its words name must ride it.
 * A file's id locates its kept copy under the task that kept it, so the step's card serves it.
 */
function stepFiles(action: CaptainAction, provenance?: RequiredActionProvenance): CardFile[] {
  const files = new Map<string, CardFile>();
  for (const { offer } of action.requirements)
    for (const file of provenance?.offerFiles?.(offer) ?? [])
      if (!files.has(file.id)) files.set(file.id, file);
  return [...files.values()];
}

/** Instructions stay inert; completion and deferral alone carry host lifecycle effects. */
export function requiredActionCard(
  taskId: string,
  action: CaptainAction,
  now: number,
  provenance?: RequiredActionProvenance,
): Card {
  const requirements = action.requirements;
  const first = requirements[0];
  if (!first) throw new Error("A required action has no requirements.");
  const e = escapeCardText;
  const ranCompletes = requirements.every((entry) => entry.action.completion.kind === "terminal");
  // The captain's word finishes every step but one a device's version
  // confirms, a command's step too (`completionAllowed`): someone who ran the
  // command by hand, or in a window Run in Terminal skips, finishes it there.
  const byHand = requirements.every((entry) => entry.action.completion.kind !== "device-version");
  const terminal = terminalOf(action);
  const site = crewBrowserSite(action);
  const confirm = {
    id: "confirm",
    // One button for every step that carries a command, whichever completes it.
    label: terminal
      ? m.cardRequiredActionTerminalIRanIt()
      : first.action.completion.kind === "manual"
        ? first.action.completion.label
        : "I completed it",
    // Where its exit completes the step, Run in Terminal stays its default,
    // and on a website step the crew's browser is.
    variant: ranCompletes || site ? ("secondary" as const) : ("primary" as const),
    ...(ranCompletes || site ? {} : { default: true }),
    effect: {
      kind: "host" as const,
      op: "confirm-required-action" as const,
      arg: `${taskId}:${action.generation}`,
    },
  };
  const ended = provenance?.waitEnded?.(taskId);
  const name = provenance?.computerName ?? ((id: string) => id);
  const files = stepFiles(action, provenance);
  return {
    id: action.cardId,
    taskId,
    author: "firstmate",
    priority: 40,
    title: first.action.title,
    meta: "Waiting on you",
    status: "ready",
    createdAt: now,
    ...(files.length ? { files } : {}),
    body:
      (ended?.tag
        ? `<p>${saidMark(said("cardRequiredActionTagFound", { tag: ended.tag }))}</p>`
        : "") +
      (ended?.unmerged ?? [])
        .map(
          (title) => `<p>${saidMark(said("cardRequiredActionNothingMerged", { task: title }))}</p>`,
        )
        .join("") +
      (ended?.apart ?? [])
        .map((apart) => `<p>${saidMark(said("cardRequiredActionMergedApart", apart))}</p>`)
        .join("") +
      requirements
        .map(
          ({ action: entry, source, corrections }) =>
            `<section><p>${e(entry.consequence)}</p>${entry.whyOnlyYou ? saidMark(said("cardWhyOnlyYou", { reason: entry.whyOnlyYou }), "p") : ""}<p>On ${e(entry.target)}</p><ol>${entry.instructions.map((instruction) => `<li>${e(instruction)}</li>`).join("")}</ol>${entry.terminal ? terminalBlock(entry.terminal, name) : ""}<p>Complete when: ${e(entry.criterion)}</p>${provenance ? provenanceLines(provenance.filedFrom(source), corrections ?? []) : ""}</section>`,
        )
        .join("") +
      (provenance?.waitingOn?.(taskId) ?? [])
        .map((title) => `<p>${saidMark(said("cardRequiredActionWaits", { task: title }))}</p>`)
        .join("") +
      "<p>If this fails, paste the output below and choose It failed.</p>" +
      (ranCompletes
        ? saidMark(said("cardRequiredActionTerminalCompletes"), "p")
        : byHand
          ? "<p>Your confirmation runs nothing.</p>"
          : "<p>Your first mate will check a fresh connection from its own computer. Opening Settings does not complete this action.</p>"),
    actions: [
      {
        id: "defer",
        label: "Not now",
        variant: "secondary",
        effect: { kind: "host", op: "defer-required-action", arg: taskId },
      },
      { id: "failed", label: "It failed", variant: "secondary" },
      // Like It failed, a choice with no effect: it reaches the first mate in
      // the card's thread, which starts the task that does the step
      // (docs/required-actions.md, "A step on a website"). It is the default,
      // since website work is the crew's; the done button stays for a step
      // the captain already did.
      ...(site
        ? [
            {
              id: REQUIRED_ACTION_CREW_BROWSER,
              label: site.label,
              default: true,
              variant: "primary" as const,
            },
          ]
        : []),
      ...(ranCompletes ? [confirm] : []),
      // Each window drops it unless it stands in front of one of `on`
      // (`terminalStepPress`); the step's own press, not a confirmation.
      ...(terminal
        ? [
            {
              id: REQUIRED_ACTION_TERMINAL,
              label: m.cardRequiredActionTerminalRun(),
              variant: ranCompletes ? ("primary" as const) : ("secondary" as const),
              ...(ranCompletes ? { default: true } : {}),
              effect: {
                kind: "host" as const,
                op: TERMINAL_STEP_OP,
                arg: JSON.stringify({
                  task: taskId,
                  generation: action.generation,
                  on: terminal.on,
                } satisfies TerminalStepPress),
              },
            },
            // The window that draws Run in Terminal keeps it the default; in any
            // other this button takes its place (`terminalStepFor`).
            {
              id: REQUIRED_ACTION_HERE,
              label: m.cardRequiredActionHere(),
              variant: "secondary" as const,
              effect: {
                kind: "host" as const,
                op: TERMINAL_HERE_OP,
                arg: JSON.stringify({
                  task: taskId,
                  generation: action.generation,
                  command: terminal.command,
                  ...(terminal.folder ? { folder: terminal.folder } : {}),
                  computers: terminal.on.map((id) => ({ id, name: name(id) })),
                } satisfies TerminalHerePress),
              },
            },
          ]
        : []),
      ...(ranCompletes
        ? []
        : byHand
          ? [confirm]
          : [
              {
                id: "devices",
                label: "Open Devices",
                default: true,
                variant: "primary" as const,
                effect: { kind: "open" as const, target: "devices" as const },
              },
            ]),
    ],
  };
}

export const REQUIRED_ACTION_CREW_BROWSER = "crew-browser";
export const REQUIRED_ACTION_TERMINAL = "run-in-terminal";
export const REQUIRED_ACTION_HERE = "run-here";

/** The step's terminal command: shared requirements of one step declare the same one. */
export function terminalOf(action: CaptainAction | undefined): RequiredActionTerminal | undefined {
  return action?.requirements.find((entry) => entry.action.terminal)?.action.terminal;
}

/**
 * The command whole, in mono, marked as text to take out so the card frame
 * draws its Copy (docs/card-authoring.md, "Text to take out"), then where Run in Terminal opens it
 * and the folder and version it runs in: every window shows this, so a
 * window that cannot open the terminal still carries the exact text.
 */
function terminalBlock(
  terminal: NonNullable<RequiredAction["terminal"]>,
  name: (id: string) => string,
): string {
  const e = escapeCardText;
  const computers = terminal.on.map(name).join(", ");
  return (
    `<figure data-inf-terminal-command aria-label="${e(terminal.command.split("\n")[0] ?? "")}">` +
    `<pre class="inf-mono" data-inf-copy>${e(terminal.command)}</pre>` +
    "</figure>" +
    saidMark(said("cardRequiredActionTerminalWhere", { computers }), "p") +
    (terminal.folder
      ? saidMark(said("cardRequiredActionTerminalFolder", { folder: terminal.folder }), "p")
      : "") +
    (terminal.version
      ? saidMark(
          said("cardRequiredActionTerminalVersion", { version: terminal.version }),
          "p",
          'class="inf-mono"',
        )
      : "")
  );
}

/**
 * The website a step the captain confirms is done on, with the label of its
 * card's choice handing it to a task's browser: absent for a step on no
 * website, or one a device's version confirms.
 */
export function crewBrowserSite(
  action: CaptainAction | undefined,
): { site: string; label: string } | undefined {
  if (!action?.requirements.every((entry) => entry.action.completion.kind === "manual"))
    return undefined;
  const site = action.requirements.find((entry) => entry.action.site)?.action.site;
  return site ? { site, label: m.cardRequiredActionCrewBrowser() } : undefined;
}

function provenanceLines(
  filedFrom: string,
  corrections: NonNullable<CaptainAction["requirements"][number]["corrections"]>,
): string {
  const e = escapeCardText;
  const lines = [
    `Filed from ${e(filedFrom)}`,
    ...corrections.map(
      (correction) => `Corrected by ${e(correction.label)}: ${e(correction.reason)}`,
    ),
  ];
  return `<p class="inf-muted" data-inf-provenance>${lines.join("<br>")}</p>`;
}
