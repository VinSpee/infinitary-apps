import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type TailscaleCommandAnswer,
  type TailscaleCommandAsk,
  type TailscaleStatus,
  tailscaleCommandSchema,
} from "@shared/tailscale";
import { readBody } from "../connection/requestBody";
import type { CoreDispatch } from "../dispatcher";
import type { ShellGroups } from "../placed/shellGroups";
import { type CallerCheck, callerRefusalOf } from "./commandDoor";

/** The command as a person types it, which its refusals name. */
// i18n-exempt: the command's own words, the same in every language
export const TAILSCALE_COMMAND = "infinitary tailscale";

/**
 * What answers `infinitary tailscale` on the local door (docs/run.md,
 * "Tailscale by command"): a request the door admitted by its key asks the
 * app's own `inf:devices:tailscale` requests as the person, so the
 * organization's policy refuses it as it refuses Settings. A program the crew
 * runs is refused first, before anything of Tailscale is read, as
 * `infinitary-axi` refuses it; that command's switch in Integrations is not
 * asked, since a computer with no window has nowhere to turn it on.
 */
export function tailscaleDoor(
  core: { dispatch: CoreDispatch; services: { shellGroups?: Pick<ShellGroups, "of"> } },
  check: Omit<CallerCheck, "crewShell"> = {},
): (request: IncomingMessage, response: ServerResponse) => void {
  const groups = core.services.shellGroups;
  const callers: CallerCheck = {
    ...check,
    ...(groups ? { crewShell: (group: number) => groups.of(group) } : {}),
  };
  return (request, response) => {
    void answer(core.dispatch, callers, request).then((said) => {
      response.writeHead(200, { "content-type": "application/json", Connection: "close" });
      response.end(JSON.stringify(said));
    });
  };
}

async function answer(
  dispatch: CoreDispatch,
  callers: CallerCheck,
  request: IncomingMessage,
): Promise<TailscaleCommandAnswer> {
  const refusal = await callerRefusalOf(request, callers, TAILSCALE_COMMAND);
  if (refusal) {
    request.resume();
    return refusal;
  }
  try {
    const { ask } = tailscaleCommandSchema.parse(JSON.parse((await readBody(request)) ?? ""));
    return { status: await asked(dispatch, ask) };
  } catch (error) {
    return { refused: (error instanceof Error ? error.message : String(error)).slice(0, 2_000) };
  }
}

async function asked(dispatch: CoreDispatch, ask: TailscaleCommandAsk): Promise<TailscaleStatus> {
  const person = { kind: "captain" } as const;
  if (ask !== "off") {
    const now = await dispatch("inf:devices:tailscale:get", [], person);
    // Turning it on again starts its helper over, which would cut off whoever is connected through it,
    // or end the page someone may be signing in on.
    if (ask === "status" || now.state === "running" || now.authUrl) return now;
  }
  return dispatch("inf:devices:tailscale:set", [{ enabled: ask === "on" }], person);
}
