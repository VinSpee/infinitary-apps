import { z } from "zod";
import {
  terminalChunkSchema,
  terminalReadSchema,
  terminalResizeSchema,
  terminalStepStartedSchema,
  terminalStepStartSchema,
  terminalTookSchema,
  terminalTypeSchema,
} from "../terminals";
import type { ChannelDeclaration } from "./common";

/**
 * A terminal inside Infinitary (docs/terminals.md), from any window: only a
 * window asks these (`VIEWER_CHANNELS`), and nothing records what they carry.
 */
export const terminalChannels = {
  // The person's Return at the prompt in a step's card; what it refuses, it says.
  "inf:terminal:start-step": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([terminalStepStartSchema]),
    response: terminalStepStartedSchema,
  },
  // What the shell wrote after what this window drew, waiting a moment for something new.
  "inf:terminal:read": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([terminalReadSchema]),
    response: terminalChunkSchema,
  },
  "inf:terminal:type": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([terminalTypeSchema]),
    response: terminalTookSchema,
  },
  "inf:terminal:resize": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([terminalResizeSchema]),
    response: terminalTookSchema,
  },
} as const satisfies Record<string, ChannelDeclaration>;
