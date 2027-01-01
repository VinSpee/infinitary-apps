import type { KnowledgeRefs } from "@shared/knowledge";
import { expect, onTestFinished, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A standing direction's id on a phone's card is a link whose tap shows its words (the captain: "unify them to just
 * render the direction as a link"; docs/knowledge.md, "Directions a card names"). The phone's own card page
 * (`cardHost.ts`) asks the computer which of the body's ids it knows, links those, and hands native code the words with
 * the link's place on a press alone: the body's own script, which posts the bridge's messages itself, gets nothing
 * shown with no press. The page runs as the phone's web view holds it, beside a stand-in for the phone's native code and computer.
 */

const HARBOR: KnowledgeRefs = {
  state: "ready",
  refs: [],
  directions: [
    {
      asked: { id: "d:d-harbor1" },
      id: "d-harbor1",
      scope: "everywhere",
      scopeName: "Everywhere",
      authority: "instruction",
      revision: 1,
      text: "Ask me before a Harbor release.\nA fix may go out first.",
      revised: false,
      retired: false,
    },
  ],
};

/** The phone's answer to the page's ask for its scripts' hashes, as CardBody.kt and CardWebView.swift give it. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const linked = () =>
  commands.evaluateInFrame(
    { title: "Card body" },
    (() =>
      [...document.querySelectorAll("a[data-inf-direction]")].map((link) =>
        link.getAttribute("aria-label"),
      )).toString(),
  );

test("the phone's card page links the directions the computer knows, and shows one's words only on a press", async () => {
  const asked: { type: string; [field: string]: unknown }[] = [];
  let refuses = false;
  let heard = false;
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const ask = message as { type: string; scripts?: string[]; channel?: string };
          asked.push(ask);
          if (ask.type === "hash") return Promise.all((ask.scripts ?? []).map(scriptHash));
          if (ask.type === "press") return heard;
          if (ask.channel !== "inf:knowledge:refs") return null;
          if (refuses) throw new Error("Not a request this computer answers.");
          return HARBOR;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  // Once its link is there, so the page holds the words, the body's script posts the message a press posts, with no press.
  // It names the document as the bridge does, without which the page drops it before it asks about a press.
  const forged = `<script>let born, sent;
  function forge() {
    if (sent || !born || !document.querySelector("a[data-inf-direction]")) return;
    sent = true;
    parent.postMessage({ fm: 2, type: "entry", document: born, gesture: "open", id: "d:d-harbor1", box: { top: 1, right: 2, bottom: 3, left: 1 } }, "*");
  }
  addEventListener("message", function (event) { if (event.data.type === "initialize") { born = event.data.document; forge(); } });
  new MutationObserver(forge).observe(document, { subtree: true, childList: true });</script>`;
  let opens = 0;
  // Added after the page's own listener, so a message counted here was already handled there.
  window.addEventListener("message", ({ data }) => {
    if (data?.type === "entry" && data.gesture === "open" && data.document) opens += 1;
  });
  const mount = (directions: boolean) =>
    window.phoneCard.mount({
      body: `<p>Waits for you under d:d-harbor1, and d:d-zzzzzz names nothing. Read:d-harbor1 is a word.</p>${forged}`,
      theme: "dark",
      fill: [],
      readOnly: false,
      actions: [],
      width: "wide",
      privateSites: [],
      ...(directions ? { directions } : {}),
    });
  const shown = () => asked.filter(({ type }) => type === "direction");
  void mount(true);
  // Read before anything else in the frame: a read by the test runner counts as a press there.
  await expect.poll(() => opens).toBe(1);
  expect(shown()).toEqual([]);
  await expect.poll(linked).toEqual(["Direction d:d-harbor1"]);
  expect(asked.filter(({ type }) => type === "ask")).toEqual([
    expect.objectContaining({
      channel: "inf:knowledge:refs",
      args: [{ ids: [], directions: [{ id: "d:d-harbor1" }, { id: "d:d-zzzzzz" }] }],
    }),
  ]);

  await commands.clickInFrame("Card body", "a[data-inf-direction]", { x: 0.5, y: 0.5 });
  await expect.poll(shown).toEqual([
    {
      type: "direction",
      direction: {
        id: "d:d-harbor1",
        facts: "Everywhere\u2003Instruction\u2003Revision 1",
        text: "Ask me before a Harbor release.\nA fix may go out first.",
      },
      box: {
        top: expect.any(Number),
        right: expect.any(Number),
        bottom: expect.any(Number),
        left: expect.any(Number),
      },
    },
  ]);

  // Section: WebKit drops the page's activation as a call from native code ends, so a press made while the watchdog's
  // ping ran left Return on a link doing nothing on an iPhone. The press native code heard still shows the words.
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive: false },
  });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "userActivation"));
  const presses = () => asked.filter(({ type }) => type === "press").length;
  const before = presses();
  await commands.clickInFrame("Card body", "a[data-inf-direction]", { x: 0.5, y: 0.5 });
  await expect.poll(presses).toBe(before + 1);
  heard = true;
  await commands.clickInFrame("Card body", "a[data-inf-direction]", { x: 0.5, y: 0.5 });
  await expect.poll(presses).toBe(before + 2);
  await expect.poll(() => shown().length).toBeGreaterThan(1);
  expect(shown()).toHaveLength(2);

  // Section: a computer from before directions were answered refuses the read, and the ids stay text.
  refuses = true;
  void mount(true);
  await expect.poll(() => asked.filter(({ type }) => type === "ask").length).toBe(2);
  await expect.poll(linked).toEqual([]);

  // Section: a strip or a cover, which follows none, asks for nothing.
  refuses = false;
  void mount(false);
  await expect.poll(linked).toEqual([]);
  expect(asked.filter(({ type }) => type === "ask")).toHaveLength(2);
});
