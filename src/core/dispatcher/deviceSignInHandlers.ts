import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import type { accountHandlers } from "./accountHandlers";
import type { SignInActionHandlers } from "./signInActions";
import type { SignInPrompts } from "./signInPrompts";

type DeviceSignInHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | "inf:devices:sign-ins"
    | "inf:devices:sign-in"
    | `inf:devices:sign-in:${string}`
    | "inf:devices:sign-out"
    | `inf:devices:forge-${string}`
    | `inf:devices:custom:${string}`
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

export function deviceSignInHandlers(
  services: Pick<CoreServices, "deviceSignIns">,
  {
    accounts,
    signInActions,
    prompts,
  }: {
    accounts: ReturnType<typeof accountHandlers>;
    signInActions: SignInActionHandlers;
    prompts: SignInPrompts;
  },
): DeviceSignInHandlers {
  return {
    // A computer that runs work signing in to its own subscriptions
    // (docs/helper.md, "Its own sign-ins"). The 18 action channels below are
    // aliases of the unified `inf:accounts:*`, `inf:forges:*` and `inf:auth:*`
    // handlers until the next major removes them (`computer-sign-in-channels`).
    "inf:devices:sign-ins": () => services.deviceSignIns.read(),
    "inf:devices:sign-in": (deviceId, providerId, type, accountId) =>
      accountId
        ? services.deviceSignIns.start(deviceId, providerId, type, accountId)
        : (signInActions["inf:accounts:add"](providerId, type, { deviceId }) as Promise<{
            signInId: string;
          }>),
    "inf:devices:sign-in:answer": (signInId, promptId, value) =>
      prompts.reply(promptId, value, signInId),
    "inf:devices:sign-in:cancel": (signInId) => prompts.cancel(signInId),
    "inf:devices:sign-out": (deviceId, accountId) =>
      accounts["inf:accounts:remove"](accountId, deviceId),
    "inf:devices:forge-sign-in": (deviceId, host) =>
      signInActions["inf:forges:sign-in"](host, deviceId) as Promise<{ signInId: string }>,
    "inf:devices:forge-sign-in-cli": (deviceId, host) =>
      signInActions["inf:forges:sign-in-cli"](host, deviceId),
    "inf:devices:forge-sign-in-key": (deviceId, input) =>
      signInActions["inf:forges:sign-in-key"](input, deviceId),
    "inf:devices:forge-sign-in-browser": (deviceId, input) =>
      signInActions["inf:forges:sign-in-browser"](input, deviceId) as Promise<{
        signInId: string;
      }>,
    "inf:devices:forge-sign-out": async (deviceId, host) => {
      await signInActions["inf:forges:sign-out"](host, deviceId);
      return { ok: true as const };
    },
    "inf:devices:custom:address": (deviceId, baseUrl) =>
      signInActions["inf:accounts:custom:address"](baseUrl, deviceId),
    "inf:devices:custom:profiles": (deviceId) =>
      signInActions["inf:accounts:custom:profiles"](deviceId),
    "inf:devices:custom:review": (deviceId, baseUrl, mode, pem) =>
      signInActions["inf:accounts:custom:review"](baseUrl, mode, pem, deviceId),
    "inf:devices:custom:connect": (deviceId, input) =>
      signInActions["inf:accounts:custom:connect"](input, deviceId),
    "inf:devices:custom:check": (deviceId, draftId, modelId) =>
      signInActions["inf:accounts:custom:check"](draftId, modelId, deviceId),
    "inf:devices:custom:discover": (deviceId, draftId) =>
      signInActions["inf:accounts:custom:discover"](draftId, deviceId),
    "inf:devices:custom:cancel": (deviceId, draftId) =>
      signInActions["inf:accounts:custom:cancel"](draftId, deviceId),
    "inf:devices:custom:save": (deviceId, draftId, paused) =>
      signInActions["inf:accounts:custom:save"](draftId, paused, deviceId),
    "inf:devices:custom:recheck": (deviceId, accountId) =>
      signInActions["inf:accounts:custom:recheck"](accountId, deviceId),
  };
}
