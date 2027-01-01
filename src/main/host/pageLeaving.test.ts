import type { HostPageEvents } from "@core/host";
import { expect, it, vi } from "vitest";
import { type ProtocolPage, protocolMessage, protocolState } from "./pageProtocol";

/**
 * A page's leave question is never drawn (outside issue #1925), and the
 * crewmate still reads that the page asked, as it did when the browser drew
 * it: the core hears the same dialog, already gone, and answers nothing. The
 * guard that tells of it is held by `tests/browser/page-guard-leave.test.ts`.
 */
it("tells the core of the leave question the page's guard kept from being drawn", async () => {
  const sendTo = vi.fn(async () => ({}));
  const onDialog = vi.fn<HostPageEvents["onDialog"]>(async () => ({ accept: true }));
  const page = {
    sendTo,
    events: { onDialog },
    alive: () => true,
    url: () => "https://form.example/edit",
  } as unknown as ProtocolPage;
  const state = protocolState(page, { width: 800, height: 600 });

  protocolMessage(page, state, "Runtime.bindingCalled", {
    name: state.pickerBinding,
    payload: "leaving",
  });

  expect(onDialog).toHaveBeenCalledOnce();
  const [dialog] = onDialog.mock.calls[0] ?? [];
  expect(dialog).toMatchObject({
    kind: "beforeunload",
    message: "",
    url: "https://form.example/edit",
  });
  await expect(dialog?.ended).resolves.toBeUndefined();
  expect(sendTo).not.toHaveBeenCalled();
});
