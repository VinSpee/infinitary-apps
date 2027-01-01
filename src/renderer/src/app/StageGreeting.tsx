import { showsStageGreeting } from "@shared/firstRun";
import * as m from "@shared/i18n/messages.generated";
import { type StageGreetingStarterId, stageGreetingStarters } from "@shared/stageGreeting";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { isView } from "../devices/viewWords";
import { startFirstmateMove } from "../settings/firstmateMove";
import { mainMessageRefusal } from "./composer";
import { useCardUp } from "./LastTurn";
import { pickProjectFolder } from "./projectFolder";
import { useShellStore } from "./store";
import "./firstRunGate.css";

/**
 * The empty-stage first-run greeting (INF-9573; docs/first-launch.md):
 * sits in the gate caption's place under the first mate while the profile
 * was greeted by the stage, no message has been accepted (`firstTurnAt` is
 * null), and no card is up. Leaves immediately at `markFirstTurn`.
 *
 * Focus stays in the message box; Tab reaches each starter and the quieter
 * kunchenguid/firstmate migration line under them. Every press drafts
 * through `beginDraft`, sends nothing, and is refused while the box is held.
 */
export function StageGreeting() {
  const firstRun = useShellStore((s) => s.firstRun);
  const showCards = useCardUp();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = showsStageGreeting(firstRun, showCards);
  const bandRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  useLiftToFit(shown, bandRef, innerRef);

  if (!shown) return null;

  const starters = stageGreetingStarters();

  const pressStarter = (id: StageGreetingStarterId, words: string) => {
    const shell = useShellStore.getState();
    if (mainMessageRefusal(shell) !== null) return;
    setError(null);
    if (id === "folder" && !isView(shell.thisMac)) {
      if (busy) return;
      setBusy(true);
      void pickProjectFolder()
        .then((pick) => {
          if (pick.kind === "cancelled") return;
          if (pick.kind === "refused") {
            setError(pick.text);
            return;
          }
          const current = useShellStore.getState();
          if (mainMessageRefusal(current) !== null) return;
          current.beginDraft(m.welcomeStarterFolderDraftProject({ name: pick.result.repo.name }));
        })
        .finally(() => setBusy(false));
      return;
    }
    shell.beginDraft(words);
  };

  const pressFirstmate = () => {
    const shell = useShellStore.getState();
    if (mainMessageRefusal(shell) !== null || busy) return;
    setError(null);
    setBusy(true);
    void startFirstmateMove({ goHome: false })
      .then((outcome) => {
        if (outcome.kind === "refused") setError(outcome.text);
      })
      .finally(() => setBusy(false));
  };

  return (
    <div ref={bandRef} className="fm-gate fm-stage-greeting" data-stage-greeting="">
      <div ref={innerRef} className="fm-gate-inner fm-stage-greeting-inner">
        <p className="fm-gate-display" data-stage-greeting-title="">
          {m.welcomeGreetingTitle()}
        </p>
        <p className="fm-gate-sub" data-stage-greeting-sub="">
          {m.welcomeGreetingSub()}
        </p>
        <p className="fm-stage-greeting-lead" data-stage-greeting-lead="">
          {m.welcomeGreetingStartersLead()}
        </p>
        <div className="fm-stage-greeting-starters" data-stage-greeting-starters="">
          {starters.map((starter) => (
            <button
              key={starter.id}
              type="button"
              className="fm-stage-greeting-starter"
              data-stage-starter={starter.id}
              disabled={busy}
              onClick={() => pressStarter(starter.id, starter.words)}
            >
              {starter.label}
            </button>
          ))}
        </div>
        <div className="fm-stage-greeting-firstmate" data-stage-greeting-firstmate="">
          <span>{m.welcomeStarterFirstmateLead()}</span>
          <button
            type="button"
            className="fm-stage-greeting-firstmate-btn"
            data-stage-starter="firstmate"
            disabled={busy}
            onClick={pressFirstmate}
          >
            {m.welcomeStarterFirstmate()}
          </button>
        </div>
        {error && (
          <p role="alert" className="fm-gate-error" data-stage-greeting-error="">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** Written on the document while the greeting needs it; HomeMate and firstRunGate.css read it. */
const STAGE_GREETING_LIFT = "--stage-greeting-lift";

/**
 * Lifts the first mate and the greeting together by what the greeting's band
 * lacks, so every row shows instead of scrolling (docs/first-launch.md, "The
 * stage greeting"): the Diagnostics notice under the input raises the band's
 * foot until it is answered. The band's top moves up by the lift and its foot
 * stays, so the band is its unlifted height plus the lift, and the next lift
 * is the current one plus what still overflows, or less what is spare. The
 * greeting's top must never ease: a band measured mid-motion would ask for
 * more, and the lift would run away.
 */
function useLiftToFit(
  shown: boolean,
  bandRef: RefObject<HTMLDivElement | null>,
  innerRef: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    const band = bandRef.current;
    const inner = innerRef.current;
    if (!shown || !band || !inner) return;
    const root = document.documentElement;
    let lift = 0;
    const settle = () => {
      const next = Math.max(0, lift + inner.offsetHeight - band.clientHeight);
      if (next === lift) return;
      lift = next;
      if (lift === 0) root.style.removeProperty(STAGE_GREETING_LIFT);
      else root.style.setProperty(STAGE_GREETING_LIFT, `${lift}px`);
    };
    const observer = new ResizeObserver(settle);
    observer.observe(band);
    observer.observe(inner);
    settle();
    return () => {
      observer.disconnect();
      root.style.removeProperty(STAGE_GREETING_LIFT);
    };
  }, [shown, bandRef, innerRef]);
}
