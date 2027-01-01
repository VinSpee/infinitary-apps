import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { TASK_BROWSER_PAGE } from "../../src/shared/taskBrowser";
import { importMetaOf } from "../helpers/cjsBundle";
import { answerRows, clickEachRow, EACH_ROW_HEARD } from "../helpers/clickableRowsSite";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { closeSite, pageSays } from "./taskBrowser";

const SITE = `<!doctype html><title>Browser actions</title>
<style>body{font:20px sans-serif;padding:24px}button,input{font:inherit}#menu{display:none}#hover:hover+#menu{display:block}#source,#target{display:inline-block;padding:30px;border:2px solid;margin:20px}#pad{height:1800px}</style>
<h1>Browser actions</h1><button id="hover">Show menu</button><p id="menu">Menu opened</p>
<label>Name <input id="name"></label><label>City <input id="city"></label>
<button id="source">Drag item</button><button id="target">Drop here</button><p id="result">Not dropped</p>
<div id="pad"></div><button id="bottom">End of page</button>
<script>let down=false;source.onpointerdown=e=>{down=e.isTrusted};target.onpointerup=e=>{if(down&&e.isTrusted)result.textContent='Dropped with real input';down=false};if(location.search==='?native'){source.draggable=true;target.ondragover=e=>e.preventDefault();target.ondrop=e=>{e.preventDefault();if(e.isTrusted)result.textContent='Dropped with native drag'};}</script>`;

/**
 * A list that moves its item as drag libraries do: on the page's next frame,
 * forgetting a move no frame has drawn when the pointer lets go. It says how
 * many frames the page drew between the press and the release, and when the
 * browser has slowed the page to about a frame a second, as it slows a window
 * that is never shown on Linux and Windows. The browser counts only frames
 * that change the page towards that, so each one changes how a line looks.
 */
const slowList = (name: string, frame = "") => `<!doctype html><title>${name}</title>
<style>body{font:20px sans-serif;margin:12px}button{display:block;font:inherit;width:220px;height:40px;margin:0 0 50px;user-select:none}</style>
<button id="item">${name} item</button><button id="shelf">${name} shelf</button>
<p id="pace">Drawing at full pace</p><p id="put">Nothing moved</p>${frame}
<script>let frames=0,last=0,from=-1,over=false,next=0;
const draw=now=>{frames++;pace.style.opacity=frames%2?1:.9;if(last&&now-last>500)pace.textContent='${name} draws once a second';last=now;requestAnimationFrame(draw)};requestAnimationFrame(draw);
item.onmousedown=()=>{from=frames;over=false};
onmousemove=event=>{if(from<0)return;cancelAnimationFrame(next);next=requestAnimationFrame(()=>{over=document.elementFromPoint(event.clientX,event.clientY)===shelf})};
onmouseup=()=>{if(from<0)return;cancelAnimationFrame(next);put.textContent='${name} item '+(over?'on the shelf':'dropped')+' after '+(frames-from)+' frames';from=-1};</script>`;

/**
 * A message box that lists people after @, as a chat page does (issue #2335):
 * the list follows real key presses, never text put in. The draft selects all
 * it holds as it gets the focus, the reply from a timer and the memo on the
 * next frame; the pin turns into a password field then. The note moves the
 * focus to Pay in its own input event, and the slip from a timer its first
 * character starts, after the milliseconds its address names.
 */
const MESSAGE = `<!doctype html><meta charset="utf-8"><title>Team chat</title>
<style>body{font:20px sans-serif;padding:24px}input,button{font:inherit}label{display:block;margin:12px 0}#message{border:2px solid #888;padding:10px;min-height:28px;white-space:pre-wrap}#people{border:1px solid #888;margin:4px 0;padding:0;list-style:none;width:320px}#people:empty{display:none}#people li{padding:6px 10px}#people [aria-selected=true]{background:#cfe3ff}#message span{background:#cfe3ff;border-radius:4px}</style>
<h1>Write to the team</h1><form id="form"><div id="message" contenteditable="true" role="textbox" aria-label="Message"></div><ul id="people" role="listbox" aria-label="People"></ul>
<label>Draft <input id="draft" value="Kept draft"></label><label>Reply <input id="reply" value="Kept reply"></label><label>Memo <input id="memo" value="Kept memo"></label>
<label>Password <input id="password" type="password"></label><label>Pin <input id="pin"></label><label>Note <input id="note"></label><label>Slip <input id="slip"></label>
<button id="pay">Pay</button></form><p id="paid">0 paid</p><p id="keys">0 down, 0 up</p>
<script>
const names = ['Amara Ekhator', 'Amina Rao', 'Ben Okafor'];
let query = null, at = 0, down = 0, up = 0, paid = 0;
const found = () => query === null ? [] : names.filter((name) => name.toLowerCase().startsWith(query));
const draw = () => { people.innerHTML = found().map((name, place) => '<li role="option" aria-selected="' + (place === at) + '">' + name + '</li>').join(''); };
const typed = (e) => e.isTrusted && [...e.key].length === 1;
message.addEventListener('keydown', (e) => {
  if (typed(e)) {
    down += 1;
    if (e.key === '@') query = ''; else if (query !== null) query += e.key.toLowerCase();
    at = 0;
  } else if (found().length && e.key === 'ArrowDown') { e.preventDefault(); at = (at + 1) % found().length; }
  else if (found().length && e.key === 'Enter') {
    e.preventDefault();
    const text = getSelection().anchorNode;
    const chip = document.createElement('span');
    chip.contentEditable = 'false';
    chip.textContent = '@' + found()[at];
    text.data = text.data.slice(0, -(query.length + 1));
    message.append(chip, ' ');
    getSelection().selectAllChildren(message);
    getSelection().collapseToEnd();
    query = null;
  }
  draw();
});
message.addEventListener('keyup', (e) => { if (typed(e)) up += 1; keys.textContent = down + ' down, ' + up + ' up'; });
draft.addEventListener('focus', () => draft.select());
reply.addEventListener('focus', () => setTimeout(() => reply.select()));
memo.addEventListener('focus', () => requestAnimationFrame(() => memo.select()));
pin.addEventListener('focus', () => { pin.type = 'password'; });
note.addEventListener('input', () => { if (note.value.length === 3) pay.focus(); });
slip.addEventListener('input', () => { if (slip.value.length === 1) setTimeout(() => pay.focus(), Number(location.search.slice(1))); });
form.addEventListener('submit', (e) => { e.preventDefault(); paid += 1; document.getElementById('paid').textContent = paid + ' paid'; });
</script>`;

/** A list in a frame from another site, which the browser runs in a process of its own. */
const CABIN = `<!doctype html><title>Cabin</title><div role="listbox" aria-label="Cabin class" style="height:48px;overflow:auto"><div role="option">Economy</div><div role="option">Premium</div><div role="option">Business</div></div><p id="cabin">None</p>
<script>for(const o of document.querySelectorAll('[role=option]'))o.onmousedown=e=>{if(e.isTrusted)cabin.textContent='Cabin '+o.textContent}</script>`;

// A schedule picker as sites draw one (TikTok Studio's Hours and Minutes): scrolled
// lists of role=option, a read-only combobox whose list sits elsewhere in the page,
// and a field that completes what is typed. Each option answers only a trusted pointer.
// biome-ignore lint/plugin/e2e-frame-door: the list in a frame from another site is this test's subject, built here and read only by the crewmate's own commands.
const PICKERS = `<!doctype html><title>Schedule picker</title>
<style>body{font:16px sans-serif;padding:24px}[role=listbox]{height:96px;width:120px;overflow:auto;border:1px solid;display:inline-block;margin:8px;vertical-align:top}[role=option]{padding:4px 8px;height:24px;box-sizing:border-box}#zones{position:absolute;left:24px;top:320px;background:white}#zones[hidden],#movers[hidden]{display:none}</style>
<h1>Schedule picker</h1><span id="minute" hidden>Minutes</span>
<div id="hours" role="listbox" aria-label="Hours"></div><div id="minutes" role="listbox" aria-label="Minutes"></div>
<p>Time <span id="time">--:--</span></p>
<div id="zone" role="combobox" tabindex="0" aria-label="Zone" aria-expanded="false" aria-controls="zones">Pick a zone</div>
<label>Place <input id="place" role="combobox" aria-expanded="true" aria-controls="places"></label>
<div id="places" role="listbox" aria-label="Places"><div role="option">Paris</div></div>
<div id="zones" role="listbox" aria-label="Zones" hidden></div>
<div role="listbox" aria-label="Twins"><div role="option">Same</div><div role="option">Same</div></div>
<div style="position:relative;display:inline-block"><div role="listbox" aria-label="Veiled"><div role="option">Under</div></div><div style="position:absolute;inset:0;background:#8888"></div></div>
<label>Seat <select id="seat"><option>Aisle</option><option>Window</option></select></label>
<div role="combobox" tabindex="0" aria-label="Meal" aria-expanded="true" aria-controls="meals"><input type="hidden" name="meal">Choose a meal</div>
<div id="meals" role="listbox" aria-label="Meals"><div role="option" data-pick="Soup">Soup</div></div>
<div role="listbox" aria-label="Extras"><div role="option" data-pick="Wifi"><input type="checkbox"> Wifi</div></div>
<div role="listbox" aria-label="Unmarked"><div data-pick="Alpha">Alpha</div><div data-pick="Beta">Beta</div><div data-pick="Gamma">Gamma</div></div>
<div role="combobox" tabindex="0" aria-label="Pairs" aria-expanded="true" aria-controls="left right">Both sides</div>
<div id="left" role="listbox" aria-label="Left"><div role="option">Twin</div></div><div id="right" role="listbox" aria-label="Right"><div role="option">Twin</div></div>
<div role="listbox" aria-label="Country" aria-controls="regions"><div role="option" data-pick="Country Both">Both</div></div>
<div id="regions" role="listbox" aria-label="Regions"><div role="option" data-pick="Region Texas">Texas</div><div role="option" data-pick="Region Both">Both</div></div>
<div role="combobox" tabindex="0" aria-label="Nest" aria-expanded="true"><div role="listbox" aria-label="Inner" aria-controls="outer"><div role="option">Own</div></div></div>
<div id="outer" role="listbox" aria-label="Outer"><div role="option" data-pick="Outer Only">Only</div></div>
<div role="listbox" aria-label="Toppings" aria-multiselectable="true"><div role="option" aria-selected="false" id="cheese">Cheese</div></div>
<p>Toppings <span id="toppings">none</span></p>
<div id="mover" role="combobox" tabindex="0" aria-label="Mover" aria-expanded="false" aria-controls="movers">Pick a mover</div>
<div id="movers" role="listbox" aria-label="Movers" hidden><div role="option">Walker</div></div>
<p>Picked <span id="picked">nothing</span></p>
<script>const framed=document.createElement('iframe');framed.title='Cabin';framed.src=location.href.replace('127.0.0.1','localhost')+'cabin';document.body.append(framed);const two=n=>String(n).padStart(2,'0');let hh='--',mm='--';
const option=(list,text,pick,off)=>{const o=document.createElement('div');o.setAttribute('role','option');o.textContent=text;if(off)o.setAttribute('aria-disabled','true');o.onmousedown=e=>{if(e.isTrusted&&!off)pick(text)};list.append(o)};
for(let n=0;n<24;n++){option(hours,two(n),v=>{hh=v;time.textContent=hh+':'+mm});hours.lastChild.setAttribute('aria-label','Hours '+two(n))}
for(let n=0;n<60;n+=5){option(minutes,two(n),v=>{mm=v;time.textContent=hh+':'+mm},n===55);const o=minutes.lastChild;o.id='m'+two(n);o.setAttribute('aria-labelledby','minute '+o.id)}
for(const name of ['Lisbon','Addis Ababa','Los Angeles'])option(zones,name,v=>{zone.textContent=v;zones.hidden=true;zone.setAttribute('aria-expanded','false')});
mover.onclick=e=>{if(e.isTrusted)location.search='?moved'};
zone.onclick=()=>{zones.hidden=false;zone.setAttribute('aria-expanded','true')};
cheese.onmousedown=e=>{if(!e.isTrusted)return;const on=cheese.getAttribute('aria-selected')!=='true';cheese.setAttribute('aria-selected',String(on));toppings.textContent=on?'Cheese':'none'};
for(const o of document.querySelectorAll('[data-pick]'))o.onmousedown=e=>{if(e.isTrusted)picked.textContent=o.dataset.pick};</script>`;

/**
 * The real core delegate and Electron host inside the hermetic launcher, not a
 * stand-in, over a local site. The small bundle is test-only and gives the test
 * no new production IPC or model tool.
 */
async function driveBrowser(site: (path: string, port: number) => string, evidence: string) {
  const dir = scratchDir("infinitary-browser-actions-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    define: importMetaOf(bundle),
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  let port = 0;
  const server = createServer((req, res) => {
    if (!answerRows(req, res)) res.end(site(req.url ?? "/", port));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no site address");
  port = address.port;
  const url = `http://127.0.0.1:${port}/`;
  const launched = await launchApp();
  const transcript: string[] = [];
  try {
    await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }).__actionProbe =
          new TaskBrowsers({
            host: createTaskBrowserHost(),
            evidenceDir: () => input.evidence,
          });
      },
      { bundle, evidence: resolve(evidence) },
    );
  } catch (error) {
    await launched.close();
    await closeSite(server);
    throw error;
  }
  const call = async (method: keyof CrewmateBrowser, input: unknown = {}) => {
    const result = await launched.app.evaluate(
      async (_electron, args) => {
        const probe = (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers })
          .__actionProbe;
        const driver = probe.forTask("actions");
        const invoke = driver[args.method] as (input: unknown) => Promise<{ text: string }>;
        return invoke(args.input);
      },
      { method, input },
    );
    transcript.push(`${method} ${JSON.stringify(input)}\n${result.text}`);
    return result as { text: string };
  };
  let outline = "";
  return {
    app: launched.app,
    url,
    port,
    call,
    transcript,
    /** Read the page again for the refs the next call takes. */
    read: async (method: "navigate" | "inspect", input?: unknown) => {
      outline = (await call(method, input)).text;
      return outline;
    },
    ref: (name: string) => {
      const found = outline
        .split("\n")
        .find((line) => line.includes(`"${name}"`))
        ?.match(/\[(g\d+:e\d+)\]/)?.[1];
      if (!found) throw new Error(`No ref for ${name}: ${outline}`);
      return found;
    },
    close: async () => {
      await launched.app.evaluate(() =>
        (
          globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }
        ).__actionProbe.closeAll(),
      );
      await launched.close();
      await closeSite(server);
    },
  };
}

// This journey exercises the real core delegate and Electron host inside the
// hermetic launcher, not a stand-in. The small bundle is test-only and gives
// the test no new production IPC or model tool.
test("guarded browser actions use real input and photograph one element", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  const evidence = process.env.FM_ACTION_EVIDENCE ?? info.outputPath("pictures");
  const browser = await driveBrowser((path, port) => {
    if (path === "/frame-list") return slowList("Frame");
    if (path.startsWith("/message")) return MESSAGE;
    if (path !== "/list") return SITE;
    return slowList(
      "Page",
      // biome-ignore lint/plugin/e2e-frame-door: the site's own frame is this journey's subject, read by the crewmate's browser, never by the spec.
      `<iframe title="Another site" width="500" height="300" src="http://localhost:${port}/frame-list"></iframe>`,
    );
  }, evidence);
  const { app, url, port, call, transcript } = browser;
  try {
    let outline = (await call("navigate", { url })).text;
    const ref = (name: string) => {
      const found = outline
        .split("\n")
        .find((line) => line.includes(`"${name}"`))
        ?.match(/\[(g\d+:e\d+)\]/)?.[1];
      if (!found) throw new Error(`No ref for ${name}: ${outline}`);
      return found;
    };
    await call("capture", { name: "actions-initial" });
    await call("act", { action: "hover", ref: ref("Show menu") });
    expect(await pageSays(app, url, "menu")).toBe("Menu opened");
    outline = (await call("inspect")).text;
    expect(outline).toContain("Menu opened");
    await call("capture", { name: "hover-after" });
    await call("act", {
      action: "fill",
      fields: [
        { ref: ref("Name"), text: "Ada" },
        { ref: ref("City"), text: "Paris" },
      ],
    });
    expect(await pageSays(app, url, "name", "value")).toBe("Ada");
    expect(await pageSays(app, url, "city", "value")).toBe("Paris");
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(app, url, "result")).toBe("Dropped with real input");
    await call("capture", { name: "actions-after" });
    const picture = await call("capture", { name: "element-after", ref: ref("Drop here") });
    expect(picture.text).toContain("Saved");
    const png = readFileSync(join(evidence, "element-after.png"));
    // PNG dimensions demonstrate a crop, not the page-sized photograph.
    expect(png.readUInt32BE(16)).toBeGreaterThan(0);
    expect(png.readUInt32BE(16)).toBeLessThan(TASK_BROWSER_PAGE.width);
    const bottom = (await call("act", { action: "scroll", direction: "bottom" })).text;
    expect(bottom).toContain("End of page");
    expect(bottom).not.toContain('button "Show menu"');
    await call("capture", { name: "bottom-after" });
    const top = (await call("act", { action: "scroll", direction: "top" })).text;
    expect(top).toContain('button "Show menu"');
    expect(top).not.toContain('button "End of page"');
    await call("capture", { name: "top-after" });
    outline = (await call("navigate", { url: `${url}?native` })).text;
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(app, url, "result")).toBe("Dropped with native drag");
    const stale = ref("Name");
    outline = (await call("navigate", { url: `${url}?new-page` })).text;
    expect(
      (
        await call("act", {
          action: "fill",
          fields: [
            { ref: ref("City"), text: "Changed" },
            { ref: stale, text: "wrong" },
          ],
        })
      ).text,
    ).toContain("ref");
    expect(await pageSays(app, url, "city", "value")).toBe("");

    // Intent, outside issue #2065: a row a page makes clickable is clicked by
    // its ref with real input, never through a button or a frame inside it.
    expect(await clickEachRow(call, `${url}rows`)).toBe(EACH_ROW_HEARD);

    // Intent, INF-17519: a drag never waits for a frame at each of its moves,
    // on the page and in a frame from another site, and the page still draws
    // where the drag went before the release. Another
    // desktop may draw a hidden page at full pace, with no slow page to wait for.
    if (process.platform === "linux") {
      await call("navigate", { url: `http://localhost:${port}/frame-list` });
      await call("navigate", { url: `${url}list` });
      for (const name of ["Page", "Frame"]) {
        await expect
          .poll(async () => {
            outline = (await call("inspect")).text;
            return outline;
          })
          .toContain(`${name} draws once a second`);
        const moved = await call("act", {
          action: "drag",
          ref: ref(`${name} item`),
          to: ref(`${name} shelf`),
        });
        outline = (await call("inspect")).text;
        const [, where, frames] =
          outline.match(new RegExp(`${name} item (on the shelf|dropped) after (\\d+) frames`)) ??
          [];
        expect(where, moved.text).toBe("on the shelf");
        // The drag sends twelve moves; the frames are the two it waits for
        // before the release and at most one the page was already due.
        expect(Number(frames), outline).toBeLessThanOrEqual(3);
      }
    }

    const says = (id: string, read?: "value") => pageSays(app, `${url}message`, id, read);
    outline = (await call("navigate", { url: `${url}message` })).text;
    // Text put in opens no list: only the keys do.
    outline = (await call("act", { action: "set", ref: ref("Message"), text: "@Am" })).text;
    expect(await says("people")).toBe("");
    outline = (await call("act", { action: "set", ref: ref("Message"), text: "" })).text;
    // An answer names only the lines that changed, so each field's ref comes from a fresh look.
    const typeAt = async (name: string, text: string) => {
      outline = (await call("inspect")).text;
      const input = { action: "type", ref: ref(name), text, at: "cursor" };
      outline = (await call("act", input)).text;
    };
    await typeAt("Message", "Hi @Am");
    expect(outline).toMatch(/option "Amara Ekhator" .*\n.*option "Amina Rao" /);
    await call("capture", { name: "mention-list" });
    await call("act", { action: "press", key: "ArrowDown" });
    await call("act", { action: "press", key: "Enter" });
    await typeAt("Message", "and José, please look 🎉");
    expect(await says("message")).toBe("Hi @Amina Rao and José, please look 🎉");
    expect(await says("keys")).toBe("29 down, 29 up");
    await call("capture", { name: "mention-message" });

    // What a field holds stays, though the page selected all of it, as the
    // field got the focus or a moment later (the review of #2728).
    for (const [name, id] of [
      ["Draft", "draft"],
      ["Reply", "reply"],
      ["Memo", "memo"],
    ] as const) {
      await typeAt(name, "!");
      expect(await says(id, "value")).toBe(`Kept ${id}!`);
    }
    outline = (await call("inspect")).text;
    await call("act", { action: "press", key: "Home", ref: ref("Draft") });
    await typeAt("Draft", "My ");
    expect(await says("draft", "value")).toBe("My Kept draft!");

    for (const [name, id] of [
      ["Password", "password"],
      ["Pin", "pin"],
    ] as const) {
      await typeAt(name, "secret");
      expect(outline).toContain("is a password field, so nothing was typed");
      expect(await says(id, "value")).toBe("");
    }

    // A space on Pay would press it, and a line break in a field would send its form.
    await typeAt("Note", "a line\nbreak");
    expect(outline).toContain("Nothing was typed");
    await typeAt("Note", "a b c d");
    expect(outline).toContain("Stopped after 3 of 7 characters");
    expect(await says("note", "value")).toBe("a b");
    expect(await says("paid")).toBe("0 paid");
    // A timer moves the focus between any two steps of the typing: no key
    // lands on Pay, and the answer counts what the field took. Each round is a
    // new page, since a timer waits longer the longer a page takes keys.
    for (let round = 1; round <= 20; round += 1) {
      const page = `${url}message?${4 + ((round * 5) % 23)}`;
      await call("navigate", { url: page });
      await typeAt("Slip", " ".repeat(60));
      const [, typed = "60"] = outline.match(/Stopped after (\d+) of 60 characters/) ?? [];
      const holds = await pageSays(app, page, "slip", "value");
      expect(holds, outline).toBe(" ".repeat(Number(typed)));
      expect(await pageSays(app, page, "paid")).toBe("0 paid");
    }
    await call("close");
  } finally {
    writeFileSync(info.outputPath("actions-transcript.txt"), transcript.join("\n\n"));
    if (process.env.FM_ACTION_EVIDENCE)
      writeFileSync(join(evidence, "after-transcript.txt"), transcript.join("\n\n"));
    await browser.close();
  }
});

test("one option of an ARIA list is picked by its label with a real click", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  const evidence = process.env.FM_ACTION_EVIDENCE ?? info.outputPath("pictures");
  const browser = await driveBrowser(
    (path) => (path.endsWith("cabin") ? CABIN : PICKERS),
    evidence,
  );
  const { app, url, call, read, ref, transcript } = browser;
  try {
    // A page reaches another server on this computer only once its task has opened it.
    await call("navigate", { url: `${url.replace("127.0.0.1", "localhost")}cabin` });
    await read("navigate", { url });
    await call("capture", { name: "pickers-before" });
    // TikTok Studio's schedule lists name their options "Hours 00" and draw "00".
    // Both rows start out of their list's view, so each pick has to scroll to it.
    await call("act", { action: "set", ref: ref("Hours"), text: "17" });
    await call("act", { action: "select", ref: ref("Minutes"), option: "Minutes 45" });
    expect(await pageSays(app, url, "time")).toBe("17:45");
    // The zone's list is closed, and drawn away from its combobox.
    await call("act", { action: "set", ref: ref("Zone"), text: "addis ababa" });
    expect(await pageSays(app, url, "zone")).toBe("Addis Ababa");
    // A native list is still chosen from in the page.
    await call("act", { action: "set", ref: ref("Seat"), text: "Window" });
    expect(await pageSays(app, url, "seat", "value")).toBe("Window");
    expect(
      (await call("act", { action: "set", ref: ref("Cabin class"), text: "Business" })).text,
    ).toContain("Cabin Business");
    await call("capture", { name: "pickers-after" });
    // A pick that would change nothing is refused, never reported as made.
    expect((await call("act", { action: "set", ref: ref("Minutes"), text: "55" })).text).toContain(
      "turned off",
    );
    expect((await call("act", { action: "set", ref: ref("Hours"), text: "24" })).text).toContain(
      'has no option "24"',
    );
    // A name the outline shows is taken as well as the number drawn.
    await call("act", { action: "set", ref: ref("Hours"), text: "Hours 09" });
    await call("act", { action: "set", ref: ref("Minutes"), text: "30" });
    expect(await pageSays(app, url, "time")).toBe("09:30");
    // Two of that label in one list, or one in each of two lists: neither is picked.
    expect((await call("act", { action: "set", ref: ref("Twins"), text: "Same" })).text).toContain(
      "Move to yours",
    );
    expect((await call("act", { action: "set", ref: ref("Pairs"), text: "Twin" })).text).toContain(
      "Name the one list",
    );
    // A list's own aria-controls names what its choice changes, never where its options are.
    expect(
      (await call("act", { action: "set", ref: ref("Country"), text: "Texas" })).text,
    ).toContain('has no option "Texas"');
    expect(await pageSays(app, url, "picked")).toBe("nothing");
    await call("act", { action: "set", ref: ref("Country"), text: "Both" });
    expect(await pageSays(app, url, "picked")).toBe("Country Both");
    // Nor does a list drawn inside a combobox lend the combobox what it controls.
    expect((await call("act", { action: "set", ref: ref("Nest"), text: "Only" })).text).toContain(
      'has no option "Only"',
    );
    expect(await pageSays(app, url, "picked")).toBe("Country Both");
    // A picked option of a list that takes several stays picked.
    for (let round = 0; round < 2; round += 1) {
      expect(
        (await call("act", { action: "set", ref: ref("Toppings"), text: "Cheese" })).text,
      ).toContain('Chose "Cheese"');
      expect(await pageSays(app, url, "toppings")).toBe("Cheese");
    }
    // A hidden form value, or an option's checkbox, does not make a list a field to type into.
    await call("act", { action: "set", ref: ref("Meal"), text: "Soup" });
    expect(await pageSays(app, url, "picked")).toBe("Soup");
    await call("act", { action: "set", ref: ref("Extras"), text: "Wifi" });
    expect(await pageSays(app, url, "picked")).toBe("Wifi");
    // A list whose options carry no role is not pressed at its middle.
    for (const action of ["set", "type"] as const) {
      expect((await call("act", { action, ref: ref("Unmarked"), text: "Alpha" })).text).toContain(
        "could not be read",
      );
    }
    expect(await pageSays(app, url, "picked")).toBe("Wifi");
    expect(
      (await call("act", { action: "set", ref: ref("Veiled"), text: "Under" })).text,
    ).toContain("covers the option");
    expect((await call("act", { action: "set", ref: ref("Hours"), text: "" })).text).toContain(
      "cannot be cleared",
    );
    expect(await pageSays(app, url, "time")).toBe("09:30");
    // A field that completes as one types still takes the typed words.
    await call("act", { action: "set", ref: ref("Place"), text: "Par" });
    expect(await pageSays(app, url, "place", "value")).toBe("Par");
    // The press that opens a closed list moves the page: nothing is picked, and the answer says so.
    const moved = (await call("act", { action: "set", ref: ref("Mover"), text: "Walker" })).text;
    expect(moved).toContain("was opened and the page moved, so nothing was picked");
  } finally {
    writeFileSync(info.outputPath("pickers-transcript.txt"), transcript.join("\n\n"));
    if (process.env.FM_ACTION_EVIDENCE)
      writeFileSync(join(evidence, "pickers-transcript.txt"), transcript.join("\n\n"));
    await browser.close();
  }
});
