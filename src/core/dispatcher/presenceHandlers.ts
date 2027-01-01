import * as m from "@shared/i18n/messages.generated";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { OWN_WINDOW_WORDS } from "@shared/ownWindow";
import type { CoreServices } from "../coreServices";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import { type OwnWindow, START_AT_LOGIN_ANSWER_MS } from "../ownWindow";
import { readStartAtLogin, recordStartAtLogin } from "../storage/startAtLoginRecord";

type PresenceHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:home-login:${string}` | `inf:presence:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** Reads whether the app starts at login, or sets it first, and answers what the system then keeps. */
export type StartAtLogin = (set?: boolean) => Promise<boolean>;

export function createStartAtLogin(
  services: Pick<CoreServices, "paths">,
  host: Pick<HostCapabilities, "presence">,
  ownWindow: OwnWindow | undefined,
): StartAtLogin {
  // A command's own entry wins even when a window is beside it. Only a
  // run without a service manager needs that window's native login item.
  return async (set) => {
    const entry = host.presence.commandLogin;
    if (entry) {
      if (set !== undefined && set !== entry.get()) await entry.set(set);
      return entry.get();
    }
    if (!ownWindow) {
      if (set !== undefined) host.presence.setStartAtLogin(set);
      return host.presence.getStartAtLogin();
    }
    if (ownWindow.open())
      return (
        await ownWindow.ask(
          { kind: "start-at-login", ...(set === undefined ? {} : { set }) },
          { ms: START_AT_LOGIN_ANSWER_MS, words: m.settingsStartAtLoginUnanswered() },
        )
      ).enabled;
    const remembered = readStartAtLogin(services.paths.userData) ?? false;
    if (set !== undefined && set !== remembered) throw new Error(OWN_WINDOW_WORDS.noWindowForLogin);
    return remembered;
  };
}

/** Start at login and Show in Dock, as Settings reads and changes them. */
export function presenceHandlers(
  services: Pick<CoreServices, "paths" | "settings">,
  host: Pick<HostCapabilities, "app" | "presence">,
  startAtLogin: StartAtLogin,
  emit: CoreEventSink,
): PresenceHandlers {
  return {
    "inf:home-login:get": async () => ({
      startAtLogin: await startAtLogin(),
      platform: host.app.platform,
    }),
    "inf:home-login:set": async (enabled) => {
      const actual = await startAtLogin(enabled);
      recordStartAtLogin(services.paths.userData, actual);
      return { startAtLogin: actual, platform: host.app.platform };
    },
    "inf:presence:get": async () => ({
      startAtLogin: await startAtLogin(),
      showInDock: services.settings.getShowInDock(),
    }),
    "inf:presence:set": async (settings) => {
      const startsAtLogin = await startAtLogin(settings.startAtLogin);
      recordStartAtLogin(services.paths.userData, startsAtLogin);
      services.settings.setShowInDock(settings.showInDock);
      host.presence.setShowInDock(settings.showInDock);
      // The first mate keeps Show in Dock; a window in another program applies it to itself.
      emit("inf:presence:dock", { showInDock: settings.showInDock });
      return { startAtLogin: startsAtLogin, showInDock: services.settings.getShowInDock() };
    },
  };
}
