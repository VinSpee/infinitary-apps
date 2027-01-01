import { COMPUTER, HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";

/**
 * The window on Linux with no screen (INF-1181): Chromium would stop with
 * "Missing X server or $DISPLAY" and a crash, so the app says in plain
 * lines that its window needs a screen, and how a computer with none runs
 * work instead - the command from Run a command there (docs/devices.md,
 * "Joining by a command") - then exits 1. The work mode draws on a display
 * of its own and never asks this (docs/helper.md, "No screen needed").
 * `help` is the line that lists the commands here (`ownCommandLine`).
 */
export const NO_SCREEN_WORDS = (help: string) => [
  `Infinitary's window needs a screen, and ${HERE.this} has none.`,
  `To run your first mate's work here, use Run a command there in Devices on your other ${COMPUTER.one}, then run that command here.`,
  m.commandNoScreenHelp(),
  `  ${help}`,
];

/**
 * The word a start with no screen was given that no command answers, or null
 * for a plain start, such as with Chromium's own switches or a link to open.
 */
export function unknownWord(words: readonly string[] | null): string | null {
  const word = words?.[0];
  return word && !word.includes("://") ? word : null;
}

/**
 * Whether the window would start with no screen to draw on: Linux with
 * neither an X nor a Wayland display, and no windowless platform asked for.
 */
export function hasNoScreen(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
): boolean {
  if (platform !== "linux") return false;
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return false;
  return !argv.includes("--ozone-platform=headless");
}
