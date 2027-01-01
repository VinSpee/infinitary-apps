import { z } from "zod";
import {
  terminalStepNotRunSchema,
  terminalStepResultSchema,
  terminalStepRunSchema,
} from "./terminalStep.ts";

/**
 * A terminal inside Infinitary (docs/terminals.md): a shell in a
 * pseudoterminal that the service on its own computer runs, and the one
 * exchange every window and every computer between them speaks to it. A
 * window asks for what it has not drawn yet, naming how far it got; nothing
 * in between keeps a line.
 */

/** How many lines above the screen a terminal keeps, on its computer and in a window. */
export const TERMINAL_KEPT_LINES = 10_000;

/** The size a terminal starts at before a window has measured its own. */
export const TERMINAL_SIZE = { cols: 80, rows: 16 } as const;

/** The most one press or paste sends at once; a longer paste goes in order, one after another. */
export const TERMINAL_TYPED_CHARS = 2048;

/** How long a read waits for something new before it answers with nothing. */
export const TERMINAL_READ_WAIT_MS = 10_000;

const runId = z.string().min(1).max(64);
const sizeFields = {
  cols: z.number().int().min(2).max(1000),
  rows: z.number().int().min(1).max(500),
};
export const terminalSizeSchema = z.object(sizeFields);
export type TerminalSize = z.infer<typeof terminalSizeSchema>;

export const terminalReadSchema = z.object({
  run: runId,
  /** How many characters of what the shell wrote this window has drawn. */
  after: z.number().int().nonnegative(),
  /** The size it drew them at, so a size another window chose is heard at once. */
  ...sizeFields,
  waitMs: z.number().int().min(0).max(30_000),
});
export type TerminalRead = z.infer<typeof terminalReadSchema>;

/**
 * What comes after `after`. `from` and `to` count the characters the shell
 * wrote; `data` is exactly those between them, to draw at this size. A
 * `snapshot` is the whole terminal as it stood at `to` instead, for a window
 * further behind than the computer keeps, drawn over an empty one.
 */
export const terminalChunkSchema = z.discriminatedUnion("state", [
  /** No such terminal here: never started, or its computer's service started again. */
  z.object({ state: z.literal("gone") }),
  z.object({
    state: z.enum(["open", "ended"]),
    snapshot: z.boolean(),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    data: z.string(),
    ...sizeFields,
  }),
]);
export type TerminalChunk = z.infer<typeof terminalChunkSchema>;
export type TerminalScreen = Extract<TerminalChunk, { snapshot: boolean }>;

export const terminalTypeSchema = z.object({
  run: runId,
  data: z.string().min(1).max(TERMINAL_TYPED_CHARS),
});
export type TerminalTyped = z.infer<typeof terminalTypeSchema>;

export const terminalResizeSchema = z.object({ run: runId, ...sizeFields });
export type TerminalResize = z.infer<typeof terminalResizeSchema>;

/** False once the shell ended or its computer no longer holds it: nothing was typed or sized. */
export const terminalTookSchema = z.object({ ok: z.boolean() });

/** The person's Return at a step's prompt: the step their window shows, where and at what size. */
export const terminalStepStartSchema = z.object({
  task: z.string().min(1).max(128),
  generation: z.number().int().positive(),
  computer: z.string().min(1).max(128),
  /** The command the window showed at the prompt, which must still be the step's. */
  command: z.string().min(1),
  ...sizeFields,
});
export type TerminalStepStart = z.infer<typeof terminalStepStartSchema>;

export const terminalStepStartedSchema = z.discriminatedUnion("started", [
  z.object({ started: z.literal(true), run: runId }),
  /** Why nothing started, in the person's words. */
  z.object({ started: z.literal(false), words: z.string() }),
]);
export type TerminalStepStarted = z.infer<typeof terminalStepStartedSchema>;

/** A step's run still out, which every window on its task draws (`requiredAction.run`). */
export const terminalRunSchema = z.object({ id: runId, computer: z.string().min(1) });
export type TerminalRun = z.infer<typeof terminalRunSchema>;

/** The orders the home sends the computer whose service holds the terminal. */
export const TERMINAL_START_ORDER = "inf:computer-terminal:start";
export const TERMINAL_READ_ORDER = "inf:computer-terminal:read";
export const TERMINAL_TYPE_ORDER = "inf:computer-terminal:type";
export const TERMINAL_RESIZE_ORDER = "inf:computer-terminal:resize";
export const TERMINAL_ENDED_ORDER = "inf:computer-terminal:ended";

export const terminalOpenSchema = z.object({ run: terminalStepRunSchema, ...sizeFields });
export type TerminalOpen = z.infer<typeof terminalOpenSchema>;

/** Whether the step's terminal runs, or why nothing did. */
export const terminalStartSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("started") }),
  terminalStepNotRunSchema,
  z.object({ status: z.literal("no-terminal") }),
]);
export type TerminalStart = z.infer<typeof terminalStartSchema>;

export const terminalOrders = {
  [TERMINAL_START_ORDER]: {
    effect: "change",
    request: z.tuple([terminalOpenSchema]),
    response: terminalStartSchema,
  },
  [TERMINAL_READ_ORDER]: {
    effect: "read",
    request: z.tuple([terminalReadSchema]),
    response: terminalChunkSchema,
  },
  [TERMINAL_TYPE_ORDER]: {
    effect: "change",
    request: z.tuple([terminalTypeSchema]),
    response: terminalTookSchema,
  },
  [TERMINAL_RESIZE_ORDER]: {
    effect: "change",
    request: z.tuple([terminalResizeSchema]),
    response: terminalTookSchema,
  },
  // Answered once the shell ends, its output without what was typed, or with why its start ran
  // nothing; `unknown` when that service holds no such terminal.
  [TERMINAL_ENDED_ORDER]: {
    effect: "read",
    request: z.tuple([runId]),
    response: terminalStepResultSchema,
  },
} as const;
export type TerminalOrderChannel = keyof typeof terminalOrders;

export function isTerminalOrderChannel(channel: string): channel is TerminalOrderChannel {
  return Object.hasOwn(terminalOrders, channel);
}
