import type { Theme } from "@shared/preferences";
import { TERMINAL_KEPT_LINES, TERMINAL_SIZE, type TerminalSize } from "@shared/terminals";
import type { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { useThemeColorsDrawn } from "../app/colorTheme";
import { useFontsDrawn } from "../app/fonts";
import { thisDesktop } from "../design/core/desktop";
import { answerNothing } from "./quietTerminal";
import { type SessionState, TerminalSession } from "./terminalSession";

/** The room xterm keeps for its scroll bar, which its columns must not run under. */
const SCROLL_BAR_PX = 14;

/**
 * A terminal as a window draws it (docs/terminals.md, "What a window
 * draws"). Without a run it is a prompt: nothing typed goes anywhere, and
 * Return asks `onReturn`. With one it follows that run and types into it.
 */
export function TerminalView({
  run,
  label,
  theme,
  height,
  covered,
  focus,
  onFocused,
  onReturn,
  onState,
}: {
  run: string | undefined;
  label: string;
  theme: Theme;
  height: string;
  /** Hidden, its room kept, and out of the keyboard's reach. */
  covered: boolean;
  /** The person's press asks for the keyboard here. */
  focus: boolean;
  onFocused: () => void;
  onReturn: (size: TerminalSize) => void;
  onState: (state: SessionState) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const session = useRef<TerminalSession | null>(null);
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const latest = useRef({ onReturn, onState });
  latest.current = { onReturn, onState };
  const colors = useThemeColorsDrawn();
  const fonts = useFontsDrawn();

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let made: Terminal | undefined;
    let gone = false;
    void import("./xterm").then((xterm) => {
      if (gone) return;
      made = new xterm.Terminal({
        ...TERMINAL_SIZE,
        scrollback: TERMINAL_KEPT_LINES,
        minimumContrastRatio: 4.5,
        lineHeight: 1.05,
        // An address a program prints as a link opens nothing from here.
        linkHandler: { activate: () => {} },
        ...look(node),
      });
      made.open(node);
      answerNothing(made);
      node.querySelector(".xterm-rows")?.setAttribute("data-terminal-rows", "");
      made.onData((data) => session.current?.type(data));
      const drawn = made;
      made.attachCustomKeyEventHandler((event) => {
        if (!session.current) {
          if (isReturn(event)) {
            event.preventDefault();
            latest.current.onReturn(roomFor(node, drawn));
          }
          return false;
        }
        return takesKey(event, drawn);
      });
      setTerminal(made);
    });
    return () => {
      gone = true;
      made?.dispose();
      setTerminal(null);
    };
  }, []);

  useEffect(() => {
    if (!terminal || !host.current) return;
    void [colors, fonts, theme];
    Object.assign(terminal.options, look(host.current));
  }, [terminal, colors, fonts, theme]);

  useEffect(() => {
    terminal?.textarea?.setAttribute("aria-label", label);
  }, [terminal, label]);

  useEffect(() => {
    if (!terminal || !run) return;
    terminal.reset();
    const following = new TerminalSession(
      run,
      window.infinitary.terminal,
      {
        size: ({ cols, rows }) => terminal.resize(cols, rows),
        write: (data) => new Promise((drawn) => terminal.write(data, drawn)),
      },
      { cols: terminal.cols, rows: terminal.rows },
      (state) => latest.current.onState(state),
    );
    session.current = following;
    return () => {
      session.current = null;
      following.stop();
    };
  }, [terminal, run]);

  useEffect(() => {
    if (!terminal || !focus || covered) return;
    terminal.focus();
    onFocused();
  }, [terminal, focus, covered, onFocused]);

  // The window the person types in sizes the terminal; every other draws it at that size.
  useEffect(() => {
    const node = host.current;
    if (!terminal || !node) return;
    let typing = node.contains(document.activeElement);
    const sizeToRoom = () => {
      const size = roomFor(node, terminal);
      if (session.current) {
        if (typing) session.current.resize(size);
      } else if (!run) terminal.resize(size.cols, size.rows);
    };
    const tell = (here: boolean) => {
      typing = here;
      void window.infinitary.keyboard.terminal(here).catch(() => undefined);
      if (here) sizeToRoom();
    };
    const into = () => tell(true);
    const out = () => tell(false);
    node.addEventListener("focusin", into);
    node.addEventListener("focusout", out);
    const resized = new ResizeObserver(sizeToRoom);
    resized.observe(node);
    if (typing) tell(true);
    return () => {
      node.removeEventListener("focusin", into);
      node.removeEventListener("focusout", out);
      resized.disconnect();
      if (typing) tell(false);
    };
  }, [terminal, run]);

  // A key the shell gets is no key of the card's or the window's page.
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const keep = (event: KeyboardEvent) => {
      if (session.current && event.key !== "F6" && !(thisDesktop().mac && event.metaKey))
        event.stopPropagation();
    };
    node.addEventListener("keydown", keep);
    return () => node.removeEventListener("keydown", keep);
  }, []);

  return (
    <div
      ref={host}
      data-terminal-view=""
      style={{
        height,
        minWidth: 0,
        overflow: "auto",
        visibility: covered ? "hidden" : undefined,
      }}
    />
  );
}

/** The person's own Return: a held one repeats, and began as another press. */
function isReturn(event: KeyboardEvent): boolean {
  return (
    event.type === "keydown" &&
    event.key === "Enter" &&
    !event.repeat &&
    !event.isComposing &&
    !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
  );
}

/** Whether the shell gets this key; the rest stay the window's (docs/keyboard.md, "In a terminal"). */
function takesKey(event: KeyboardEvent, terminal: Terminal): boolean {
  if (event.key === "F6") return false;
  if (thisDesktop().keys === "mac") return !event.metaKey;
  if (!(event.ctrlKey && event.shiftKey)) return true;
  // The window's own copy key here; its paste reaches the terminal as a paste.
  if (event.type === "keydown" && event.code === "KeyC") {
    event.preventDefault();
    const words = terminal.getSelection();
    if (words) void navigator.clipboard.writeText(words).catch(() => undefined);
    return false;
  }
  return event.code !== "KeyV";
}

/** The columns and rows that fit the room `node` gives, by the cells it draws now. */
function roomFor(node: HTMLElement, terminal: Terminal): TerminalSize {
  const now = { cols: terminal.cols, rows: terminal.rows };
  const screen = node.querySelector(".xterm-screen")?.getBoundingClientRect();
  if (!screen?.width || !screen.height) return now;
  const cellsIn = (room: number, cells: number, drawn: number) =>
    Math.floor((room * cells) / drawn);
  return {
    cols: Math.min(
      1000,
      Math.max(2, cellsIn(node.clientWidth - SCROLL_BAR_PX, now.cols, screen.width)),
    ),
    rows: Math.min(500, Math.max(1, cellsIn(node.clientHeight, now.rows, screen.height))),
  };
}

/** The window's own type and colors; a program's other colors are xterm's, kept readable on them. */
function look(node: HTMLElement) {
  const style = getComputedStyle(node);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    fontFamily: token("--font-mono"),
    fontSize: Number.parseFloat(token("--text-sm")) || 12.5,
    theme: {
      background: token("--bg-0"),
      foreground: token("--fg-1"),
      cursor: token("--accent"),
      cursorAccent: token("--bg-0"),
      selectionBackground: token("--accent-glow"),
      scrollbarSliderBackground: token("--line-1"),
      scrollbarSliderHoverBackground: token("--line-2"),
      scrollbarSliderActiveBackground: token("--line-2"),
    },
  };
}
