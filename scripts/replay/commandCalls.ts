/**
 * Translates a crewmate's recorded bridged task-command shell call
 * (`infinitary-task-axi`, `infinitary-card-axi`, etc.) back into the
 * underlying app tool name and parsed parameter object using the bridge's own
 * flag and parameter parser (`src/core/axi/appToolCommands.ts`), so the replay
 * harness plays command calls through the same hooks as direct tool calls
 * (INF-9584 part 4, `replay-and-checks`).
 */

import { decode } from "@toon-format/toon";
import {
  appToolAxi,
  type BridgeToolSpec,
  type JsonSchema,
  parseAppToolParams,
} from "../../src/core/axi/appToolCommands.ts";
import {
  appToolCommandSpec,
  bridgedToolFromShellCommand,
  isBridgedAppTool,
} from "../../src/core/axi/appToolRegistry.ts";
import { parseAxiArguments, type TaskAxiCli } from "../../src/core/axi/cli.ts";
import { SEAT_COMMAND_TOOL_NAME } from "../../src/core/axi/seatCommands.ts";
import { SEAT_TOOL_NAMES, seatCommandWords } from "../../src/core/axi/seatRegistry.ts";
import { CREWMATE_TOOLS } from "../../src/core/pi/crewmateTaskTools.ts";
import type { BoundTool } from "../../src/core/session/tools.ts";
import { cardIdFromEmitResult } from "../dispatch-corpus/cards.ts";
import type { JsonRecord } from "./recording.ts";

const BRIDGED_SPECS_BY_TOOL = new Map<string, BridgeToolSpec>(
  CREWMATE_TOOLS.filter((tool) => isBridgedAppTool(tool.name)).map((tool) => [
    tool.name,
    {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as unknown as JsonSchema,
    },
  ]),
);

/** What a recorded call is played into: a served tool, or the command line it is written as. */
export type PlayedTool = Pick<BoundTool, "run">;

/**
 * The tools a first mate's recorded calls play into, by the name the recording gives them. A
 * first mate served commands (docs/axi-commands.md, "The first mate's commands") holds one tool, so
 * each recorded call is written as its command's line and run through that tool.
 */
export function playedTools(
  served: readonly BoundTool[],
): Map<string, PlayedTool> {
  const tools = new Map<string, PlayedTool>(served.map((tool) => [tool.name, tool]));
  const command = tools.get(SEAT_COMMAND_TOOL_NAME);
  if (!command) return tools;
  for (const name of SEAT_TOOL_NAMES)
    tools.set(name, {
      run: (args) => {
        const input = JSON.stringify(args).replaceAll("'", "'\\''");
        return command.run({ command: `${seatCommandWords(name)} --input '${input}'` });
      },
    });
  return tools;
}

const CLI_CACHE = new Map<string, TaskAxiCli<never>>();

function cliForCommand(commandName: string): TaskAxiCli<never> | undefined {
  const cached = CLI_CACHE.get(commandName);
  if (cached) return cached;
  const def = appToolCommandSpec(commandName);
  if (!def) return undefined;
  const specs = def.verbs
    .map(({ tool }) => BRIDGED_SPECS_BY_TOOL.get(tool))
    .filter((spec): spec is BridgeToolSpec => spec !== undefined);
  const cli = appToolAxi(
    def.command,
    specs,
    "replay",
    async () => {
      throw new Error("replay command parser must not connect");
    },
    "",
  ) as unknown as TaskAxiCli<never>;
  CLI_CACHE.set(commandName, cli);
  return cli;
}

/**
 * Splits a POSIX shell command line into argv tokens, handling single quotes,
 * double quotes (with POSIX backslash escapes), unquoted backslash escapes,
 * and adjacent concatenated segments. Returns `null` on an unclosed quote.
 */
export function tokenizeShellCommand(commandLine: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let mode: "none" | "single" | "double" = "none";

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i] as string;
    if (mode === "single") {
      if (ch === "'") mode = "none";
      else current += ch;
      continue;
    }
    if (mode === "double") {
      if (ch === '"') {
        mode = "none";
      } else if (ch === "\\" && i + 1 < commandLine.length) {
        const next = commandLine[i + 1] as string;
        if (next === "\n") {
          i += 1;
        } else if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }
    // Unquoted mode.
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    if (ch === "'") {
      mode = "single";
      hasToken = true;
      continue;
    }
    if (ch === '"') {
      mode = "double";
      hasToken = true;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < commandLine.length) {
        const next = commandLine[i + 1] as string;
        if (next === "\n") {
          i += 1;
        } else {
          current += next;
          hasToken = true;
          i += 1;
        }
      } else {
        current += ch;
        hasToken = true;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (mode !== "none") return null;
  if (hasToken) tokens.push(current);
  return tokens;
}

/**
 * If a recorded crewmate tool call is a `bash` invocation of one of the six
 * bridged app-tool commands with a valid verb and flags, returns the
 * underlying app tool name and parsed arguments; otherwise `undefined`.
 */
export function resolveCrewCommandCall(
  partName: string,
  partArgs: JsonRecord,
  cwd = "",
): { name: string; args: JsonRecord } | undefined {
  if (partName.toLowerCase() !== "bash" || typeof partArgs.command !== "string") {
    return undefined;
  }
  const recognized = bridgedToolFromShellCommand(partArgs.command);
  if (!recognized?.verb || !recognized.tool) return undefined;
  const tokens = tokenizeShellCommand(partArgs.command);
  if (!tokens || tokens.length < 2) return undefined;
  const rest = tokens.slice(2);
  const stopAt = rest.indexOf("--");
  const flagSlice = stopAt >= 0 ? rest.slice(0, stopAt) : rest;
  if (flagSlice.includes("--help") || flagSlice.includes("-h") || flagSlice.includes("-v")) {
    return undefined;
  }
  const spec = BRIDGED_SPECS_BY_TOOL.get(recognized.tool);
  const cli = cliForCommand(recognized.command);
  const cmd = cli?.commands[recognized.verb];
  if (!spec || !cmd) return undefined;
  try {
    const parsed = parseAxiArguments(rest, cmd.flags, cmd.flagHelp);
    const params = parseAppToolParams(recognized.command, recognized.verb, spec, parsed, cwd);
    return { name: recognized.tool, args: params };
  } catch {
    return undefined;
  }
}

/**
 * Unwraps the plain-text answer from a TOON-encoded bridged command result so
 * recorded-result readers (`RECORDED_ACTION.close_card.ok`, `cardIdFromEmitResult`)
 * read command outputs identically to direct tool outputs.
 */
export function unwrapCommandResult(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    const decoded = decode(text);
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
      const record = decoded as Record<string, unknown>;
      if (typeof record.error === "string") return undefined;
      if (typeof record.result === "string") return record.result;
    }
  } catch {
    // Plain text result, not TOON.
  }
  return text;
}

/** Extracts the shown card id from either a direct `emit_card` result or a TOON command result. */
export function cardIdFromCommandResult(text: string | undefined): string | null {
  if (!text) return null;
  const direct = cardIdFromEmitResult(text);
  if (direct) return direct;
  try {
    const decoded = decode(text);
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
      const record = decoded as Record<string, unknown>;
      if (typeof record.error === "string") return null;
      if (typeof record.card_id === "string" && record.card_id) return record.card_id;
      if (typeof record.cardId === "string" && record.cardId) return record.cardId;
      if (typeof record.result === "string") {
        const inner = cardIdFromEmitResult(record.result);
        if (inner) return inner;
        const withTail = record.result.match(/^Card shown: .*\(([^()]+)\)\./);
        if (withTail?.[1]) return withTail[1];
      }
    }
  } catch {
    // Not TOON; fall through.
  }
  return null;
}
