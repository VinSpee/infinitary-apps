import type { CardAction } from "@shared/cards";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TaskView } from "@shared/tasks";
import { useBoardRows } from "../character/crew/useCrewBoard";

type Row = Pick<TaskView, "title" | "requiredAction">;

/**
 * What an update says of the terminals still open, or null with none: an
 * update or restart of a computer ends the ones on it (docs/terminals.md,
 * "Where a terminal lives"). `computer` names only its own.
 */
export function openTerminalWords(rows: readonly Row[], computer?: string): string | null {
  const names = rows
    .filter(({ requiredAction }) => {
      const run = requiredAction?.run;
      return run && (computer === undefined || run.computer === computer);
    })
    .map(({ title }) => title);
  return names.length > 0 ? m.updateEndsTerminals({ names: formatList(names) }) : null;
}

/** `openTerminalWords` as the board stands now; `asked` false reads no board. */
export function useOpenTerminalWords(asked: boolean, computer?: string): string | null {
  const rows = useBoardRows(asked);
  return asked ? openTerminalWords(rows ?? [], computer) : null;
}

/** The computer a card's button updates, if it updates one. */
export function updatedComputer({ effect }: Pick<CardAction, "effect">): string | undefined {
  return effect?.kind === "open" ? effect.update : undefined;
}
