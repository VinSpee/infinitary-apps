import { randomUUID } from "node:crypto";
import { AxiError } from "axi-sdk-js";
import { Type } from "typebox";
import { pageToolAnswers } from "../session/answerPages";
import { validateToolArgs } from "../session/toolArgs";
import { type BoundTool, boundTool, type ToolOutput } from "../session/tools";
import { answerAppToolOp } from "./appToolCalls";
import {
  appToolAxi,
  type BridgeToolSpec,
  type JsonSchema,
  parseAppToolParams,
  verbCallTemplate,
} from "./appToolCommands";
import { appToolCommandSpec } from "./appToolRegistry";
import { inSeatCommands, withSeatWords } from "./appToolWords";
import {
  commandHelpAnswer,
  parseAxiArguments,
  quoteArgument,
  toolHelpAnswer,
  unknownCommandAnswer,
} from "./cli";
import { NotPlainCommand, type PlainCommand, shellCommands } from "./commandLine";
import { SEAT_COMMAND_TABLE, SEAT_COMMANDS, seatCommandWords } from "./seatRegistry";

/**
 * The first mate's one command tool (docs/axi-commands.md, "The first mate's
 * commands"). The first mate has no shell and gets none: this reads a line of
 * the app's own commands, and each verb runs the typed tool it names through
 * the bridge the crew's commands use - the same flags, help, argument check
 * and dispatch - so every check and consent stays in the tool. A line is read
 * whole before any of it runs: one that is not all plain, known and well
 * formed has no effect.
 */

export const SEAT_COMMAND_TOOL_NAME = "app_command";

/** What one command of a line did, kept on the answer's `details.commands`. */
export type SeatCommandStep = {
  /** `malformed`: the command the bridge could not read, which kept its whole line from running. */
  kind: "call" | "help" | "malformed";
  command: string;
  verb?: string;
  /** The typed tool the verb ran, and what it was handed. */
  tool?: string;
  params?: Record<string, unknown>;
  refused?: boolean;
};

/** A line that ran nothing, whose `steps` name the command at fault, or whose every command was refused by its tool. */
export class SeatCommandRefusal extends Error {
  constructor(
    message: string,
    readonly steps: readonly SeatCommandStep[] = [],
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Hears each typed tool a line runs, so a turn's record names tools and not this one's name. */
export type SeatToolHeard = (event: {
  type: "start" | "end";
  id: string;
  tool: string;
  isError?: boolean;
}) => void;

type Planned =
  | { kind: "help"; command: string; verb?: string; text: string }
  | {
      kind: "call";
      command: string;
      verb: string;
      tool: BoundTool;
      params: Record<string, unknown>;
    };

/** A tool's description and every description inside its parameters, naming commands. */
export function seatToolSpec(tool: Pick<BoundTool, "name" | "description" | "parameters">) {
  const reworded = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(reworded);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        key === "description" && typeof child === "string"
          ? inSeatCommands(child)
          : reworded(child),
      ]),
    );
  };
  return {
    name: tool.name,
    description: inSeatCommands(tool.description),
    parameters: reworded(tool.parameters) as JsonSchema,
  } satisfies BridgeToolSpec;
}

/** The line's commands, each checked whole; throws when any could not run, before any does. */
function planLine(tools: ReadonlyMap<string, BoundTool>, line: string) {
  let commands: PlainCommand[];
  try {
    commands = shellCommands(line);
  } catch (error) {
    if (!(error instanceof NotPlainCommand)) throw error;
    // i18n-exempt: served to the first mate in English
    throw new SeatCommandRefusal(
      `This line has ${error.message}, so nothing ran. It takes only your app commands, joined by ; or &&, with long text in single quotes or as "$(cat <<'EOF' ... EOF)".`,
    );
  }
  if (commands.length === 0)
    // i18n-exempt: served to the first mate in English
    throw new SeatCommandRefusal("The line is empty, so nothing ran.");
  return commands.map((command) => {
    try {
      return { ...(command.after ? { after: command.after } : {}), ...planned(tools, command) };
    } catch (error) {
      const help = error instanceof AxiError ? error.suggestions : [];
      const lines = [error instanceof Error ? error.message : String(error), ...help];
      // i18n-exempt: served to the first mate in English
      if (commands.length > 1) lines.push("Nothing on this line ran.");
      const [named = "", verb] = command.words;
      const unread: SeatCommandStep[] = appToolCommandSpec(named, SEAT_COMMAND_TABLE)
        ? [{ kind: "malformed", command: named, ...(verb ? { verb } : {}) }]
        : [];
      throw new SeatCommandRefusal(lines.join("\n").trimEnd(), unread, { cause: error });
    }
  });
}

function planned(tools: ReadonlyMap<string, BoundTool>, { words }: PlainCommand): Planned {
  const [name = "", verb, ...argv] = words;
  const def = appToolCommandSpec(name, SEAT_COMMAND_TABLE);
  if (!def) {
    const named = seatCommandWords(name);
    // i18n-exempt: served to the first mate in English
    throw new Error(
      named
        ? `${name} is now \`${named}\`.`
        : `${quoteArgument(name)} is not one of your commands: ${SEAT_COMMANDS.map((entry) => entry.command).join(", ")}.`,
    );
  }
  const held = def.verbs.flatMap((entry) => tools.get(entry.tool) ?? []);
  const cli = appToolAxi(
    def.command,
    held.map(seatToolSpec),
    "",
    // Help and parsing connect to nothing, and a call goes straight to its tool below.
    () => Promise.reject(new Error("The first mate's commands open no channel")),
    "",
    SEAT_COMMAND_TABLE,
  );
  const flags = words.slice(1, words.includes("--") ? words.indexOf("--") : undefined);
  if (verb === undefined || verb === "--help")
    return { kind: "help", command: def.command, text: toolHelpAnswer(cli) };
  const spec = Object.hasOwn(cli.commands, verb) ? cli.commands[verb] : undefined;
  const entry = def.verbs.find((candidate) => candidate.verb === verb);
  const tool = entry && tools.get(entry.tool);
  if (!spec || !tool) throw new Error(unknownCommandAnswer(cli, verb));
  if (flags.includes("--help"))
    return {
      kind: "help",
      command: def.command,
      verb,
      text: commandHelpAnswer(cli, verb, flags.includes("--full")) ?? "",
    };
  const params = parseAppToolParams(
    def.command,
    verb,
    seatToolSpec(tool),
    parseAxiArguments(argv, spec.flags, spec.flagHelp, spec.parse),
    "",
    SEAT_COMMAND_TABLE.files,
  );
  const checked = validateToolArgs(tool, params);
  if (!checked.ok)
    throw new AxiError(checked.message, "VALIDATION_ERROR", [...(spec.parse?.refusalHelp ?? [])]);
  return { kind: "call", command: def.command, verb, tool, params };
}

async function runCall(
  step: Extract<Planned, { kind: "call" }>,
  signal: AbortSignal | undefined,
  heard: SeatToolHeard | undefined,
): Promise<{ output: ToolOutput; refusal?: unknown }> {
  const id = randomUUID();
  let output: ToolOutput | undefined;
  let refusal: unknown;
  const tool: BoundTool = {
    ...step.tool,
    run: async (params) => {
      try {
        output = await step.tool.run(params, signal);
        return output;
      } catch (error) {
        refusal = error;
        throw error;
      }
    },
  };
  heard?.({ type: "start", id, tool: tool.name });
  const answer = await answerAppToolOp(
    { appTools: [tool] },
    step.command,
    "app.call",
    { tool: tool.name, params: step.params },
    SEAT_COMMAND_TABLE,
  );
  const refused = answer.refused !== undefined;
  heard?.({ type: "end", id, tool: tool.name, isError: refused });
  return {
    // The tool's own answer, pictures and record included: the model has no shell to shape it for.
    output: output ?? { text: answer.text ?? "" },
    ...(refused ? { refusal: refusal ?? new Error(answer.text) } : {}),
  };
}

async function runLine(
  tools: ReadonlyMap<string, BoundTool>,
  line: string,
  signal: AbortSignal | undefined,
  heard: SeatToolHeard | undefined,
): Promise<ToolOutput> {
  const plan = planLine(tools, line);
  const steps: SeatCommandStep[] = [];
  const answers: { name: string; output: ToolOutput; refusal?: unknown }[] = [];
  let failed = false;
  for (const step of plan) {
    if (step.after === "&&" && failed) continue;
    signal?.throwIfAborted();
    const name = [step.command, step.verb].filter(Boolean).join(" ");
    const base = { command: step.command, ...(step.verb ? { verb: step.verb } : {}) };
    if (step.kind === "help") {
      steps.push({ kind: "help", ...base });
      answers.push({ name, output: { text: step.text } });
      failed = false;
      continue;
    }
    const ran = await runCall(step, signal, heard);
    failed = ran.refusal !== undefined;
    steps.push({
      kind: "call",
      ...base,
      tool: step.tool.name,
      params: step.params,
      ...(failed ? { refused: true } : {}),
    });
    answers.push({ name, ...ran });
  }
  const text =
    plan.length === 1
      ? (answers[0]?.output.text ?? "")
      : [
          ...answers.map(
            ({ name, output, refusal }) =>
              // i18n-exempt: served to the first mate in English
              `[${name}${refusal === undefined ? "" : ", refused"}]\n${output.text}`,
          ),
          // i18n-exempt: served to the first mate in English
          ...(answers.length < plan.length
            ? [`${plan.length - answers.length} did not run: && waits on the one before.`]
            : []),
        ].join("\n\n");
  // A runtime marks a thrown answer as an error, as it did when the tool itself threw.
  if (answers.every((answer) => answer.refusal !== undefined))
    throw new SeatCommandRefusal(text, steps, { cause: answers[0]?.refusal });
  const images = answers.flatMap((answer) => answer.output.images ?? []);
  return {
    text,
    ...(images.length > 0 ? { images } : {}),
    details: { ...(plan.length === 1 ? answers[0]?.output.details : {}), commands: steps },
  };
}

/**
 * The command tool over the first mate's typed `tools`; `heard` hears each one
 * a line runs. A tool no command names is the caller's to keep serving.
 */
export function seatCommandTool(tools: readonly BoundTool[], heard?: SeatToolHeard): BoundTool {
  const held = new Map(tools.map((tool) => [tool.name, tool]));
  return boundTool({
    name: SEAT_COMMAND_TOOL_NAME,
    // i18n-exempt: Pi's label for its own transcript, never shown in the app
    label: "App command",
    // i18n-exempt: served to the first mate in English
    description:
      "Run the app commands your instructions list: one, or several joined by ; or &&. It is no shell: it runs no other program and has no files, pipes or variables. Put text in single quotes, and text that holds them in \"$(cat <<'EOF' ... EOF)\".",
    parameters: Type.Object({ command: Type.String() }),
    run: ({ command }, signal) =>
      withSeatWords(
        () => true,
        () => runLine(held, command, signal, heard),
      ),
  }) as unknown as BoundTool;
}

/** What the first mate is served while its tools are commands. */
export type SeatServing = {
  /** The command tool, its answers paged as the client needs, and `read_more`. */
  tools: readonly BoundTool[];
  /** The typed tools the commands run: a reworded one starts a Claude conversation over. */
  commands: readonly BoundTool[];
};

/**
 * Serves `tools`, which the first mate would otherwise be served whole and
 * unpaged, as the command tool.
 */
export function seatServing(
  tools: readonly BoundTool[],
  answerWhole: number | undefined,
  heard?: SeatToolHeard,
): SeatServing {
  const commands = tools.filter((tool) => seatCommandWords(tool.name) !== undefined);
  const paged: readonly BoundTool[] = pageToolAnswers(
    [seatCommandTool(commands, heard)],
    answerWhole,
  );
  return { tools: paged, commands };
}

/**
 * The prompt's list of the commands over the held `tools`: each verb as a call
 * template beside the tool's own name, which a saved direction or an older
 * message may still use, and what it is for.
 */
export function seatCommandsNote(tools: readonly BoundTool[]): string {
  const held = new Map(tools.map((tool) => [tool.name, tool]));
  const lines = SEAT_COMMAND_TABLE.commands.flatMap((def) =>
    def.verbs.flatMap((entry) => {
      const tool = held.get(entry.tool);
      if (!tool) return [];
      const template = verbCallTemplate(
        def.command,
        entry.verb,
        tool.parameters as unknown as JsonSchema,
        entry.shows,
        { files: SEAT_COMMAND_TABLE.files, ...(entry.leaves ? { leaves: entry.leaves } : {}) },
      );
      return [`- ${entry.tool}: \`${template}\` - ${entry.does}`];
    }),
  );
  // i18n-exempt: served to the first mate in English
  return [
    `Your tools are commands, run through ${SEAT_COMMAND_TOOL_NAME}. Each line gives a tool's name, which older words may still use, the command that runs it, and what it is for:`,
    ...lines,
    `An answer or message that gives a next call as a tool and its args means that tool's command with --input '<args>'.`,
    "Before a verb's first call in a conversation, and again after a summary, read `<command> <verb> --help --full`: it holds the rules and flags this list leaves out. Join the help reads you need, or calls that need nothing from each other's answers, with `;` in one line.",
  ].join("\n");
}
