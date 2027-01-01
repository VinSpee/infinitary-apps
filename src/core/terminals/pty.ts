import type { TerminalSize } from "@shared/terminals";

export type PtyExit = { exitCode: number; signal?: number | undefined };

/** A program in a pseudoterminal: what `Terminals` needs of node-pty. */
export type PtyProcess = {
  onData: (hear: (data: string) => void) => unknown;
  onExit: (hear: (exit: PtyExit) => void) => unknown;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  pause: () => void;
  resume: () => void;
  kill: () => void;
};

export type PtyProgram = {
  program: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
};

/** What a shell inherits from the app's own surroundings that names another terminal. */
const OTHER_TERMINAL = ["COLUMNS", "LINES", "TERMCAP", "TMUX", "TMUX_PANE", "STY", "WINDOWID"];

/** Starts a program in a pseudoterminal of its own; throws when this computer cannot. */
export async function spawnPty(
  { program, args, cwd, env }: PtyProgram,
  size: TerminalSize,
): Promise<PtyProcess> {
  const { default: pty } = await import("node-pty");
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(env))
    if (value !== undefined && !OTHER_TERMINAL.includes(name)) own[name] = value;
  return pty.spawn(program, args, {
    name: "xterm-256color",
    ...size,
    cwd,
    // Windows' own ConPTY is closed by forking a helper, which in the packaged app starts the
    // whole app again (`../sql/forkChildProcess.ts`); the one node-pty ships closes by itself.
    useConptyDll: true,
    env: { ...own, TERM: "xterm-256color", COLORTERM: "truecolor" },
  });
}
