import {
  type BuildWaits,
  buildWaitsChoice,
  type ReadBuildWaits,
  withoutCounts,
} from "@shared/buildWaits";
import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { useCallback, useEffect, useRef, useState } from "react";
import { windowSeen } from "../ambient/windowSeen";
import { renewWhileSeen } from "../plugins/reads/renewWhileSeen";

/** How often a shown plan card reads the waits: well inside the ten seconds a line's reading counts as current. */
const RENEW_MS = 4_000;
/** The home asks a computer at rest behind its first answer, so an unknown wait is read once more this soon. */
const AGAIN_MS = 1_000;

/**
 * The heavy runs waiting where a plan's builds may run (docs/task-graph.md,
 * "Settings picked at approval"), read while its card is shown and the
 * window seen, apart from the menu's own rows. Null while nothing was read.
 * After a failed read, or too long with no answer, the places stay and their
 * counts go, since an old count would pass for the wait now. An answer that
 * leaves nothing to show ends the reading until the window is seen again or
 * the menu opens (`menuOpened`), since a computer may have joined by then.
 */
export function useBuildWaits(
  cardId: string,
  /** The approval's action, or undefined where none is shown or the home takes no such read. */
  actionId: string | undefined,
): { waits: ReadBuildWaits | null; menuOpened: () => void } {
  const [held, setHeld] = useState<{ of: string; waits: ReadBuildWaits | null } | null>(null);
  // When an answer last counted; kept across effects, since what it brought is.
  const heardAt = useRef(0);
  // Starts the reading again where it ended.
  const resume = useRef(() => {});
  const menuOpened = useCallback(() => resume.current(), []);
  const of = `${cardId}\n${actionId}`;
  useEffect(() => {
    if (actionId === undefined) return;
    let live = true;
    let asked = 0;
    // The newest request answered so far. On a slow connection a later one is already out by then.
    let answered = 0;
    let askedAgain = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const keep = (waits: ReadBuildWaits | null) =>
      // Most reads change nothing, and then nothing is drawn again.
      setHeld((now) =>
        now?.of === of && JSON.stringify(now.waits) === JSON.stringify(waits) ? now : { of, waits },
      );
    const loseCounts = () => {
      askedAgain = false;
      setHeld((now) =>
        now?.of === of && now.waits?.computers.some((each) => each.waiting !== undefined)
          ? { of, waits: withoutCounts(now.waits) }
          : now,
      );
    };
    const read = () => {
      const asking = ++asked;
      if (performance.now() - heardAt.current > RESOURCE_MAX_AGE_MS) loseCounts();
      const newest = () => {
        if (!live || asking < answered) return false;
        answered = asking;
        return true;
      };
      window.infinitary.cards.buildWaits?.(cardId, actionId).then(
        (said: BuildWaits) => {
          if (!newest()) return;
          heardAt.current = performance.now();
          keep(said.ok ? said : null);
          if (!said.ok || !buildWaitsChoice(said)) return rest();
          if (askedAgain) return;
          askedAgain = true;
          if (said.computers.some((each) => each.waiting === undefined))
            again = setTimeout(read, AGAIN_MS);
        },
        () => {
          if (newest()) loseCounts();
        },
      );
    };
    const renew = () => {
      stop = renewWhileSeen(windowSeen, read, RENEW_MS);
    };
    const rest = () => {
      stop();
      resume.current = () => {
        if (!windowSeen.now()) return;
        resume.current = () => {};
        stop();
        renew();
        read();
      };
      stop = windowSeen.onChange(resume.current);
    };
    if (windowSeen.now()) read();
    renew();
    return () => {
      live = false;
      resume.current = () => {};
      clearTimeout(again);
      stop();
    };
  }, [cardId, actionId, of]);
  return { waits: held?.of === of ? held.waits : null, menuOpened };
}
