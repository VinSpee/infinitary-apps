import { type InvokeChannel, type InvokeResponse, parseInvokeRequest } from "@shared/ipc";
import type { BrowserViewer } from "../browser/browserViews";
import { callCapabilities } from "../call/calls";
import type { CoreServices } from "../coreServices";

/** What the window that started a call asks of it: its voice and state go back there alone. */
export const CALL_CHANNELS = [
  "inf:call:start",
  "inf:call:audio",
  "inf:call:card",
  "inf:call:moved",
  "inf:call:output",
  "inf:call:end",
] as const satisfies readonly InvokeChannel[];

export type CallChannel = (typeof CALL_CHANNELS)[number];

export function isCallChannel(channel: string): channel is CallChannel {
  return (CALL_CHANNELS as readonly string[]).includes(channel);
}

export async function answerCall(
  services: Pick<CoreServices, "calls">,
  channel: CallChannel,
  rawArgs: unknown,
  viewer: BrowserViewer,
): Promise<InvokeResponse<CallChannel>> {
  if (channel === "inf:call:start") {
    const [input] = parseInvokeRequest("inf:call:start", rawArgs);
    const hear = viewer.hear;
    if (!hear) return { started: false, reason: "failed" };
    return services.calls.start(input, {
      hear,
      onGone: (listener) => viewer.onGone(listener),
      ...callCapabilities(viewer.changes),
      phone: viewer.phone === true,
      device: viewer.device,
    });
  }
  if (channel === "inf:call:audio") {
    const [callId, pcm] = parseInvokeRequest("inf:call:audio", rawArgs);
    services.calls.audio(callId, pcm);
    return { ok: true, heardAt: Math.round(performance.now()) };
  }
  if (channel === "inf:call:card") {
    const [callId, cardId] = parseInvokeRequest("inf:call:card", rawArgs);
    services.calls.card(callId, cardId ?? undefined);
    return { ok: true };
  }
  if (channel === "inf:call:moved") {
    const [callId, moveId, moved] = parseInvokeRequest("inf:call:moved", rawArgs);
    services.calls.moved(callId, moveId, moved);
    return { ok: true };
  }
  if (channel === "inf:call:output") {
    const [callId, output] = parseInvokeRequest("inf:call:output", rawArgs);
    services.calls.output(callId, output);
    return { ok: true };
  }
  const [callId] = parseInvokeRequest("inf:call:end", rawArgs);
  services.calls.end(callId, "hung-up");
  return { ok: true };
}
