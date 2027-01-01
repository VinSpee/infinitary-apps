import type { Card } from "@shared/cards";
import { formatTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { Theme } from "@shared/preferences";
import { TERMINAL_HOME_ID, type TerminalHerePress } from "@shared/terminalStep";
import type { TerminalRun, TerminalSize } from "@shared/terminals";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { enterCard, REGION_ATTRIBUTE } from "../app/regions";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { GroupedPills } from "../design/core/GroupedPills";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import {
  closeStepTerminal,
  herePress,
  type StepTerminal,
  stepTerminalFocused,
  stepTerminalOver,
  stepTerminalRuns,
  uncoverStepTerminal,
  useStepTerminals,
} from "./stepTerminals";
import { TerminalView } from "./TerminalView";
import type { SessionState } from "./terminalSession";

/**
 * The terminal this window shows in a step's card, if any: one the person
 * opened here, or the run another window started, which the board names.
 */
export function useStepTerminal(
  card: Pick<Card, "id" | "actions">,
  run: TerminalRun | undefined,
): StepTerminal | undefined {
  const open = useStepTerminals((s) => s[card.id]);
  useEffect(() => {
    const press = run && herePress(card);
    if (press) stepTerminalRuns(card.id, press, run);
  }, [card, run]);
  return open;
}

/**
 * A step's terminal inside its card (docs/terminals.md, "A step in its
 * card"): which computer and folder, the exact command at a prompt, and
 * after the person's Return what the command writes, answered in place.
 */
export function StepTerminalPane({
  card,
  open,
  theme,
  maximized,
}: {
  card: Pick<Card, "id" | "actions">;
  open: StepTerminal;
  theme: Theme;
  maximized: boolean;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const pills = useId();
  // The step as its card reads now, until it runs: the run keeps the one it ran.
  const press = open.run ? open.press : (herePress(card) ?? open.press);
  const front = useShellStore((s) => (isView(s.thisMac) ? s.thisMac.deviceId : TERMINAL_HOME_ID));
  const [picked, setPicked] = useState<string>();
  const computer = computerOf(press, open.run?.computer ?? picked ?? front);
  const shown = useShellStore((s) => s.privateDetailsShown);
  const covered = open.run !== undefined && !shown && !open.uncovered;
  const [state, setState] = useState<SessionState>({ kind: "open" });
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const leave = useCommandKeys("regions.next").keys;
  const runs = open.run !== undefined && !open.over;

  const start = async (size: TerminalSize) => {
    if (starting) return;
    const { thisMac } = useShellStore.getState();
    if (isView(thisMac) && changesOff(thisMac)) return setRefusal(changesOffWords(thisMac));
    setStarting(true);
    setRefusal(undefined);
    setState({ kind: "open" });
    try {
      const answer = await window.infinitary.terminal.startStep({
        task: press.task,
        generation: press.generation,
        computer: computer.id,
        command: press.command,
        ...size,
      });
      if (answer.started)
        stepTerminalRuns(card.id, press, { id: answer.run, computer: computer.id });
      else setRefusal(answer.words);
    } catch (error) {
      setRefusal((error as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const follow = (next: SessionState) => {
    setState(next);
    if (next.kind === "ended" || next.kind === "gone") stepTerminalOver(card.id, next.kind);
  };
  const close = () => {
    const root = pane.current?.closest<HTMLElement>(`[${REGION_ATTRIBUTE}]`);
    closeStepTerminal(card.id);
    if (root) enterCard(root);
  };
  const focused = useCallback(() => stepTerminalFocused(card.id), [card.id]);

  const words = open.over
    ? open.over === "ended"
      ? m.cardTerminalEnded()
      : m.cardTerminalGone({ computer: computer.name })
    : state.kind === "lost"
      ? m.cardTerminalLost({
          computer: computer.name,
          time: formatTime(state.at, { hour: "numeric", minute: "2-digit", second: "2-digit" }),
        })
      : starting
        ? m.cardTerminalStarting()
        : open.run
          ? undefined
          : (refusal ?? m.cardTerminalReady());
  const attention = state.kind === "lost" || open.over === "gone" || (!open.run && refusal);

  return (
    <div
      ref={pane}
      data-step-terminal={card.id}
      data-step-terminal-state={open.over ?? (open.run ? state.kind : "ready")}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", minWidth: 0 }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: "var(--space-3)",
          rowGap: "var(--space-1)",
          minHeight: "var(--space-6)",
          fontSize: "var(--text-sm)",
        }}
      >
        {!open.run && press.computers.length > 1 ? (
          <GroupedPills
            name={m.cardTerminalLabel({ computer: computer.name })}
            htmlName={pills}
            value={computer.id}
            options={press.computers.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={setPicked}
            disabled={starting}
          />
        ) : (
          <span style={{ color: "var(--fg-1)", fontWeight: 500, overflowWrap: "anywhere" }}>
            {computer.name}
          </span>
        )}
        {press.folder && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              color: "var(--fg-3)",
              minWidth: 0,
              overflowWrap: "anywhere",
            }}
          >
            {press.folder}
          </span>
        )}
        {!runs && (
          <span style={{ marginInlineStart: "auto" }}>
            <Button variant="ghost" size="sm" disabled={starting} onClick={close}>
              {m.cardTerminalClose()}
            </Button>
          </span>
        )}
      </div>
      <div
        style={{
          position: "relative",
          padding: "var(--space-2) var(--space-3)",
          background: "var(--bg-0)",
          borderRadius: "var(--radius-m)",
          opacity: state.kind === "lost" ? 0.6 : 1,
        }}
        // Terminals read left to right in every language.
        dir="ltr"
      >
        <pre
          data-step-terminal-command=""
          style={{
            margin: 0,
            maxHeight: "9em",
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-sm)",
            lineHeight: 1.4,
            color: "var(--fg-1)",
          }}
        >
          <span aria-hidden="true" style={{ color: "var(--accent)", userSelect: "none" }}>
            {"$ "}
          </span>
          {press.command}
        </pre>
        <TerminalView
          run={open.run?.id}
          label={m.cardTerminalLabel({ computer: computer.name })}
          theme={theme}
          height={maximized ? "max(17rem, 45vh)" : "min(17rem, 34vh)"}
          covered={covered}
          focus={open.focus}
          onFocused={focused}
          onReturn={(size) => void start(size)}
          onState={follow}
        />
        {covered && (
          <div
            data-step-terminal-cover=""
            dir="auto"
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "var(--space-3)",
              fontSize: "var(--text-sm)",
              color: "var(--fg-2)",
            }}
          >
            {m.cardTerminalCovered()}
            <Button variant="secondary" size="sm" onClick={() => uncoverStepTerminal(card.id)}>
              {m.cardTerminalShow()}
            </Button>
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          columnGap: "var(--space-4)",
          fontSize: "var(--text-sm)",
          color: "var(--fg-3)",
        }}
      >
        <span
          role="status"
          data-step-terminal-words=""
          style={{ color: attention ? "var(--warn)" : "var(--fg-2)" }}
        >
          {words}
        </span>
        {runs && !covered && leave && <span>{m.cardTerminalLeave({ keys: leave })}</span>}
      </div>
    </div>
  );
}

/** The step's computer with this id, or the first it names. */
function computerOf(press: TerminalHerePress, id: string | undefined) {
  const named = press.computers.find((computer) => computer.id === id);
  return named ?? (press.computers[0] as TerminalHerePress["computers"][number]);
}
