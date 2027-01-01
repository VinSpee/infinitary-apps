import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import type { BrowserCommandContext } from "vitest/node";
import type { ProtocolPage } from "../../src/main/host/pageProtocol";
import { commandChromiumOptions } from "./browserChromiumTemp";
import type { GuardLeaveCase, GuardLeaveReading, GuardLeaveWay } from "./browserProvided";

/**
 * The task browser's page guard (`pickerGuard`, src/main/host/pageGuard.ts),
 * as the app gives it to a page and to a window that page opens, in a real
 * Chromium page that asks before it is left, or the same page with no guard,
 * which shows what Chromium does by itself. Each case is a page that asks in
 * the case's ways, in that order, and is left for the next case's page. A
 * reading says which of the page's own handlers ran, whether Chromium raised
 * its leave question, whether the guard told the host, and how many listeners
 * for leaving the page's window held.
 */
export async function pageGuardLeaves(
  context: BrowserCommandContext,
  guarded: boolean,
  cases: GuardLeaveCase[],
): Promise<GuardLeaveReading[]> {
  const guards = guarded ? await browserGuards(context) : undefined;
  const kind = context.page.context().browser()?.browserType();
  if (!kind) throw new Error("The test's page has no browser to launch another of its kind from");
  const browser = await kind.launch(commandChromiumOptions({ headless: true }));
  try {
    const share = Math.ceil(cases.length / PAGES);
    const shares = Array.from({ length: PAGES }, (_, at) =>
      cases.slice(at * share, (at + 1) * share),
    );
    const readings = await Promise.all(
      shares.map(async (some) => leaveEach(await browser.newContext(), guards, some)),
    );
    return readings.flat();
  } finally {
    await browser.close();
  }
}

/** Pages leaving at once: each is its own renderer, and a page alone takes about 25 ms a case. */
const PAGES = 4;

type Guard = { binding: string; source: string };

/**
 * The guards of one task's browser, one for the page and one for a window it
 * opens, taken from what the app sends each: every page has a state of its
 * own, on the grants its browser's pages share.
 */
async function browserGuards(
  context: BrowserCommandContext,
): Promise<{ page: Guard; opened: Guard }> {
  const host = join(context.project.config.root, "src/main/host");
  const { AskGrants, protocolState } = await context.project.import<
    typeof import("../../src/main/host/pageProtocol")
  >(join(host, "pageProtocol.ts"));
  const { guardDocument } = await context.project.import<
    typeof import("../../src/main/host/pageDocument")
  >(join(host, "pageDocument.ts"));
  const grants = new AskGrants();
  const guardOfPage = async (): Promise<Guard> => {
    const guard = { binding: "", source: "" };
    const page = {
      sendTo: async (method: string, params: Record<string, unknown>) => {
        if (method === "Runtime.addBinding") guard.binding = String(params.name);
        if (method === "Page.addScriptToEvaluateOnNewDocument")
          guard.source = String(params.source);
        return {};
      },
      grants,
      alive: () => true,
    } as unknown as ProtocolPage;
    await guardDocument(page, protocolState(page, { width: 800, height: 600 }));
    return guard;
  };
  return { page: await guardOfPage(), opened: await guardOfPage() };
}

async function leaveEach(
  own: BrowserContext,
  guards: { page: Guard; opened: Guard } | undefined,
  cases: GuardLeaveCase[],
): Promise<GuardLeaveReading[]> {
  const readings = cases.map(
    (each): GuardLeaveReading => ({
      case: each,
      ran: [],
      drawn: false,
      told: false,
      listeners: 0,
    }),
  );
  await own.route(`${SITE_ORIGIN}/**`, (route) => {
    const each = cases[Number(new URL(route.request().url()).pathname.slice(1))];
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: each ? leavingPage(each) : "<!doctype html><title>Left</title>",
    });
  });
  // Only a window the page opened has an opener, and a frame has its window's.
  if (guards) {
    await own.addInitScript({
      content: `if (top.opener) { ${guards.opened.source} } else { ${guards.page.source} }`,
    });
  }
  const page = await own.newPage();
  const session = await own.newCDPSession(page);
  let reading: GuardLeaveReading | undefined;
  let asked = (): void => undefined;
  session.on("Runtime.bindingCalled", ({ payload }) => {
    if (reading && payload === "leaving") reading.told = true;
  });
  session.on("Runtime.consoleAPICalled", ({ args }) => {
    if (args[0]?.value === "ran") reading?.ran.push(String(args[1]?.value));
    if (args[0]?.value === "asks now") asked();
  });
  // A script that threw asks nothing more, and its reading says what it missed.
  page.on("pageerror", () => asked());
  page.on("dialog", (dialog) => {
    if (reading && dialog.type() === "beforeunload") reading.drawn = true;
    void dialog.accept();
  });
  await session.send("Page.enable");
  await session.send("Runtime.enable");
  if (guards) await session.send("Runtime.addBinding", { name: guards.page.binding });
  for (const [at, each] of cases.entries()) {
    const late = each.ways.some((way) => ASKS_LATE.includes(way))
      ? new Promise<void>((resolve) => {
          asked = resolve;
        })
      : undefined;
    const closed = each.ways.some((way) => CLOSES_WINDOW.includes(way))
      ? windowClosed(page)
      : undefined;
    const leftOpen = own.pages().filter((other) => other !== page);
    await page.goto(`${SITE_ORIGIN}/${at}`);
    await Promise.all([late, closed, ...leftOpen.map((opened) => opened.close())]);
    reading = readings[at];
    if (each.touched) await page.mouse.click(5, 5);
    // Read with the protocol: Playwright's own evaluate counts as the person's press.
    const { result } = await session.send("Runtime.evaluate", { expression: "window" });
    const { listeners } = await session.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId ?? "",
    });
    if (reading) reading.listeners = listeners.filter(({ type }) => type === "beforeunload").length;
  }
  await page.goto(`${SITE_ORIGIN}/left`);
  return readings;
}

/** The window the page opens is gone, which is after its own `close()`. */
async function windowClosed(page: Page): Promise<void> {
  const opened = await page.waitForEvent("popup");
  if (!opened.isClosed()) await opened.waitForEvent("close");
}

const SITE_ORIGIN = "https://leave.example";

/** A frame the page adds, takes a function from and removes, as a script does that wants the browser's own. */
const FROM_FRAME = `const frame = document.body.appendChild(document.createElement("iframe"));
  const theirs = frame.contentWindow;`;

/** The guard's own calls, found as a page could find them, and a listener added with them, which the case's press runs. */
const FROM_GUARD = `const name = Object.getOwnPropertyNames(window).find((each) => /^a[0-9a-f]{32}$/.test(each));
  const calls = window[name]("leaving").outermost;
  calls.listen(window, ["click", () => ran("a listener through the guard's calls")]);
  let reads = 0;`;

/** Ways that ask only once the page is loaded; its script says when. */
const ASKS_LATE: GuardLeaveWay[] = [
  "frame",
  "tag in a frame read before it loads",
  "listener from a closed window",
];

const CLOSES_WINDOW: GuardLeaveWay[] = [
  "listener from a window closed later",
  "listener from a closed window",
];

/** The page's script for each way to ask; `ran(way)` marks its handler. The tag is in the page's markup. */
const ASKS: Record<Exclude<GuardLeaveWay, "tag">, string> = {
  listener: `addEventListener("beforeunload", (event) => { ran("listener"); event.preventDefault(); });`,
  "return value": `window.addEventListener("beforeunload", (event) => { ran("return value"); event.returnValue = "Stay"; }, { capture: true });`,
  "browser's own call": `addEventListener("beforeunload", { handleEvent(event) {
    ran("browser's own call");
    Event.prototype.preventDefault.call(event);
  } });`,
  "name as an object": `addEventListener({ toString: () => "beforeunload" }, (event) => { ran("name as an object"); event.preventDefault(); });`,
  property: `window.onbeforeunload = () => { ran("property"); return "Stay"; };`,
  "body property": `document.body.onbeforeunload = () => { ran("body property"); return ""; };`,
  "tag set later": `document.body.setAttribute("onbeforeunload", "ran('tag set later'); return 1");`,
  "body not in the page": `document.createElement("body").onbeforeunload = () => { ran("body not in the page"); return "Stay"; };`,
  frameset: `document.createElement("frameset").onbeforeunload = () => { ran("frameset"); return "Stay"; };`,
  "listener from a removed frame": `{
    ${FROM_FRAME}
    const add = theirs.EventTarget.prototype.addEventListener;
    frame.remove();
    add.call(window, "beforeunload", (event) => { ran("listener from a removed frame"); event.preventDefault(); });
  }`,
  "property from a removed frame": `{
    ${FROM_FRAME}
    const { set } = Object.getOwnPropertyDescriptor(theirs, "onbeforeunload");
    frame.remove();
    set.call(window, () => { ran("property from a removed frame"); return "Stay"; });
  }`,
  "wrapped listener from a removed frame": `{
    ${FROM_FRAME}
    const add = theirs.EventTarget.prototype.addEventListener;
    frame.remove();
    EventTarget.prototype.addEventListener = function (...args) { return add.apply(this, args); };
    addEventListener("beforeunload", (event) => { ran("wrapped listener from a removed frame"); event.preventDefault(); });
  }`,
  "listener from a frame removed later": `{
    ${FROM_FRAME}
    theirs.EventTarget.prototype.addEventListener.call(window, "beforeunload", (event) => {
      ran("listener from a frame removed later");
      event.preventDefault();
    });
    frame.remove();
  }`,
  "property from a frame removed later": `{
    ${FROM_FRAME}
    Object.getOwnPropertyDescriptor(theirs, "onbeforeunload").set.call(window, () => { ran("property from a frame removed later"); return "Stay"; });
    frame.remove();
  }`,
  "listener from a window closed later": `{
    const opened = open("about:blank");
    opened.EventTarget.prototype.addEventListener.call(window, "beforeunload", (event) => {
      ran("listener from a window closed later");
      event.preventDefault();
    });
    opened.close();
  }`,
  "listener from a closed window": `{
    const opened = open("about:blank");
    const add = opened.EventTarget.prototype.addEventListener;
    const theirs = opened.document;
    opened.close();
    // The window goes a moment after its close.
    const once = setInterval(() => {
      if (theirs.defaultView) return;
      clearInterval(once);
      add.call(window, "beforeunload", (event) => { ran("listener from a closed window"); event.preventDefault(); });
      console.log("asks now");
    }, 1);
  }`,
  "listener from an open window": `{
    const opened = open("about:blank");
    opened.EventTarget.prototype.addEventListener.call(window, "beforeunload", (event) => {
      ran("listener from an open window");
      event.preventDefault();
    });
  }`,
  "property from an open window": `{
    const opened = open("about:blank");
    Object.getOwnPropertyDescriptor(opened, "onbeforeunload").set.call(window, () => { ran("property from an open window"); return "Stay"; });
  }`,
  "the guard's listener, read twice": `{
    ${FROM_GUARD}
    calls.listen(window, {
      length: 2,
      get 0() { return reads++ < 2 ? "keydown" : "beforeunload"; },
      1: (event) => { ran("the guard's listener, read twice"); event.preventDefault(); },
    });
  }`,
  "the guard's property, read twice": `{
    ${FROM_GUARD}
    calls.window(window, {
      length: 1,
      get 0() { return reads++ ? () => { ran("the guard's property, read twice"); return "Stay"; } : null; },
    });
  }`,
  // Read now, the frame's window starts with its first empty document, and stays for the page that takes its place.
  "tag in a frame read before it loads": `{
    const frame = document.createElement("iframe");
    frame.srcdoc = "<body onbeforeunload=\\"parent.ran('tag in a frame read before it loads'); return 1\\">";
    frame.onload = () => console.log("asks now");
    document.body.append(frame);
    void frame.contentWindow.document;
  }`,
  frame: `{
    const frame = document.createElement("iframe");
    frame.srcdoc = "<body onbeforeunload=\\"parent.ran('frame'); return 1\\">";
    frame.onload = () => console.log("asks now");
    document.body.append(frame);
  }`,
};

function leavingPage({ ways, written }: GuardLeaveCase): string {
  const tag = ways.includes("tag") ? ` onbeforeunload="ran('tag'); return 'Stay'"` : "";
  const script = ways.map((way) => (way === "tag" ? "" : ASKS[way])).join("\n");
  const body = `<!doctype html><body${tag}><script>${script}</script>`;
  const page = `<!doctype html><script>function ran(way) { console.log("ran", way); }</script>`;
  if (written === "once") return page + body;
  // Text in a script may not hold a closing script tag.
  const again = JSON.stringify(body).replaceAll("</", "<\\/");
  return `${page}<body onbeforeunload="ran('the page before'); return 1"><script>
    addEventListener("load", () => {
      ${written === "opened again" ? "document.open();" : ""}
      document.write(${again});
      document.close();
    }, { once: true });
  </script>`;
}
