import { type Said, wordedLine } from "@shared/i18n/said";
import { useCallback, useLayoutEffect, useRef } from "react";
import { useStageRole } from "../cards/SurfaceReveal";
import { sendChange } from "./predictedCards";
import { useShellStore } from "./store";

type Answer = { ok: boolean; text?: string; said?: Said | undefined };

/** Sends one change of a task and answers its control. */
export type TaskChange = <T extends Answer>(
  task: string,
  send: () => Promise<T>,
) => Promise<T | { ok: true; text: "" } | { ok: false; text: "" }>;

/**
 * `sendChange` for a control that may go before its answer comes, as a record closed at once does
 * (primitives/predicted-changes.md, "Failure and recovery"): the line below the message box then
 * says why the change was not made. The control is answered with no words, since its entry may
 * still be kept behind the shown one and would say them again as it returns.
 */
export function useTaskChange(): TaskChange {
  const shown = useStageRole() === "shown";
  // A new one each time the control comes into sight, so a press knows whether it left since.
  const sight = useRef({ kept: shown });
  useLayoutEffect(() => {
    const now = { kept: shown };
    sight.current = now;
    return () => {
      now.kept = false;
    };
  }, [shown]);
  return useCallback(async (task, send) => {
    const pressed = sight.current;
    const sayElsewhere = (words: string) =>
      useShellStore.getState().showPressNotice({ task, words });
    try {
      const answer = await sendChange(send);
      if (answer.ok || pressed.kept) return answer;
      sayElsewhere(wordedLine({ text: "", ...answer }));
      return { ok: false, text: "" };
    } catch (caught) {
      if (pressed.kept) throw caught;
      sayElsewhere(caught instanceof Error ? caught.message : String(caught));
      return { ok: false, text: "" };
    }
  }, []);
}
