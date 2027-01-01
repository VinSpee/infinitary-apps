import type { KeyChord } from "@shared/keyboard";
import { chordLabel } from "@shared/keyboard";
import { CARD_MAX_HEIGHT } from "../../design/cards/ResponseCard";
import { UndoPill } from "../../design/cards/UndoPill";
import { thisDesktop } from "../../design/core/desktop";
import { UNDO_MS, waitLeft } from "../pressWait";
import { useShellStore } from "../store";
import { STAGE_TOP } from "./entryView";

/** Undo for the press that waits (../pressWait.ts), or nothing while none does. */
export function UndoPress({ short = false }: { short?: boolean }) {
  const waiting = useShellStore((s) => s.waitingPress);
  const undoPress = useShellStore((s) => s.undoPress);
  const restOnUndo = useShellStore((s) => s.restOnUndo);
  if (!waiting) return null;
  const mac = thisDesktop().keys === "mac";
  const chord: KeyChord = mac ? { key: "z", meta: true } : { key: "z", ctrl: true };
  return (
    <UndoPill
      // Each press has a ring of its own.
      key={waiting.press}
      press={waiting.press}
      choice={waiting.label}
      wait={UNDO_MS}
      elapsed={UNDO_MS - waitLeft(waiting, performance.now())}
      resting={waiting.since === null}
      short={short}
      // A phone's row has no keys to teach.
      {...(short
        ? {}
        : {
            keys: chordLabel(chord, thisDesktop().keys),
            "aria-keyshortcuts": mac ? "Meta+Z" : "Control+Z",
          })}
      onPress={undoPress}
      onRest={restOnUndo}
    />
  );
}

/** Undo after the last card, alone where its pager stood: the pager's own lane, with no card above it. */
export function LoneUndoPress({ shift }: { shift: number }) {
  const waits = useShellStore((s) => s.waitingPress !== null);
  if (!waits) return null;
  return (
    <div
      data-card-undo-alone=""
      style={{
        position: "fixed",
        left: `calc(50% + ${shift}px)`,
        top: STAGE_TOP,
        transform: "translate(-50%, -50%)",
        height: CARD_MAX_HEIGHT,
        pointerEvents: "none",
      }}
    >
      <div style={{ position: "relative", height: "100%" }}>
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: "50%",
            transform: "translateX(-50%)",
            marginTop: 10,
            pointerEvents: "auto",
          }}
        >
          <UndoPress />
        </div>
      </div>
    </div>
  );
}
