import { type InvokeChannel, type InvokeResponse, parseInvokeRequest } from "@shared/ipc";
import type { CoreServices } from "../coreServices";

/** A terminal is the person's alone: only a window of theirs asks these (docs/terminals.md). */
export const TERMINAL_CHANNELS = [
  "inf:terminal:start-step",
  "inf:terminal:read",
  "inf:terminal:type",
  "inf:terminal:resize",
] as const satisfies readonly InvokeChannel[];

export type TerminalChannel = (typeof TERMINAL_CHANNELS)[number];

export function isTerminalChannel(channel: string): channel is TerminalChannel {
  return (TERMINAL_CHANNELS as readonly string[]).includes(channel);
}

/** What anyone who is not a window hears. */
export function terminalRefusals(): Record<TerminalChannel, () => never> {
  const refuse = (): never => {
    // i18n-exempt: a refusal only a hand-made call meets, never shown
    throw new Error("Only a window opens, reads or types in a terminal.");
  };
  return {
    "inf:terminal:start-step": refuse,
    "inf:terminal:read": refuse,
    "inf:terminal:type": refuse,
    "inf:terminal:resize": refuse,
  };
}

export function answerTerminal(
  { terminalSteps, terminals }: Pick<CoreServices, "terminalSteps" | "terminals">,
  channel: TerminalChannel,
  rawArgs: unknown,
): Promise<InvokeResponse<TerminalChannel>> {
  switch (channel) {
    case "inf:terminal:start-step":
      return terminalSteps.here(...parseInvokeRequest(channel, rawArgs));
    case "inf:terminal:read":
      return terminals.read(...parseInvokeRequest(channel, rawArgs));
    case "inf:terminal:type":
      return terminals.type(...parseInvokeRequest(channel, rawArgs));
    case "inf:terminal:resize":
      return terminals.resize(...parseInvokeRequest(channel, rawArgs));
  }
}
