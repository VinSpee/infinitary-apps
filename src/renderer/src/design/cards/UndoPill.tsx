import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRestLabelWith } from "../core/restLabel";

/** The ring's box and its circle's radius, px. */
const RING = 16;
const RADIUS = 6;
const ROUND = 2 * Math.PI * RADIUS;

/** A long choice ends in an ellipsis here, px: the wider the pill, the further it moves the view switch and the New badge beside it. */
const PILL_MAX = 320;

/**
 * What holds the time on one press's pill. A card that arrives or leaves can
 * draw the pill again in another place, and a pointer left still or the
 * keyboard's focus tells the new one nothing.
 */
let hold: { press: string; at: { x: number; y: number } | null; focused: boolean } | null = null;

export type UndoPillProps = {
  /** The press it takes back: a pill drawn again for the same press keeps its hold. */
  press: string;
  /** The choice it takes back, in the words of the button that was pressed. */
  choice: string;
  /** The whole wait and how much of it has passed as the pill is drawn, ms. */
  wait: number;
  elapsed: number;
  /** The time stands still: the pointer or the keyboard is on the pill. */
  resting: boolean;
  /** Only "Undo", for a phone's row beside the message box; the choice is still in its label. */
  short?: boolean;
  keys?: string | undefined;
  "aria-keyshortcuts"?: string | undefined;
  onPress: () => void;
  /** The pointer moved on the pill or the keyboard came to it, or both left it. */
  onRest: (on: boolean) => void;
};

/**
 * Undo in the page number's place (design skill CardStack, "Undo"): it names
 * the choice just made, and its ring empties until the choice is sent.
 */
export function UndoPill({
  press,
  choice,
  wait,
  elapsed,
  resting,
  short = false,
  keys,
  "aria-keyshortcuts": shortcuts,
  onPress,
  onRest,
}: UndoPillProps) {
  const [pointer, setPointer] = useState(false);
  const [focused, setFocused] = useState(false);
  // The animation keeps its own time from here, stopped while the wait is.
  const [begunAt] = useState(elapsed);
  const rest = useRef(onRest);
  rest.current = onRest;
  const on = pointer || focused;
  useEffect(() => {
    if (!on) return;
    rest.current(true);
    // Also as the pill goes: a pointer that was on it no longer is.
    return () => rest.current(false);
  }, [on]);
  const pill = useRef<HTMLButtonElement>(null);
  const holdPointer = (at: { x: number; y: number } | null) => {
    if (hold) hold.at = at;
    setPointer(at !== null);
  };
  const holdFocus = (is: boolean) => {
    if (hold) hold.focused = is;
    setFocused(is);
  };
  useLayoutEffect(() => {
    const before = hold?.press === press ? hold : null;
    hold = { press, at: null, focused: false };
    const button = pill.current;
    if (!before || !button) return;
    // Focus that went elsewhere meanwhile stays there.
    if (before.focused && document.activeElement === document.body)
      button.focus({ preventScroll: true });
    const { at } = before;
    if (!at || !button.contains(document.elementFromPoint(at.x, at.y))) return;
    hold.at = at;
    setPointer(true);
    // The browser tells of a leave only from an element it has seen the pointer on.
    const moved = (event: PointerEvent) => {
      if (event.target instanceof Node && button.contains(event.target)) return;
      if (hold) hold.at = null;
      setPointer(false);
    };
    document.addEventListener("pointermove", moved, { capture: true, once: true });
    return () => document.removeEventListener("pointermove", moved, { capture: true });
  }, [press]);
  const words = m.phoneCardsSwipeUndoChoice({ choice });
  const label = useRestLabelWith<HTMLButtonElement>(
    words,
    { keys },
    {
      ref: pill,
      onPointerLeave: () => holdPointer(null),
      onFocus: () => holdFocus(true),
      onBlur: () => holdFocus(false),
    },
  );
  const icon: React.SVGProps<SVGSVGElement> = {
    fill: "none",
    stroke: "currentColor",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    style: { flex: "none" },
  };
  return (
    // Read out as it comes, like the New badge beside it.
    <span aria-live="polite" style={{ display: "inline-flex", minWidth: 0 }}>
      <button
        {...label}
        type="button"
        data-card-undo=""
        // Never `onPointerEnter`: the pill can come up under the pointer that made the press, and a
        // hand left there would hold the choice back for good.
        onPointerMove={(event) => holdPointer({ x: event.clientX, y: event.clientY })}
        aria-label={words}
        aria-keyshortcuts={shortcuts}
        onClick={onPress}
        style={{
          display: "inline-flex",
          alignItems: "center",
          // A phone's row gives the message box every pixel it can, so its words stay whole.
          gap: short ? "var(--space-1)" : "var(--space-2)",
          height: short ? 44 : 28,
          maxWidth: PILL_MAX,
          padding: short ? "0 var(--space-2)" : "0 var(--space-3)",
          border: "1px solid",
          borderColor: on ? "var(--line-2)" : "var(--line-1)",
          borderRadius: "var(--radius-pill)",
          background: on ? "var(--bg-3)" : "var(--bg-2)",
          color: "var(--fg-1)",
          fontFamily: "var(--font-ui)",
          fontSize: "var(--text-sm)",
          cursor: "pointer",
          transition:
            "background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out)",
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          strokeWidth={1.75}
          aria-hidden="true"
          {...icon}
        >
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </svg>
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            minWidth: 0,
          }}
        >
          {short ? m.phoneCardsSwipeUndo() : words}
        </span>
        <svg
          width={RING}
          height={RING}
          viewBox={`0 0 ${RING} ${RING}`}
          strokeWidth={2}
          aria-hidden="true"
          {...icon}
        >
          <circle cx={RING / 2} cy={RING / 2} r={RADIUS} stroke="var(--line-2)" />
          <circle
            data-card-undo-ring=""
            cx={RING / 2}
            cy={RING / 2}
            r={RADIUS}
            stroke="var(--accent)"
            transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
            strokeDasharray={ROUND}
            style={
              {
                "--undo-round": `${ROUND}px`,
                animationDuration: `${wait}ms`,
                animationDelay: `${-begunAt}ms`,
                animationPlayState: resting ? "paused" : "running",
              } as React.CSSProperties
            }
          />
        </svg>
      </button>
    </span>
  );
}
