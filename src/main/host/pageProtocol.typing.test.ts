import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * Typing at a field's cursor (docs/task-browser.md, "Typing at the cursor";
 * issue #2335, part 1): the key events sent for each character, and what ends
 * the typing early. The engine is a stand-in that writes down each key and
 * answers what the page's guard would; the guard itself is read in a real
 * page (tests/browser/page-typing.test.ts).
 */

type Standing = { landed: boolean; stops?: "focus" | "password" };

/** A page with one field, numbered 7; `standing` is its guard's word before the first key and after each half of one. */
function field(standing: (asked: number) => Standing | Error) {
  const keys: Record<string, unknown>[] = [];
  let asked = 0;
  const page = {
    alive: () => true,
    sendTo: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "Input.dispatchKeyEvent") keys.push(params);
      if (method === "DOM.resolveNode") return { object: { objectId: "field" } };
      if (method !== "Runtime.callFunctionOn") return {};
      if (params.objectId === "field") return { result: { objectId: "guard" } };
      if (!String(params.functionDeclaration).includes("next")) return { result: {} };
      const value = standing(asked);
      asked += 1;
      if (value instanceof Error) throw value;
      return { result: { value } };
    },
  } as unknown as ProtocolPage;
  const state = protocolState(page, { width: 1280, height: 800 });
  return { keys, type: protocolCommands(page, state).typeKeys };
}

describe("typing at a field's cursor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("presses and lets go of the key each character is on, in order", async () => {
    const { keys, type } = field(() => ({ landed: true }));
    expect(await type(7, "@a.É", 1_000)).toEqual({ typed: 4 });
    const at = { key: "@", code: "Digit2", windowsVirtualKeyCode: 50, modifiers: 8 };
    const a = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 };
    const dot = { key: ".", code: "Period", windowsVirtualKeyCode: 190 };
    const accented = { key: "É", code: "", windowsVirtualKeyCode: 0 };
    expect(keys).toEqual([
      { ...at, type: "keyDown", text: "@" },
      { ...at, type: "keyUp" },
      { ...a, type: "keyDown", text: "a" },
      { ...a, type: "keyUp" },
      { ...dot, type: "keyDown", text: "." },
      { ...dot, type: "keyUp" },
      { ...accented, type: "keyDown", text: "É" },
      { ...accented, type: "keyUp" },
    ]);
  });

  it.for([
    // The field took "b", then lost the cursor before the key up.
    ["lost the cursor after its key down", { landed: true, stops: "focus" }, 2, "focus"],
    // "b" came after the field lost the cursor, so it did nothing.
    ["lost the cursor before its key down", { landed: false, stops: "focus" }, 1, "focus"],
    ["lost the cursor and got it back", { landed: false }, 1, "focus"],
    ["became a password field", { landed: true, stops: "password" }, 2, "password"],
    ["went with its page", new Error("Cannot find context with specified id"), 1, "focus"],
  ] as const)("sends no key up and no key once the field %s", async ([, after, typed, stopped]) => {
    const { keys, type } = field((asked) => (asked < 3 ? { landed: true } : after));
    expect(await type(7, "abcd", 1_000)).toEqual({ typed, stopped });
    expect(keys.map((key) => `${key.key} ${key.type}`)).toEqual([
      "a keyDown",
      "a keyUp",
      "b keyDown",
    ]);
  });

  it("sends no key once the field lost the cursor after a key up", async () => {
    // A key up never counts: the guard's word after it says only whether to stop.
    const { keys, type } = field((asked) =>
      asked < 4 ? { landed: true } : { landed: false, stops: "focus" },
    );
    expect(await type(7, "abcd", 1_000)).toEqual({ typed: 2, stopped: "focus" });
    expect(keys.map((key) => key.key)).toEqual(["a", "a", "b", "b"]);
  });

  it("starts no new key past its time, and still lets go of the last one", async () => {
    const { keys, type } = field(() => {
      vi.advanceTimersByTime(300);
      return { landed: true };
    });
    // The page answers once before the first key and twice for each character: the second goes down at 900 ms and up at 1,200 ms.
    expect(await type(7, "abcdef", 1_000)).toEqual({ typed: 2, stopped: "time" });
    expect(keys).toHaveLength(4);
  });
});
