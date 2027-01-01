import { type BrowserKey, type HostTyped, type KeyStroke, strokeOf } from "../../core/browser/keys";
import type { ProtocolSend } from "./wheelScroll";

/**
 * Typing at a field's own cursor with real keys (docs/task-browser.md,
 * "Typing at the cursor"). A key goes wherever the page's focus is when it
 * arrives, and a page may move the focus at any moment, so a guard inside
 * the field's own document answers for each key as it arrives: one that
 * would land elsewhere in that document does nothing. A space on a focused
 * Pay button would press it. The guard hears no key of another document, such
 * as a frame's, so a key up is sent only once its key down reached the field:
 * when the page moves the focus there, a key down or a key up can still land
 * there on its own, and never the two that press a button.
 */

/** Shift, in the protocol's bit field of the modifier keys held. */
const SHIFT = 8;

/**
 * How long the page may take to draw the two frames before the first key. A
 * hidden page on Linux X11 or Windows draws about once a second.
 */
const DRAWN_WAIT_MS = 5_000;

export const KEYS: Record<BrowserKey, KeyStroke> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
};

/** One half of a key, as the page's key event. */
type KeyInput = Record<string, unknown>;

/** One key down and one key up, as the page's key events. */
export function keyInputs({
  key,
  code,
  keyCode,
  shift,
  text,
}: KeyStroke): [down: KeyInput, up: KeyInput] {
  const base = {
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    ...(shift ? { modifiers: SHIFT } : {}),
  };
  return [
    { ...base, type: text ? "keyDown" : "rawKeyDown", ...(text ? { text } : {}) },
    { ...base, type: "keyUp" },
  ];
}

// i18n-exempt: code the page runs
const IS_PASSWORD = `function () { return this.type === "password"; }`;

/**
 * Two frames, by when a page that selects the field's text once it has the
 * focus has done so. They are the frames of the field's own document, which
 * may be a frame inside the one `pageDrawn` (./pageProtocol.ts) asks.
 */
// i18n-exempt: code the page runs
const DRAWN = `function () {
  const view = this.ownerDocument.defaultView;
  return new Promise((done) =>
    view.requestAnimationFrame(() => view.requestAnimationFrame(() => done(true))));
}`;

/**
 * Puts the cursor after what the page selected, so the first key adds to the
 * field rather than replacing it, then guards the document's keys until
 * `end`: each of the browser's key events there that is not the field's own is
 * cancelled before the control it was meant for hears it. `next` says why the
 * next key must wait, if it must, and whether a character has reached the field
 * since it was last asked: by its key press, which the field does not get when
 * the page moves the focus as it hears the key down, or by a key down the page
 * answers itself, which it cancels and no key press follows.
 * At the window an event names the outermost element that holds the field's
 * shadow root, so the field's own root says which of its elements has the
 * focus.
 */
// i18n-exempt: code the page runs
const GUARD = `function () {
  const field = this;
  const page = field.ownerDocument;
  const view = page.defaultView;
  const root = field.getRootNode();
  let outer = field;
  // A document's own 'host' is the page's form, image or frame of that name.
  for (let up = root; up instanceof ShadowRoot; up = outer.getRootNode()) outer = up.host;
  const stops = () => {
    if (field.type === "password") return "password";
    if (root.activeElement !== field || !page.hasFocus()) return "focus";
  };
  const selection = view.getSelection();
  if (!stops() && selection.type === "Range") selection.modify("move", "forward", "character");
  let down;
  let pressed = false;
  const guard = (event) => {
    if (!event.isTrusted) return;
    const lands = event.target === outer && !stops();
    if (event.type === "keydown") down = lands ? event : undefined;
    if (event.type === "keypress") pressed = lands;
    if (lands) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const kinds = ["keydown", "keypress", "keyup"];
  for (const kind of kinds) view.addEventListener(kind, guard, true);
  return {
    next: () => {
      const landed = pressed || down?.defaultPrevented === true;
      down = undefined;
      pressed = false;
      return { landed, stops: stops() };
    },
    end: () => {
      for (const kind of kinds) view.removeEventListener(kind, guard, true);
    },
  };
}`;

type Standing = { landed: boolean; stops?: "focus" | "password" };

export async function typeKeys(
  page: {
    /** Asks the session the field's document is in. */
    sendTo: ProtocolSend;
    /** Sends one half of a key to whatever has the page's focus. */
    strike: (half: KeyInput) => Promise<void>;
    alive: () => boolean;
  },
  field: { node: number; objectId: string | undefined },
  text: string,
  until: number,
): Promise<HostTyped> {
  const run = <T>(objectId: string | undefined, functionDeclaration: string, how: object) =>
    page
      .sendTo<{ result?: T }>("Runtime.callFunctionOn", { objectId, functionDeclaration, ...how })
      .then((answer) => answer.result);
  const ask = async <T>(objectId: string | undefined, code: string): Promise<T | undefined> =>
    (await run<{ value?: T }>(objectId, code, { returnByValue: true }))?.value;

  if ((await ask<boolean>(field.objectId, IS_PASSWORD)) === true) {
    return { typed: 0, stopped: "password" };
  }
  await page.sendTo("DOM.focus", { backendNodeId: field.node });
  let waited: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    run(field.objectId, DRAWN, { awaitPromise: true }).catch(() => undefined),
    new Promise((resolve) => {
      waited = setTimeout(resolve, Math.min(DRAWN_WAIT_MS, until - Date.now()));
    }),
  ]);
  clearTimeout(waited);
  const guard = (await run<{ objectId?: string }>(field.objectId, GUARD, {}))?.objectId;
  // A page that moved on took the field and its guard with it: asking then
  // fails. One that a key closed cannot be asked, and that key reached it.
  const look = async (): Promise<Standing | undefined> =>
    page.alive()
      ? // i18n-exempt: code the page runs
        ask<Standing>(guard, "function () { return this.next(); }").catch(() => undefined)
      : { landed: true, stops: "focus" };
  try {
    const characters = Array.from(text);
    let standing = await look();
    for (const [typed, character] of characters.entries()) {
      if (Date.now() > until) return { typed, stopped: "time" };
      if (!standing || standing.stops) return { typed, stopped: standing?.stops ?? "focus" };
      const [down, up] = keyInputs(strokeOf(character));
      await page.strike(down);
      standing = await look();
      if (!standing?.landed) return { typed, stopped: standing?.stops ?? "focus" };
      // This character counts, and the top of the loop ends the typing.
      if (standing.stops) continue;
      await page.strike(up);
      standing = await look();
    }
    return { typed: characters.length };
  } finally {
    // i18n-exempt: code the page runs
    await ask(guard, "function () { this.end(); }").catch(() => undefined);
  }
}
