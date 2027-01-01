import { CHANGE_REQUEST_HOSTS } from "@shared/forgeKinds";
import { appTool } from "../axi/appToolWords";
import { type ApiRoute, type Forge, ForgeError } from "../forge";
import { type ApiDialect, rawApiKind } from "../forge/api";
import { storyLedgers } from "../storage/changeProjection";
import type { TaskService } from "../tasks/taskService";
import { KIND_REST } from "./sentWrites";

type Tasks = Pick<TaskService, "get" | "changesFor">;

/**
 * Refuses a raw opening of the task's own change, which its saved story
 * publishes (docs/forge.md, "The task's own change and its story"). Any other
 * opening goes on to the checks every write meets.
 */
export function guardOpening(
  tasks: Tasks,
  taskId: string,
  forge: Forge,
  kind: ApiDialect,
  route: ApiRoute,
  body: unknown,
): void {
  const source = openingSource(kind, route, body);
  if (source && !ownBranches(tasks, taskId).some((branch) => source.includes(branch))) return;
  const unread = source
    ? ""
    : // i18n-exempt: part of a refusal served to the crewmate, never shown to a person
      ` This call names no source branch: to open a change from a branch that is not this task's own, name that branch in ${KIND_REST[kind].source}.`;
  // i18n-exempt: a refusal served to the crewmate, never shown to a person
  throw new ForgeError(
    "refused",
    `Use ${appTool("prepare_change")} and ${appTool("open_change")} to publish this task's saved story with its ${CHANGE_REQUEST_HOSTS[rawApiKind(forge.kind) ?? "github"].changeWord}. Native media hosts confirm every selected attachment first.${unread}`,
  );
}

/** The task's branch, its former ones, its saved stories' and those of the pull requests it counts as its changes. */
function ownBranches(tasks: Tasks, taskId: string): string[] {
  const record = tasks.get(taskId);
  return [
    record?.branch,
    ...(record?.delivery?.formerBranches ?? []).map((former) => former.branch),
    ...storyLedgers(record?.delivery).map((ledger) => ledger.branch),
    ...tasks.changesFor(taskId).map((change) => change.head.branch),
  ].filter((branch) => branch !== undefined);
}

/** The source branch an opening names, in every spelling its host may read; undefined when it cannot be read. */
function openingSource(kind: ApiDialect, route: ApiRoute, body: unknown): string[] | undefined {
  const field = KIND_REST[kind].source;
  const inBody = field
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === "object"
          ? (value as Record<string, unknown>)[key]
          : undefined,
      body,
    );
  // GitLab also reads a field from the query string, so both places count.
  const query = new URLSearchParams(route.path.split("?")[1] ?? "").getAll(field);
  const named = [...(inBody === undefined ? [] : [inBody]), ...query];
  const texts = named.flatMap((value) =>
    typeof value === "string" && value.trim() ? [value.trim()] : [],
  );
  if (!texts.length || texts.length !== named.length) return undefined;
  return texts.flatMap((text) => {
    // GitHub's `owner:branch`; no branch name holds a colon.
    const bare = kind === "github" ? text.slice(text.indexOf(":") + 1) : text;
    return [bare, bare.replace(/^(?:refs\/)?heads\//, "")];
  });
}
