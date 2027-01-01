import { isCustomApiProvider } from "@shared/customApi";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { providerServesRole } from "@shared/providers";
import type { CoreServices } from "../coreServices";
import type { CoreEventSink } from "../events";

type ModelHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | `inf:settings:firstmate-model:${string}`
    | `inf:settings:firstmate-account:${string}`
    | `inf:settings:local-orchestrator:${string}`
    | "inf:models:available"
    | "inf:models:slots"
    | "inf:models:slots:set"
    | "inf:models:slots:reset"
    | "inf:models:speed:set"
    | "inf:models:reasoning:set"
    | "inf:models:reasoning:persistent:set"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * The model and account the first mate runs on, and the models the crew may run on
 * (docs/model-lists.md). The core dispatcher validates requests and authority before these calls.
 */
export function modelHandlers(services: CoreServices, emit: CoreEventSink): ModelHandlers {
  return {
    "inf:settings:firstmate-model:get": () => services.settings.getFirstmateModel(),

    "inf:settings:firstmate-model:set": async (model) => {
      // The same gate the account setter reads: a model the Firstmate
      // cannot run on - a provider without the role, or one whose every
      // account is out of the seat's reach - is refused with the reason,
      // never pinned for the next attach to fail on.
      if (
        model !== null &&
        !(isCustomApiProvider(model.provider)
          ? services.vault
              .list(model.provider)
              .some(
                (account) => account.enabled && services.vault.customChecked(account.id, model.id),
              )
          : services.flagship.servesFirstmate(model.provider))
      ) {
        const account = services.vault.list(model.provider)[0];
        const name = services.flagship.providerNameOf(model.provider);
        throw new Error(
          account
            ? (services.flagship.ineligibilityReason(account.id) ??
                `${name} cannot run your first mate.`)
            : providerServesRole(model.provider, "firstmate")
              ? `${name} is not connected.`
              : `${name} cannot run your first mate.`,
        );
      }
      // Choosing a checked custom model is the explicit seat placement. Its
      // generated provider belongs to exactly one account, never a fallback.
      if (model && isCustomApiProvider(model.provider)) {
        const account = services.vault.list(model.provider)[0];
        if (account) services.settings.setFirstmateAccount(account.id);
      }
      await services.firstmate.applyModelSetting(model);
      services.firstRun.reconcile();
      emit("inf:models:changed", { ok: true });
      return services.settings.getFirstmateModel();
    },

    "inf:settings:local-orchestrator:get": () => services.localOrchestrator.view(),

    "inf:settings:local-orchestrator:set": async (setting) => {
      const view = await services.localOrchestrator.set(setting);
      // The seat is a model that can answer, so the first-run gate follows it.
      services.firstRun.reconcile();
      return view;
    },

    // What a picker may offer: the listed pool (docs/model-lists.md) plus the
    // user's own models.json providers. Everything else served stays
    // reachable by name through the slot view's `byName`.
    "inf:models:available": () => services.slots.listedOf(services.availableModels()),

    "inf:models:slots": () => services.slots.view(),

    "inf:models:slots:set": (key, slot, on) => {
      const separator = key.indexOf("/");
      const provider = key.slice(0, separator);
      const modelId = key.slice(separator + 1);
      const checkedThere = services.deviceSignIns
        .view()
        .some((device) =>
          (device.signIns?.custom ?? []).some(
            (view) =>
              view.enabled &&
              device.signIns?.accounts.some(
                (account) => account.id === view.accountId && account.providerId === provider,
              ) &&
              view.models.some((model) => model.id === modelId && model.checked),
          ),
        );
      if (
        on &&
        isCustomApiProvider(provider) &&
        !checkedThere &&
        !services.vault
          .list(provider)
          .some((account) => account.enabled && services.vault.customChecked(account.id, modelId))
      )
        throw new Error("Check and enable this custom model before assigning it to crew.");
      services.slots.setSlotMembership(key, slot, on);
      emit("inf:models:changed", { ok: true });
      return services.slots.view();
    },

    "inf:models:speed:set": (key, speed) => {
      services.slots.setSpeed(key, speed);
      emit("inf:models:changed", { ok: true });
      return services.slots.view();
    },

    "inf:models:reasoning:set": (key, slot, level) => {
      services.slots.setReasoning(key, slot, level);
      emit("inf:models:changed", { ok: true });
      return services.slots.view();
    },
    "inf:models:reasoning:persistent:set": (key, slot) => {
      services.slots.setReasoning(key, slot, "persistent");
      emit("inf:models:changed", { ok: true });
      return services.slots.view();
    },

    "inf:models:slots:reset": (...args) => {
      services.slots.reset(args[0]);
      emit("inf:models:changed", { ok: true });
      return services.slots.view();
    },

    "inf:settings:firstmate-account:get": () => services.settings.getFirstmateAccount(),

    "inf:settings:firstmate-account:set": async (accountId) => {
      // Eligibility is enforced here too, not only at derivation: an
      // explicit pin is the one path a caller could otherwise use to bind
      // the orchestrator to an account its seat cannot stand on.
      if (accountId !== null && !services.flagship.isEligible(accountId)) {
        throw new Error(
          services.flagship.ineligibilityReason(accountId) ??
            "That account cannot run your first mate.",
        );
      }
      // The seat stands on an account of its model's provider; any other
      // would be replaced at the next bind, so it is refused in words that
      // point at the model instead.
      const model = services.settings.getFirstmateModel();
      const provider = accountId === null ? undefined : services.flagship.providerOf(accountId);
      if (
        accountId !== null &&
        model &&
        providerServesRole(model.provider, "firstmate") &&
        provider !== model.provider
      ) {
        const name = services.flagship.providerNameOf(provider ?? "");
        throw new Error(
          `${services.flagship.labelOf(accountId) ?? "That account"} is a ${name} account, and your first mate answers with ${services.flagship.providerNameOf(model.provider)}. Choose a ${name} model for your first mate first.`,
        );
      }
      const from = services.settings.getFirstmateAccount();
      services.settings.setFirstmateAccount(accountId);
      // An explicit pin is a policy rebind: applied now if idle, else at the
      // next idle boundary.
      await services.firstmate.applyAccountSetting(from);
      // An open Intelligence tab shows the pick, whoever made it.
      emit("inf:models:changed", { ok: true });
      return services.settings.getFirstmateAccount();
    },
  };
}
