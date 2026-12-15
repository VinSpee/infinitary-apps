import {
  type AppToolCommandDef,
  type AppToolVerbDef,
  appCommandForTool,
  appToolTable,
  CARD_AXI_COMMAND,
  KNOWLEDGE_AXI_COMMAND,
  TASK_AXI_COMMAND,
} from "./appToolRegistry";

/**
 * The first mate's commands (docs/axi-commands.md, "The first mate's
 * commands"): its typed tools as verbs of five commands, which its one
 * command tool runs (`seatCommands.ts`). A tool a crewmate holds too keeps
 * the crew's command and verb, so one name means one thing in both seats;
 * the rest join the command whose noun they act on. `read_more` stays a
 * tool: it reads on in the command tool's own answer.
 */

export const CREW_AXI_COMMAND = "infinitary-crew-axi";
export const APP_AXI_COMMAND = "infinitary-app-axi";

/** The verbs' clauses as one description, so a verb and its line cannot drift apart. */
function seatCommand<const V extends readonly AppToolVerbDef[]>(command: string, verbs: V) {
  const clauses = verbs.map((entry) => entry.does).join("; ");
  return {
    command,
    description: `${clauses.charAt(0).toUpperCase()}${clauses.slice(1)}.`,
    verbs,
  } as const satisfies AppToolCommandDef;
}

// i18n-exempt: served to the first mate in English
export const SEAT_COMMANDS = [
  seatCommand(CARD_AXI_COMMAND, [
    {
      verb: "emit",
      tool: "emit_card",
      does: "show or revise a card, or answer in its thread",
      shows: ["body", "actions", "id", "task_id", "reply"],
    },
    { verb: "close", tool: "close_card", does: "withdraw a card that no longer applies" },
    {
      verb: "flag-duplicate",
      tool: "flag_duplicate",
      does: "only when the user says a card is a duplicate",
    },
  ]),
  seatCommand(CREW_AXI_COMMAND, [
    {
      verb: "spawn",
      tool: "spawn_crewmate",
      does: "start a crewmate on work",
      shows: ["user_words", "repo_id"],
    },
    { verb: "steer", tool: "steer_crewmate", does: "message a crewmate" },
    { verb: "interrupt", tool: "interrupt_crewmate", does: "stop a crewmate's turn" },
    {
      verb: "status",
      tool: "crew_status",
      does: "the crew's fresh state, before steering or escalating again",
      shows: ["task_id"],
    },
    {
      verb: "log",
      tool: "supervision_log",
      does: "routine fleet events, when asked what happened",
    },
    {
      verb: "flag-missed",
      tool: "flag_missed_escalation",
      does: "only when the user says an event was missed and the log confirms it",
    },
  ]),
  seatCommand(TASK_AXI_COMMAND, [
    {
      verb: "tasks",
      tool: "tasks",
      does: "query the task record",
      shows: ["key", "text", "project"],
    },
    { verb: "create", tool: "create_task", does: "add a task to the record", shows: ["repo_id"] },
    { verb: "update", tool: "update_task", does: "change, start, hold or drop a task" },
    { verb: "link", tool: "link_tasks", does: "record a wait or relation between tasks" },
    { verb: "move", tool: "move_task", does: "move started work to another computer" },
    { verb: "settle", tool: "settle_task", does: "merge, land, discard or close a task" },
    {
      verb: "open-work",
      tool: "open_work",
      does: "messages and cards still open",
      shows: ["index", "ask", "card"],
    },
  ]),
  seatCommand(KNOWLEDGE_AXI_COMMAND, [
    {
      verb: "search",
      tool: "knowledge",
      does: "search or read saved knowledge",
      shows: ["query", "ids"],
    },
    {
      verb: "record",
      tool: "record_knowledge",
      does: "save what the user told you or asked to keep",
    },
  ]),
  seatCommand(APP_AXI_COMMAND, [
    {
      verb: "state",
      tool: "app_state",
      does: "app actions with their schemas and current values, and the app's reads",
      shows: ["area", "read", "args"],
    },
    {
      verb: "change",
      tool: "app_change",
      does: "apply an app action that state lists",
      leaves: ["action"],
    },
    { verb: "personalize", tool: "personalize", does: "remove a surface on the user's words" },
    {
      verb: "install-plugin",
      tool: "install_plugin",
      does: "add a panel or runbook on the user's word",
    },
    { verb: "locate", tool: "locate_project", does: "find a project's folder" },
    {
      verb: "schedule",
      tool: "schedule_prompt",
      does: "schedule a prompt for a time or event",
    },
    { verb: "cancel-schedule", tool: "cancel_schedule", does: "cancel a schedule" },
    {
      verb: "integrations",
      tool: "integrations",
      does: "list integrations or one's actions",
    },
    { verb: "use-integration", tool: "use_integration", does: "run an integration's action" },
    { verb: "ask-secret", tool: "ask_secret", does: "ask the user for a secret" },
    {
      verb: "correction",
      tool: "correction_case",
      does: "only for the correction-review wake's case",
    },
  ]),
] as const;

export type SeatToolName = (typeof SEAT_COMMANDS)[number]["verbs"][number]["tool"];

export const SEAT_COMMAND_TABLE = appToolTable(SEAT_COMMANDS, false);

export const SEAT_TOOL_NAMES: readonly SeatToolName[] = SEAT_COMMANDS.flatMap((entry) =>
  entry.verbs.map(({ tool }) => tool),
);

/** A seat tool as its command writes it, or `undefined` for a tool the seat lacks. */
export function seatCommandWords(tool: string): string | undefined {
  const entry = appCommandForTool(tool, SEAT_COMMAND_TABLE);
  return entry && `${entry.command} ${entry.verb}`;
}
