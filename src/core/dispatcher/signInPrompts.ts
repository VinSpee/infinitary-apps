import { randomUUID } from "node:crypto";
import type { AuthPromptView } from "@shared/providers";
import type { CoreServices } from "../coreServices";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import { isAllowedOpenExternalUrl } from "../openExternal";
import type { AuthInteractionBridge } from "../pi/piAuth";

export type SignInPrompts = ReturnType<typeof createSignInPrompts>;

/**
 * The questions a running sign-in asks the person, their answers, and its stop: one record
 * of the prompts waiting and the sign-ins running on this computer, for every request that
 * starts, answers or stops one.
 */
export function createSignInPrompts(
  services: Pick<CoreServices, "computerPort">,
  host: Pick<HostCapabilities, "openExternal">,
  emit: CoreEventSink,
) {
  /**
   * Pending login prompts: the auth bridge parks a resolver here while the
   * client collects the user's answer.
   */
  const pendingAuthPrompts = new Map<
    string,
    { resolve: (value: string) => void; reject: (error: Error) => void }
  >();

  /** Each sign-in still running, stopped together by `inf:auth:cancel`. */
  const signInsRunning = new Set<AbortController>();
  const stoppable = async <T>(work: (bridge: AuthInteractionBridge) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    signInsRunning.add(controller);
    try {
      return await work({ ...authBridge, signal: controller.signal });
    } finally {
      signInsRunning.delete(controller);
    }
  };

  // Sign-in interactions relayed to whoever is attached; secrets never cross.
  const authBridge: AuthInteractionBridge = {
    prompt: (prompt) =>
      new Promise<string>((resolve, reject) => {
        const promptId = prompt.promptId || randomUUID();
        pendingAuthPrompts.set(promptId, { resolve, reject });
        const view: AuthPromptView = { ...prompt, promptId };
        emit("inf:auth:prompt", view);
      }),
    notify: (notice) => emit("inf:auth:notice", notice),
    openExternal: async (url) => {
      // Pi's OAuth urls are provider https endpoints (Codex is
      // auth.openai.com). Loopback http is for local callback pages.
      // A silent drop used to leave Connect stuck on Connecting...
      if (!isAllowedOpenExternalUrl(url)) {
        throw new Error("Could not open the sign-in page.");
      }
      await host.openExternal(url);
    },
  };
  const flowBridge = {
    answer: (promptId: string, value: string | null) => {
      const pending = pendingAuthPrompts.get(promptId);
      if (pending) {
        pendingAuthPrompts.delete(promptId);
        if (value === null) {
          pending.reject(new Error("Sign in cancelled"));
        } else {
          pending.resolve(value);
        }
      }
      return { ok: true as const };
    },
    cancel: () => {
      for (const controller of signInsRunning) controller.abort();
      for (const [promptId, pending] of pendingAuthPrompts) {
        pendingAuthPrompts.delete(promptId);
        pending.reject(new Error("Sign in cancelled"));
      }
      return { ok: true as const };
    },
  };
  /** Answers one prompt, on the computer whose sign-in asked it. */
  const reply = async (promptId: string, value: string | null, signInId?: string) => {
    const computer = services.computerPort.forSignIn(signInId);
    if (!computer) throw new Error("That sign-in is no longer running.");
    return computer.signIns.answer(promptId, value, flowBridge, signInId);
  };
  const cancel = async (signInId?: string) => {
    const computer = services.computerPort.forSignIn(signInId);
    if (!computer) return { ok: true as const };
    return computer.signIns.cancel(flowBridge, signInId);
  };
  return { stoppable, reply, cancel };
}
