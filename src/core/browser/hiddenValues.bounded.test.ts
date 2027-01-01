import { expect, it } from "vitest";
import { consoleKeys, HEX_DIGITS, madeUpKeys } from "../../../tests/helpers/madeUpKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness, openPopup } from "../../../tests/helpers/taskBrowserStandIn";
import { KEY_HIDDEN } from "../keyFormats";
import type { BrowserNode } from "./outline";
import { WebSignIns } from "./webSignIns";

/**
 * Formal verification, bounded check. The rule: once a page's words have
 * hidden a value, no later answer of that browser holds it, wherever the page
 * reaches the crewmate (docs/task-browser.md, "A signed-in page"). Every kind
 * of value runs in every form an address may hold it, and each run reads
 * every answer that names an address, through the real task browsers over the
 * stand-in page (tests/helpers/taskBrowserStandIn.ts). Values are made up.
 */

const draw = madeUpKeys(3_882);
const uuid = () => [8, 4, 4, 4, 12].map((length) => draw(length, HEX_DIGITS)).join("-");

const KINDS: { kind: string; value: string; words: (value: string) => string[] }[] = [
  {
    kind: "a key in a known format",
    value: ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_"),
    words: (value) => [`Your key: ${value}`],
  },
  {
    kind: "a key known by its shape",
    value: consoleKeys(3_882).consumerKey,
    words: (value) => [value],
  },
  { kind: "a setting's key", value: draw(24), words: (value) => [`API_TOKEN=${value}`] },
  {
    kind: "a key in an address in the words",
    value: draw(24),
    words: (value) => [`https://hooks.example.com/in/${value}`],
  },
  {
    kind: "a hexadecimal key after its label",
    value: draw(32, HEX_DIGITS),
    words: (value) => ["Signing secret", value],
  },
  { kind: "a UUID after its label", value: uuid(), words: (value) => ["Ping key", value] },
  {
    kind: "a hosted ping address in two texts",
    value: uuid(),
    words: (value) => ["hc-ping.com/", value],
  },
  {
    kind: "a hosted ping address in one text",
    value: uuid(),
    words: (value) => [`https://hc-ping.com/${value}`],
  },
  {
    kind: "a recovery code",
    value: `${draw(4, HEX_DIGITS)}7-3${draw(4, HEX_DIGITS)}`,
    words: (value) => ["Your recovery codes", value],
  },
  {
    kind: "a recovery code in spaced groups",
    value: "4821 7093",
    words: (value) => ["Your recovery codes", value],
  },
];

const escaped = (text: string) =>
  [...text].map((one) => `%${one.charCodeAt(0).toString(16).toUpperCase()}`).join("");

const FORMS: { form: string; address: (value: string) => string }[] = [
  { form: "as its last piece", address: (value) => `https://app.example/items/${value}` },
  { form: "as a piece inside it", address: (value) => `https://app.example/items/${value}/edit` },
  { form: "before a file's ending", address: (value) => `https://app.example/items/${value}.json` },
  { form: "after a prefix", address: (value) => `https://app.example/items/v1-${value}` },
  {
    form: "on a line of its own",
    address: (value) => `https://app.example/items/1%0A${value}%0A2`,
  },
  { form: "in capitals", address: (value) => `https://app.example/items/${value.toUpperCase()}` },
  { form: "escaped", address: (value) => `https://app.example/items/${escaped(value)}` },
  {
    form: "escaped twice",
    address: (value) => `https://app.example/items/${escaped(value).replaceAll("%", "%25")}`,
  },
  {
    form: "in an address inside it",
    address: (value) =>
      `https://app.example/go/${encodeURIComponent(`https://app.example/items/${value}/edit`)}`,
  },
  {
    form: "in its host",
    // A host holds no space.
    address: (value) => new URL(`https://${value.replace(" ", "")}.app.example/`).href,
  },
];

const node = (id: string, role: string, name: string, more: Partial<BrowserNode> = {}) => ({
  id,
  role,
  name,
  ignored: false,
  childIds: [],
  properties: {},
  ...more,
});

/** `saved` are the page's links that carry its value as data. */
function pageOf(words: string[], url: string, saved: string[] = []): BrowserNode[] {
  // Another origin than the page's, so the answer gives the link's address whole.
  const address = url.replace("app.example", "www.app.example");
  return [
    node("root", "RootWebArea", "Items", {
      childIds: ["link", ...saved.map((_, at) => `s${at}`), ...words.map((_, at) => `w${at}`)],
    }),
    // First, so an answer that hid only what it had read so far would show it.
    node("link", "link", "Edit", { target: 51, properties: { url: address } }),
    ...saved.map((url, at) => node(`s${at}`, "link", "Download", { properties: { url } })),
    ...words.map((text, at) => node(`w${at}`, "StaticText", text)),
  ];
}

/** Whether a text holds the value, in any case, as written or under any number of escapes. */
function holds(text: string, value: string): boolean {
  if (value.includes(" ") && holds(text, value.replaceAll(" ", ""))) return true;
  let read = text;
  for (let layer = 0; layer < 4; layer += 1) {
    if (read.toLowerCase().includes(value.toLowerCase())) return true;
    read = read.replace(/%([0-9A-Fa-f]{2})/g, (_, code) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    );
  }
  return false;
}

for (const { kind, value, words } of KINDS)
  it(`gives one reading of ${kind} in every answer that names an address`, async () => {
    for (const { form, address } of FORMS) {
      const url = address(value);
      const h = harness();
      const browser = h.browsers.forTask("t1");
      await browser.navigate({ url: "https://app.example/" });
      const page = h.pages[0] as FakePage;
      const handle = { session: h.browsers.session, generation: 1 };
      await h.browsers.takeControl("t1", handle);
      await h.browsers.returnControl("t1", handle);
      page.nodeList = pageOf(words(value), url, [
        `data:text/plain;charset=utf-8,first%0A${encodeURIComponent(value)}%0A`,
        `data:text/plain;base64,${btoa(`first\n${value}\n`)}`,
      ]);
      page.pageTitle = `Item ${value}`;
      page.current = url;
      page.opened.onNavigated(url);
      page.opened.onNetwork({ kind: "request", id: "1", method: "GET", type: "Document", url });

      const answers: [string, { text: string }][] = [];
      const ask = async (what: string, answer: Promise<{ text: string }>) => {
        const given = await answer;
        answers.push([what, given]);
        return given;
      };
      // Each answer here names the address, so a hidden one shows the mark there.
      const first = await ask(
        "the network list, before the page is read",
        browser.inspect({ show: "network" }),
      );
      expect(first.text, form).toMatch(/GET https:\S*\[key hidden\]/);
      const read = await ask("the page", browser.inspect({}));
      expect(read.text, form).toMatch(/link "Edit" \[g\d+:e\d+\] → \S*\[key hidden\]/);
      expect(read.text.match(/link "Download".* → \(data: address\)$/gm), form).toHaveLength(2);
      expect(read.text, form).not.toContain("base64");
      expect(read.text, form).toMatch(/The page moved to https:\S*\[key hidden\]/);
      expect((await browser.inspect({})).page?.url, form).toContain(KEY_HIDDEN);

      const popup = openPopup(page, `${url}#opened`) as FakePage;
      popup.nodeList = pageOf(["Nothing here"], url);
      const opened = await ask("a page it opened", browser.inspect({}));
      expect(opened.text, form).toMatch(/Also open: .*\[key hidden\]/);
      const pages = await ask("the pages list", browser.pages());
      expect(pages.text.split(KEY_HIDDEN).length, form).toBeGreaterThan(2);
      await ask("the first page again", browser.navigate({ page: 1 }));

      page.nodeList = pageOf(["The key is gone"], url);
      page.pageTitle = "Items";
      const later = await ask("the page once its words are gone", browser.inspect({}));
      expect(later.text, form).toMatch(/link "Edit" \[g\d+:e\d+\] → \S*\[key hidden\]/);
      await ask("a page it closed", browser.close({ page: 2 }));

      for (const [what, given] of answers)
        expect(holds(JSON.stringify(given), value), `${what}; ${form}`).toBe(false);
      h.browsers.stopByCaptain("t1");
    }
  });

/** The first answer after the captain opens a stopped browser again, whose notice names the address it opened. */
const FIRST_ANSWERS: {
  answer: string;
  hidden?: true;
  popup?: true;
  ask: (browser: ReturnType<ReturnType<typeof harness>["browsers"]["forTask"]>) => Promise<{
    text: string;
  }>;
}[] = [
  { answer: "the page", ask: (browser) => browser.inspect({}) },
  { answer: "the network list", ask: (browser) => browser.inspect({ show: "network" }) },
  { answer: "a picture", ask: (browser) => browser.capture({ reason: "To show the page." }) },
  {
    answer: "a picture of a page it opened",
    popup: true,
    ask: (browser) => browser.capture({ reason: "To show the page." }),
  },
  { answer: "a page kept from it", hidden: true, ask: (browser) => browser.inspect({}) },
];

for (const { kind, value, words } of KINDS)
  it(`gives no reading of ${kind} in the first answer after the browser opens again`, async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    signIns.record("app.example", { automatic: true });
    for (const { form, address } of FORMS)
      for (const { answer, hidden, popup, ask } of FIRST_ANSWERS) {
        const url = address(value);
        const where = `${answer}; ${form}`;
        const h = harness({ signIns });
        const browser = h.browsers.forTask("t1");
        await browser.navigate({ url: "https://app.example/" });
        const before = h.pages.at(-1) as FakePage;
        before.current = url;
        before.opened.onNavigated(url);
        // Its own close: a captain's stop takes the sign-ins back.
        await browser.close();
        expect(await h.browsers.reopen("t1"), where).toEqual({ ok: true });
        const page = h.pages.at(-1) as FakePage;
        page.nodeList = pageOf(words(value), url);
        page.pageTitle = `Item ${value}`;
        if (hidden) {
          const handle = { session: h.browsers.session, generation: 2 };
          expect(await h.browsers.takeControl("t1", handle), where).toEqual({ ok: true });
          await h.browsers.returnControl("t1", handle, { hidePage: true });
        }
        if (popup) {
          const opened = openPopup(page, "https://app.example/help") as FakePage;
          opened.nodeList = pageOf(["Nothing here"], "https://app.example/help");
        }
        const given = await ask(browser);
        expect(Boolean((given as { image?: unknown }).image), where).toBe(popup === true);
        expect(given.text, where).toMatch(
          /opened this task's browser again at https:\S*\[key hidden\]/,
        );
        expect(holds(JSON.stringify(given), value), where).toBe(false);
        h.browsers.stopByCaptain("t1");
      }
  });
