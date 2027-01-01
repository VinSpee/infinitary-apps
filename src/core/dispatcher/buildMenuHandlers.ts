import type { InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";

type BuildMenuHandlers = {
  "inf:cards:build-menu": (
    ...args: InvokeRequest<"inf:cards:build-menu">
  ) => Promise<InvokeResponse<"inf:cards:build-menu">>;
  "inf:cards:build-waits": (
    ...args: InvokeRequest<"inf:cards:build-waits">
  ) => InvokeResponse<"inf:cards:build-waits">;
};

/** The settings menu beside a plan's approval, and the waits its Computer row fills in on their own. */
export function buildMenuHandlers(services: CoreServices): BuildMenuHandlers {
  const menus = () => services.supervisor.cardActions.buildMenus;
  const home = () => services.devices.names.own() ?? services.ownComputerName;
  return {
    "inf:cards:build-menu": (cardId, actionId, computer) =>
      menus().read(cardId, actionId, computer, home()),
    "inf:cards:build-waits": (cardId, actionId) => menus().waits(cardId, actionId, home()),
  };
}
