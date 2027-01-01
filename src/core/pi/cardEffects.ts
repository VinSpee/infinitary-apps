import {
  ALLOWANCE_READER_COMMAND_MAX,
  allowanceReaderCommandSchema,
  readerSheetItem,
} from "@shared/allowanceReader";
import type { AgentEffect } from "@shared/cards";
import { integrationSignIn, isIntegrationSignIn } from "@shared/integrations";
import type { PutOffUntil } from "@shared/putOff";
import { settingsPlaceRefusal } from "@shared/settingsPlaces";
import { cutText } from "@shared/textCut";
import { Type } from "typebox";
import { stringEnum } from "../session/tools";

/**
 * What a card's button does (docs/card-authoring.md, "Actions and effects"):
 * the effect and the put-off a call may declare, as each role's emit_card
 * schema serves them, and how the tool reads one into the card's own.
 */

/**
 * The effect parameter as the model passes it, for both tool runtimes:
 * a flat shape with `confirm` as a plain boolean, normalized to the wire's
 * `AgentEffect` (settle | open; the host kind is not offered).
 */
export type EffectParam =
  | { kind: "settle"; mode: "discard"; confirm?: boolean; proceed_with_open?: boolean }
  | {
      kind: "merge";
      after: "close" | "continue";
      review?: string;
      asks_first?: string;
      proceed_with_open?: boolean;
    }
  | { kind: "request_write"; ask: string }
  | {
      kind: "open";
      target: "settings" | "subscriptions" | "projects" | "browser" | "wrapped";
      sign_in?: string;
      folder?: boolean;
      reader_account?: string;
      reader_command?: string;
      section?: string;
      item?: string;
    };

/**
 * An open effect's `sign_in` as Integrations starts it: a host, a kind and
 * host (`github-enterprise:code.example.com`) or a kind that signs in by its
 * name, with GitHub's kind name sent as github.com (`integrationSignIn`).
 * Anything else would reach Integrations as an address and open a key form
 * for it, so the model hears why instead.
 */
function signInOf(signIn: string): string {
  const named = integrationSignIn(signIn.trim().toLowerCase());
  if (!isIntegrationSignIn(named))
    throw new Error(
      `sign_in "${signIn}" names no sign-in: give a host such as github.com or gitlab.example.com, a kind and host such as github-enterprise:code.example.com, or gitlab, bitbucket, github-enterprise or google.`,
    );
  return named;
}

/**
 * A crewmate's reader for an account's allowance reader sheet (docs/quota.md,
 * "Offering a reader"): the button opens Settings -> Intelligence on that
 * sheet with the command filled in, and only the captain's Save sets it.
 */
function readerFill(effect: Extract<EffectParam, { kind: "open" }>): {
  item?: string;
  readerCommand?: string;
} {
  const account = effect.reader_account?.trim();
  const command = effect.reader_command;
  if (!account && command === undefined) return {};
  if (!account || command === undefined || effect.target !== "subscriptions")
    throw new Error(
      "reader_account and reader_command go together, with target subscriptions: they open that account's allowance reader sheet filled in.",
    );
  const parsed = allowanceReaderCommandSchema.safeParse(command);
  if (!parsed.success)
    throw new Error(
      `reader_command must be one command line of at most ${ALLOWANCE_READER_COMMAND_MAX} characters.`,
    );
  return { item: readerSheetItem(account), readerCommand: parsed.data };
}

/**
 * The Settings row a button opens (docs/card-authoring.md, "Actions and
 * effects"): a section and one row there, from the shared list of places,
 * so the model hears which names pass rather than a button that opens
 * Settings somewhere else.
 */
function settingsPlace(effect: Extract<EffectParam, { kind: "open" }>): {
  section?: string;
  item?: string;
} {
  const section = effect.section?.trim();
  const item = effect.item?.trim();
  if (!section && !item) return {};
  if (!section || effect.target !== "settings")
    throw new Error(
      "section and item go with target settings: section names the Settings section, and item one row there.",
    );
  const refusal = settingsPlaceRefusal(section, item);
  if (refusal) throw new Error(refusal);
  return { section, ...(item ? { item } : {}) };
}

export function agentEffect(effect: EffectParam): AgentEffect {
  if (effect.kind === "open") {
    if (effect.folder && effect.target !== "projects")
      throw new Error("folder true goes with target projects: it makes a Choose folder button.");
    return {
      kind: "open",
      target: effect.target,
      ...(effect.sign_in ? { signIn: signInOf(effect.sign_in) } : {}),
      ...(effect.folder ? { folder: true as const } : {}),
      ...readerFill(effect),
      ...settingsPlace(effect),
    };
  }
  if (effect.kind === "merge") {
    return {
      kind: "merge",
      after: effect.after,
      ...(effect.review ? { review: effect.review } : {}),
      ...(effect.asks_first?.trim() ? { asksFirst: cutText(effect.asks_first.trim(), 400) } : {}),
      ...(effect.proceed_with_open ? { proceedWithOpen: true } : {}),
    };
  }
  if (effect.kind === "request_write") {
    return { kind: "request_write", ask: effect.ask };
  }
  return {
    kind: "settle",
    mode: effect.mode,
    ...(effect.confirm ? { confirm: true } : {}),
    ...(effect.proceed_with_open ? { proceedWithOpen: true } : {}),
  };
}

/**
 * A put-off as the model passes it ("Not until…", INF-3846 piece 3): flat,
 * a task key for a close, an ISO time for a date, and an integration, its
 * event and filter for an event, as an Automation event rule names them.
 * The home resolves the key to its task and refuses an unknown task, a time
 * already past or an event nothing connected tells (`CardEmits`), so a time
 * that does not parse stays unparsed here.
 */
export type UntilParam = {
  kind: "close" | "date" | "event" | "word";
  task?: string;
  at?: string;
  integration?: string;
  event?: string;
  filter?: Record<string, string>;
  backlog?: boolean;
};

export function putOffUntil(until: UntilParam): PutOffUntil {
  if (until.kind === "close") return { kind: "close", task: until.task?.trim() ?? "" };
  if (until.kind === "date") return { kind: "date", at: Date.parse(until.at ?? "") };
  if (until.kind === "event")
    return {
      kind: "event",
      integration: until.integration?.trim() ?? "",
      event: until.event?.trim() ?? "",
      ...(until.filter ? { filter: until.filter } : {}),
    };
  return { kind: "word", ...(until.backlog ? { backlog: true as const } : {}) };
}
export const settleEffectParam = Type.Object({
  kind: Type.Literal("settle"),
  mode: stringEnum(["discard"]),
  confirm: Type.Optional(Type.Boolean()),
  proceed_with_open: Type.Optional(Type.Boolean()),
});

/**
 * The one merge effect (INF-2744): the merge card of any of the task's pull
 * requests. Its words ride the actions parameter, so a Claude crewmate reads them.
 */
export const mergeEffectParam = Type.Object({
  kind: Type.Literal("merge"),
  after: stringEnum(["close", "continue"]),
  review: Type.Optional(Type.String()),
  asks_first: Type.Optional(Type.String()),
  proceed_with_open: Type.Optional(Type.Boolean()),
});

/** A crewmate's ask to send a write it kept (FI3-1571 piece 4); no Firstmate schema carries it. */
export const requestWriteEffectParam = Type.Object({
  kind: Type.Literal("request_write"),
  ask: Type.String(),
});

const settingsPlaceParams = {
  section: Type.Optional(Type.String()),
  item: Type.Optional(Type.String()),
};
const openEffectParam = Type.Object({
  kind: Type.Literal("open"),
  target: stringEnum(["settings", "subscriptions", "projects"]),
  sign_in: Type.Optional(Type.String()),
  ...settingsPlaceParams,
});

/**
 * A crewmate's open effect: the same, and the reader it wrote for an
 * account's allowance reader sheet (`readerFill`).
 */
const readerFillParams = {
  reader_account: Type.Optional(Type.String()),
  reader_command: Type.Optional(Type.String()),
};
export const crewOpenEffectParam = Type.Object({
  ...openEffectParam.properties,
  ...readerFillParams,
});

/**
 * The Firstmate's open effect: the same, `folder` on `projects` for a
 * Choose folder button (docs/fleet.md, "A folder that is not there"), and
 * `wrapped` for Open Wrapped (docs/usage.md, "The December door"). Its words
 * ride the actions parameter.
 */
export const firstmateOpenEffectParam = Type.Object({
  ...openEffectParam.properties,
  target: stringEnum(["settings", "subscriptions", "projects", "wrapped"]),
  folder: Type.Optional(Type.Boolean()),
});

/**
 * The open effect a crewmate whose task has its own browser may also
 * declare: its browser's view, with the captain in control, on a card that
 * asks for his help (`browser_handoff`).
 */
export const browserOpenEffectParam = Type.Object({
  kind: Type.Literal("open"),
  target: stringEnum(["settings", "subscriptions", "projects", "browser"]),
  sign_in: Type.Optional(Type.String()),
  ...settingsPlaceParams,
  ...readerFillParams,
});

/**
 * A put-off choice's end. Its fields ride the actions parameter
 * (`CARD_PARAMS.actions`) and `putOffUntil` reads each with a default, so
 * the served schema names only `kind`.
 */
export const untilParamSchema = {
  type: "object",
  required: ["kind"],
  properties: { kind: { type: "string", enum: ["close", "date", "event", "word"] } },
  additionalProperties: true,
};
export const untilParam = Type.Unsafe<UntilParam>(untilParamSchema);
