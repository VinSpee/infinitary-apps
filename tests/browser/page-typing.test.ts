import { afterEach, expect, it } from "vitest";
import { cdp } from "vitest/browser";
import { keyInputs, typeKeys } from "../../src/main/host/pageTyping";

/**
 * Typing at a field's cursor (docs/task-browser.md, "Typing at the cursor";
 * issue #2335, part 1, and the reviews of #2728), by the host's own code on a
 * real Chromium page: what the host asks runs in this page, and its keys are
 * the browser's own. A focus that moves between the host's look at the field
 * and its key, which a page's timer does only sometimes, moves here just
 * before the key is sent, so each case is the same every time.
 */

const session = cdp() as unknown as {
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>;
};

afterEach(() => {
  document.body.replaceChildren();
});

/** Types into the field, calling `before` with each character as its key down is about to be sent. */
function type(field: HTMLElement, text: string, before?: (character: string) => void) {
  const page = {
    alive: () => true,
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) => {
      if (method === "DOM.focus") field.focus();
      if (method !== "Runtime.callFunctionOn") return {} as T;
      const code = new Function(`return (${params.functionDeclaration});`)();
      const value = await code.call(params.objectId);
      return { result: { value, objectId: value } } as T;
    },
    strike: async (half: Record<string, unknown>) => {
      if (half.type !== "keyUp") before?.(String(half.key));
      await session.send("Input.dispatchKeyEvent", half);
    },
  };
  // The page's own object stands for the number the browser gives it.
  const objectId = field as unknown as string;
  return typeKeys(page, { node: 1, objectId }, text, Date.now() + 10_000);
}

function drawn(html: string) {
  document.body.innerHTML = html;
  const field = document.querySelector("input") as HTMLInputElement;
  const pay = document.querySelector("button") as HTMLButtonElement;
  let paid = 0;
  let heard = 0;
  pay?.addEventListener("click", () => {
    paid += 1;
  });
  pay?.addEventListener("keydown", () => {
    heard += 1;
  });
  return { field, pay, paid: () => paid, heard: () => heard };
}

it("does nothing with a key that comes once the focus left the field, and counts only what the field took", async () => {
  const { field, pay, paid, heard } = drawn("<input><button>Pay</button>");
  const typed = await type(field, "ab c", (key) => {
    if (key === " ") pay.focus();
  });
  expect(typed).toEqual({ typed: 2, stopped: "focus" });
  expect({ value: field.value, paid: paid(), heard: heard() }).toEqual({
    value: "ab",
    paid: 0,
    heard: 0,
  });
});

it.for([
  ["a frame", "section", "iframe"],
  ["the page around the field's frame", "iframe", "section"],
] as const)(
  "presses no button in %s when the focus moves there just before a space",
  async ([, fieldIn, payIn]) => {
    document.body.innerHTML = "<section></section><iframe></iframe>";
    const placed = (where: "section" | "iframe", html: string) => {
      const found = document.querySelector(where);
      const holder = found instanceof HTMLIFrameElement ? found.contentDocument?.body : found;
      if (!holder) throw new Error(`no ${where}`);
      holder.innerHTML = html;
      return holder.firstElementChild;
    };
    const field = placed(fieldIn, "<input>") as HTMLInputElement;
    const pay = placed(payIn, "<button>Pay</button>") as HTMLButtonElement;
    let paid = 0;
    pay.addEventListener("click", () => {
      paid += 1;
    });
    const typed = await type(field, "ab c", (key) => {
      if (key === " ") pay.focus();
    });
    expect(typed).toEqual({ typed: 2, stopped: "focus" });
    expect({ value: field.value, paid }).toEqual({ value: "ab", paid: 0 });
  },
);

it("counts no character when the page moves the focus into a frame as it hears the key down", async () => {
  const { field } = drawn("<input><iframe></iframe>");
  const inside = document.querySelector("iframe")?.contentDocument?.body;
  if (!inside) throw new Error("no frame");
  inside.innerHTML = "<input>";
  field.addEventListener("keydown", (event) => {
    if (event.key === "c") inside.querySelector("input")?.focus();
  });
  expect(await type(field, "abcd")).toEqual({ typed: 2, stopped: "focus" });
  expect(field.value).toBe("ab");
});

it("counts a character the page puts in itself as it hears the key down", async () => {
  const { field } = drawn("<input>");
  field.addEventListener("keydown", (event) => {
    if (event.key !== "b") return;
    event.preventDefault();
    field.value += "B";
  });
  expect(await type(field, "abc")).toEqual({ typed: 3 });
  expect(field.value).toBe("aBc");
});

it("lets the page's keys go again once the typing has ended", async () => {
  const { field, pay, paid } = drawn("<input><button>Pay</button>");
  await type(field, "a");
  pay.focus();
  for (const input of keyInputs({ key: " ", code: "Space", keyCode: 32, text: " " }))
    await session.send("Input.dispatchKeyEvent", input);
  expect(paid()).toBe(1);
});

it("types into a field inside closed shadow roots, and not into the one beside it", async () => {
  drawn("<div></div>");
  const outer = (document.querySelector("div") as HTMLElement).attachShadow({ mode: "closed" });
  const inner = outer.appendChild(document.createElement("div")).attachShadow({ mode: "closed" });
  inner.innerHTML = "<input><input>";
  const [field, beside] = inner.querySelectorAll("input") as unknown as HTMLInputElement[];
  if (!field || !beside) throw new Error("no fields");
  const typed = await type(field, "abc", (key) => {
    if (key === "c") beside.focus();
  });
  expect(typed).toEqual({ typed: 2, stopped: "focus" });
  expect([field.value, beside.value]).toEqual(["ab", ""]);
});

it.for(["form", "iframe"])("types on a page whose %s is named host", async (tag) => {
  const { field } = drawn(`<input><${tag} name="host"></${tag}>`);
  expect(await type(field, "ab")).toEqual({ typed: 2 });
  expect(field.value).toBe("ab");
});

it.for([
  ["from a timer", (select: () => void) => setTimeout(select)],
  ["on the next frame", (select: () => void) => requestAnimationFrame(select)],
] as const)("keeps what the field holds when the page selects it %s", async ([, later]) => {
  const { field } = drawn('<input value="Kept">');
  field.addEventListener("focus", () => later(() => field.select()));
  expect(await type(field, "!")).toEqual({ typed: 1 });
  expect(field.value).toBe("Kept!");
});

it.for([
  ["as it gets the focus", "", 0],
  ["while it is typed into", "b", 1],
] as const)(
  "types no more into a field that becomes a password field %s",
  async ([, at, typed]) => {
    const { field } = drawn("<input>");
    const turn = () => {
      field.type = "password";
    };
    if (!at) field.addEventListener("focus", turn);
    const answer = await type(field, "abc", (key) => {
      if (key === at) turn();
    });
    expect(answer).toEqual({ typed, stopped: "password" });
    expect(field.value).toBe("abc".slice(0, typed));
  },
);
