import { realpath, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { appTool } from "../axi/appToolWords";
import type { HostBrowserPage, HostBrowserPoint, HostFileChooser } from "../host";
import {
  type Browser,
  type BrowsersCore,
  pageWords,
  quoted,
  TASK_BROWSER_COMMAND_MS,
} from "./browserRecord";
import { browserCommand } from "./commandWords";
import {
  answer,
  type BrowserActInput,
  type BrowserAnswer,
  DID_NAME_MAX,
  HIDDEN_PAGE_WORDS,
  invalid,
  labelOf,
  nameOf,
  refused,
  TOP,
  WAIT_POLL_MS,
} from "./crewmateCommands";
import { BROWSER_KEYS, type BrowserKey } from "./keys";
import { type RefBook, type RefEntry, typedInto } from "./outline";
import { clip } from "./pageNotices";

function optionsOf(browser: Browser, options: readonly string[]): string {
  return options.map((option) => quoted(pageWords(browser, option))).join(", ") || "none";
}

/**
 * A crewmate's actions on its task's page (docs/task-browser.md, "What a
 * crewmate does on a page"): click, type, choose, press, scroll, hover,
 * fill, drag and attach a file, each with real input at a control's place,
 * then a wait for the page to answer before the answer reads it again.
 */

/** After an action, a moment for the page to answer it before it is read again. */
const ACT_SETTLE_MS = 250;
/**
 * How long a click on a link, Enter, or a submitted field waits for the
 * address or title to change, including a move that does not load a new
 * document. Polled at `WAIT_POLL_MS`.
 */
const SOFT_NAV_POLLS = 16;
/** How long any other click waits for a move that starts after the first moment. */
const CLICK_NAV_POLLS = 8;
/** How long a list just opened has to show its options. */
const OPEN_POLLS = 8;
/** Polls after the address or title changes, for the page to finish drawing. */
const POST_NAV_POLLS = 2;
/** How long after its command began typing at the cursor may start a character: the command's bound, less the time the last key and the answer take. */
const TYPE_KEYS_MS = TASK_BROWSER_COMMAND_MS - 10_000;
/** Characters that are keys of their own: a line break is Enter, which can send a form, and a tab moves on. */
const CONTROL_KEYS = /[\p{Cc}\u2028\u2029]/u;

/** The captain's line says where the crewmate typed, never what. */
const typedWords = (field: RefEntry, text: string): string =>
  `${text ? "typed into" : "cleared"} ${nameOf(field)}`;

// i18n-exempt: command answers served to the crewmate, not shown to a person
const STOPPED_BY = {
  focus: "the page took the cursor out of it. Read the page before typing more",
  password: "it became a password field, which typeat never types into",
  time: "the page is slow to answer. Type the rest with another command",
};

/** What the crewmate reads after typing at a field's cursor, or why nothing was typed. */
// i18n-exempt: command answers served to the crewmate, not shown to a person
const TYPE_ANSWERS = {
  empty: "typeat needs the text to add.",
  controlKeys:
    "typeat adds one line of text: a line break or a tab would press Enter or Tab. Nothing was typed.",
  notAField: (label: string) => `${label} is not an editable text field; nothing was typed.`,
  password: (label: string) =>
    `${label} is a password field, so nothing was typed. ${browserCommand("fill @ref <text>")} fills one on a page of your own project; any other sign-in is the captain's: ask on a card with ${appTool("emit_card")} browser_handoff.`,
  typed: (label: string) => `Typed at the cursor of ${label}.`,
  stopped: (label: string, typed: number, all: number, by: keyof typeof STOPPED_BY) =>
    `Stopped after ${typed} of ${all} characters in ${label}: ${STOPPED_BY[by]}.`,
};

export class PageActions {
  constructor(private readonly core: BrowsersCore) {}

  async act(taskId: string, input: BrowserActInput): Promise<BrowserAnswer> {
    const commands = this.core.commands;
    const browser = this.core.browsers.get(taskId);
    if (!browser) return commands.noBrowser(taskId);
    // Nothing is pressed or typed on a page the crewmate cannot see.
    if (browser.current.hidden) return refused(HIDDEN_PAGE_WORDS);
    const actedPage = browser.current;
    const page = actedPage.page;
    const needsRef = ["click", "type", "select", "set", "hover", "drag"].includes(input.action);
    if (needsRef && !input.ref)
      return invalid(`${input.action} needs the ref of what to ${input.action}.`);
    let entry: RefEntry | undefined;
    // The book the ref came from: what the crewmate types is noted there, and goes with it.
    const refs = browser.current.refs;
    if (input.ref) {
      entry = refs.resolve(input.ref);
      if (!entry) return refused(commands.refusedRef(taskId, browser, input.ref));
    }
    let destination: RefEntry | undefined;
    if (input.action === "drag") {
      if (!input.to) return invalid("drag needs to: the destination element's ref.");
      destination = refs.resolve(input.to);
      if (!destination) return refused(commands.refusedRef(taskId, browser, input.to));
    }
    let upload: { chooser: HostFileChooser; paths: string[] } | undefined;
    if (input.action === "upload") {
      const chooser = actedPage.chooser;
      if (!chooser)
        return refused(
          `The page has not asked for a file. Click its file button or field first, then run ${browserCommand("upload <path>")}.`,
        );
      if (!input.files?.length)
        return invalid("upload needs the path of a file in your working copy.");
      if (!chooser.multiple && input.files.length > 1)
        return invalid("The page's file field takes one file.");
      const found = await this.workingCopyFiles(taskId, input.files);
      if ("refusal" in found) return refused(found.refusal);
      upload = { chooser, paths: found.paths };
    }
    const fields: { entry: RefEntry; text: string }[] = [];
    if (input.action === "fill") {
      if (!input.fields?.length || input.fields.length > 50)
        return invalid(
          "fill needs fields: between 1 and 50 fields, each with ref and text. It never submits a form.",
        );
      // Resolve every ref before sending any input, so a stale later field changes nothing.
      for (const field of input.fields) {
        const target = refs.resolve(field.ref);
        if (!target) return refused(commands.refusedRef(taskId, browser, field.ref));
        if (typeof field.text !== "string")
          return invalid("Each field needs text; empty text clears it.");
        fields.push({ entry: target, text: field.text });
      }
    }
    // A human check is the captain's to answer; a crewmate reads it and never uses it.
    // Whether the page is a search engine's is the crewmate's judgment, so the
    // refusal names both ways on (INF-10079).
    const checked = [entry, destination, ...fields.map((field) => field.entry)].find(
      (named) => named?.check,
    );
    if (checked?.check) {
      return refused(
        `${labelOf(checked)} is in a human check from ${checked.check}, which only the captain answers. On a search engine's page, ask no one: find pages with your web search tool instead, or, with none, with another search engine or from addresses you know. On a page your task needs, ask the captain on a card with ${appTool("emit_card")} browser_handoff.`,
      );
    }
    return commands.guarded(taskId, browser, `${input.action} on the page`, async () => {
      const began = Date.now();
      const gone = (): BrowserAnswer =>
        refused(
          `${entry ? labelOf(entry) : "That element"} is not on the page now (hidden or removed); run ${browserCommand("snapshot")} to see the page as it is.`,
        );
      const covered = (target: RefEntry): BrowserAnswer =>
        refused(
          `Did not click ${labelOf(target)}: every part of it is under a control or a frame inside it, or under something else on the page. Use a ref inside it, or first close what is over it; run ${browserCommand("snapshot")} for the page's refs now.`,
        );
      let lead: string;
      const before = { url: page.url(), title: page.title() };
      const moved = () =>
        browser.current !== actedPage || browser.current.refs !== refs || page.url() !== before.url;
      switch (input.action) {
        case "hover": {
          const target = entry as RefEntry;
          const box = await page.box(target.target);
          if (!box) return gone();
          browser.did = `hovered over ${nameOf(target)}`;
          await page.hover({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
          lead = `Hovered over ${labelOf(target)}.`;
          break;
        }
        case "drag": {
          const target = entry as RefEntry;
          const to = destination as RefEntry;
          const clear = target.clear === true;
          if (!(await page.drag(target.target, to.target, { clear })))
            return refused(
              // i18n-exempt: a command answer served to the crewmate, not shown to a person
              `Did not drag: both elements must be visible together${clear ? ", the first with a part to hold that nothing inside or over it covers" : ""}. Read the page with ${browserCommand("snapshot")}.`,
            );
          browser.did = `dragged ${nameOf(target)} onto ${nameOf(to)}`;
          lead = `Dragged ${labelOf(target)} onto ${labelOf(to)}.`;
          break;
        }
        case "fill": {
          const nodes = await page.nodes();
          for (const field of fields) {
            const node = nodes.find((node) => node.target === field.entry.target);
            if (!node || !typedInto(node))
              return refused(
                `${labelOf(field.entry)} is not an editable text field; no fields were filled.`,
              );
          }
          for (const field of fields) {
            if (!(await page.box(field.entry.target)))
              return refused(
                `${labelOf(field.entry)} is not on the page now; no fields were filled.`,
              );
          }
          browser.did = `filled ${fields.length} fields`;
          let filled = 0;
          for (const field of fields) {
            if (moved())
              return answer(
                browser,
                `Stopped after filling ${filled} fields: the page moved. Read it before filling more.`,
              );
            if (!(await page.box(field.entry.target)))
              return answer(
                browser,
                `Stopped after filling ${filled} fields: ${labelOf(field.entry)} is no longer visible.`,
              );
            await page.focus(field.entry.target, { selectAll: true });
            if (field.text) await page.insertText(field.text);
            else await page.press("Backspace");
            refs.noteTyped(field.entry.target, field.text);
            filled++;
          }
          lead = `Filled ${filled} fields without submitting a form.`;
          break;
        }
        case "upload": {
          const { chooser, paths } = upload as NonNullable<typeof upload>;
          if (actedPage.chooser !== chooser)
            return refused("The page's request for a file is gone; read the page again.");
          await page.setFiles(chooser.target, paths);
          actedPage.chooser = undefined;
          const names = paths.map((path) => quoted(basename(path))).join(", ");
          browser.did = `attached ${clip(names, DID_NAME_MAX)}`;
          lead = `Attached ${names} to the page's file field from your working copy.`;
          break;
        }
        case "click": {
          const target = entry as RefEntry;
          const clicked = await this.clickAt(browser, page, target, () => {
            browser.did = `clicked ${nameOf(target)}`;
          });
          if (clicked === "covered") return covered(target);
          if (!clicked) return gone();
          lead = `Clicked ${labelOf(target)}.`;
          break;
        }
        case "set":
        case "type": {
          const target = entry as RefEntry;
          if (input.text === undefined)
            return invalid(`${input.action} needs text: what to enter.`);
          const text = input.text;
          if (input.at === "cursor") {
            if (!(await page.box(target.target))) return gone();
            const typed = await this.typeAtCursor(browser, page, refs, target, text, began);
            if (typeof typed !== "string") return typed;
            lead = typed;
            break;
          }
          // Clearing a field presses at its middle, which in a list picks whatever is there.
          if (input.action === "set" && !text && target.role === "listbox")
            // i18n-exempt: served to a crewmate model, not shown to a person
            return refused(`${labelOf(target)} is a list of options, which cannot be cleared.`);
          // A list takes the option of that label; anything else is typed into.
          if (input.action === "set" && text) {
            const picked = await this.pick(browser, page, target, text, moved, { orType: true });
            if (picked.kind === "refused") return refused(picked.words);
            if (picked.kind === "chosen") {
              lead = `Chose ${quoted(text)} in ${labelOf(target)}.`;
              break;
            }
          }
          // A list takes no typed words, and a press at its middle takes whatever option sits there.
          if (target.role === "listbox")
            // i18n-exempt: served to a crewmate model, not shown to a person
            return refused(
              `${labelOf(target)} is a list whose options could not be read, so nothing was picked. Move in it with press on its ref (ArrowDown, then Enter), then run ${browserCommand("snapshot")}.`,
            );
          const clicked = await this.clickAt(browser, page, target, () => {
            browser.did = `${typedWords(target, text)}${input.submit ? " and pressed Enter" : ""}`;
            refs.noteTyped(target.target, text);
          });
          if (clicked === "covered") return covered(target);
          if (!clicked) return gone();
          await page.focus(target.target, { selectAll: true });
          if (text) await page.insertText(text);
          else await page.press("Backspace");
          if (input.submit) await page.press("Enter");
          lead = text
            ? `Typed into ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`
            : `Cleared ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`;
          break;
        }
        case "select": {
          const target = entry as RefEntry;
          if (!input.option)
            return invalid("select needs option: the label of the option to choose.");
          const picked = await this.pick(browser, page, target, input.option, moved);
          if (picked.kind === "refused") return refused(picked.words);
          if (picked.kind === "not-a-list") {
            return refused(
              `${labelOf(target)} is not a list of options; click it, then click the option you want.`,
            );
          }
          lead = `Chose ${quoted(input.option)} in ${labelOf(target)}.`;
          break;
        }
        case "press": {
          const key = BROWSER_KEYS.find(
            (known) => known.toLowerCase() === input.key?.toLowerCase(),
          );
          if (!key) return invalid(`press needs key, one of: ${BROWSER_KEYS.join(", ")}.`);
          browser.did = `pressed ${key}`;
          if (entry) await page.focus(entry.target);
          await page.press(key as BrowserKey);
          lead = entry ? `Pressed ${key} on ${labelOf(entry)}.` : `Pressed ${key}.`;
          break;
        }
        case "scroll": {
          if (entry) {
            if (!(await page.box(entry.target))) return gone();
            browser.did = `scrolled to ${nameOf(entry)}`;
            lead = `Scrolled ${labelOf(entry)} into view.`;
            break;
          }
          if (!["up", "down", "top", "bottom"].includes(input.direction ?? "")) {
            return invalid(
              "scroll needs a ref to bring into view, or direction up, down, top or bottom.",
            );
          }
          browser.did = `scrolled ${input.direction}`;
          await page.scroll(input.direction as "up" | "down" | "top" | "bottom");
          lead = `Scrolled ${input.direction}.`;
          break;
        }
        default:
          return invalid(
            "action is one of click, type, select, set, press, scroll, hover, fill, drag or upload.",
          );
      }
      await this.awaitAction(page, before, input, entry);
      return answer(browser, lead, input.action === "scroll" ? { kind: "screen" } : TOP, {
        entry: actedPage,
        refs,
      });
    });
  }

  /**
   * Type at a field's own cursor (docs/task-browser.md, "Typing at the
   * cursor"): how the answer opens, or the refusal when nothing was typed.
   */
  private async typeAtCursor(
    browser: Browser,
    page: HostBrowserPage,
    refs: RefBook,
    field: RefEntry,
    text: string,
    began: number,
  ): Promise<string | BrowserAnswer> {
    const label = labelOf(field);
    if (!text) return invalid(TYPE_ANSWERS.empty);
    if (CONTROL_KEYS.test(text)) return invalid(TYPE_ANSWERS.controlKeys);
    const node = (await page.nodes()).find((node) => node.target === field.target);
    if (!node || !typedInto(node)) return refused(TYPE_ANSWERS.notAField(label));
    const left = began + TYPE_KEYS_MS - Date.now();
    const { typed, stopped } = await page.typeKeys(field.target, text, left);
    if (stopped === "password" && !typed) return refused(TYPE_ANSWERS.password(label));
    const characters = Array.from(text);
    refs.noteAdded(
      field.target,
      node.value === undefined ? "" : String(node.value),
      characters.slice(0, typed).join(""),
    );
    if (typed) browser.did = typedWords(field, text);
    return stopped
      ? TYPE_ANSWERS.stopped(label, typed, characters.length, stopped)
      : TYPE_ANSWERS.typed(label);
  }

  /**
   * Choose the option of that label in the list `target` names, opening a
   * closed one first. `not-a-list` leaves the element to the caller.
   */
  private async pick(
    browser: Browser,
    page: HostBrowserPage,
    target: RefEntry,
    option: string,
    moved: () => boolean,
    options?: { orType?: boolean },
  ): Promise<{ kind: "chosen" | "not-a-list" } | { kind: "refused"; words: string }> {
    const refuse = (words: string) => ({ kind: "refused" as const, words });
    const gone = () =>
      refuse(
        `${labelOf(target)} is not on the page now (hidden or removed); run ${browserCommand("snapshot")} to see the page as it is.`,
      );
    const chose = () => {
      browser.did = `chose ${quoted(clip(option, DID_NAME_MAX))} in ${nameOf(target)}`;
    };
    let chosen = await page.choose(target.target, option, options);
    const opened = chosen.kind === "closed";
    if (opened) {
      // At its middle, whatever the list holds there: that is its field or its words.
      const clicked = await this.clickAt(browser, page, { target: target.target }, () => {
        browser.did = `opened ${nameOf(target)}`;
      });
      if (!clicked) return gone();
      // The press may have moved the page, and the element number belongs to the old one.
      const stopped = () =>
        // i18n-exempt: served to a crewmate model, not shown to a person
        refuse(
          `${labelOf(target)} was opened and the page moved, so nothing was picked. Read the page with ${browserCommand("snapshot")}.`,
        );
      if (moved()) return stopped();
      // The list may draw, or fetch its options, some moments after the press.
      for (let poll = 0; poll < OPEN_POLLS; poll += 1) {
        await this.core.commands.sleep(WAIT_POLL_MS);
        if (moved()) return stopped();
        chosen = await page.choose(target.target, option, options);
        if (chosen.kind !== "closed" && chosen.kind !== "not-a-list") break;
      }
    }
    // i18n-exempt: each refusal is served to a crewmate model, not shown to a person
    switch (chosen.kind) {
      case "chosen":
        chose();
        return { kind: "chosen" };
      case "option":
        if (moved())
          return refuse(
            `${labelOf(target)} changed before the option was pressed, so nothing was picked. Read the page with ${browserCommand("snapshot")}.`,
          );
        // The host saw a press at its middle reach it.
        return (await this.clickAt(browser, page, { target: chosen.target }, chose))
          ? { kind: "chosen" }
          : gone();
      case "no-match":
        return refuse(
          `${labelOf(target)} has no option ${quoted(option)}. Its options: ${optionsOf(browser, chosen.options)}.`,
        );
      case "ambiguous":
        return refuse(
          `${labelOf(target)} shows more than one option ${quoted(option)}, so none was picked. ${
            chosen.apart
              ? "Name the one list that holds yours by its own ref."
              : "Move to yours with press on the list's ref (ArrowDown, then Enter)."
          }`,
        );
      case "disabled":
        return refuse(`The option ${quoted(option)} in ${labelOf(target)} is turned off.`);
      case "covered":
        return refuse(
          `Something on the page covers the option ${quoted(option)} in ${labelOf(target)}. Read the page with ${browserCommand("snapshot")}.`,
        );
      default:
        return opened
          ? refuse(
              `Clicked ${labelOf(target)} to open it, and it shows no options to choose. Read the page with ${browserCommand("snapshot")}.`,
            )
          : { kind: "not-a-list" };
    }
  }

  /**
   * The crewmate's files for the page's request, each a regular file inside
   * its task's working copy, by its own path there: a link out of the
   * working copy, or a path outside it, is refused.
   */
  private async workingCopyFiles(
    taskId: string,
    files: readonly string[],
  ): Promise<{ paths: string[] } | { refusal: string }> {
    const root = this.core.options.workingCopy?.(taskId);
    if (!root) return { refusal: "This task has no working copy to attach a file from." };
    const top = await realpath(root).catch(() => undefined);
    if (!top) return { refusal: "This task's working copy is not there to attach a file from." };
    const paths: string[] = [];
    for (const file of files) {
      const outside = `${quoted(file)} is not in your working copy: this browser attaches only files from it.`;
      const real = await realpath(resolve(root, file)).catch(() => undefined);
      if (!real) return { refusal: `${quoted(file)} is not a file in your working copy.` };
      if (!real.startsWith(`${top}${sep}`)) return { refusal: outside };
      if (
        real
          .slice(top.length + 1)
          .split(sep)
          .includes(".git")
      )
        return { refusal: outside };
      const kind = await stat(real).catch(() => undefined);
      if (!kind?.isFile())
        return { refusal: `${quoted(file)} is not a file in your working copy.` };
      paths.push(real);
    }
    return { paths };
  }

  /**
   * Click what a ref names at its place on the page, with no resize between
   * finding it and pressing it: a control at its middle, anything that may
   * hold a control where nothing in it is pressed instead. `found` runs once
   * it has a place, before the press; false when it has none.
   */
  private clickAt(
    browser: Browser,
    page: HostBrowserPage,
    entry: Pick<RefEntry, "target" | "clear">,
    found: () => void,
  ): Promise<boolean | "covered"> {
    return this.core.steadily(browser, async () => {
      let point: HostBrowserPoint;
      if (entry.clear) {
        const clear = await page.clearPoint(entry.target);
        if (clear === "covered") return clear;
        if (!clear) return false;
        point = clear;
      } else {
        const box = await page.box(entry.target);
        if (!box) return false;
        point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      found();
      await page.click(point);
      return true;
    });
  }

  /**
   * How many times to look for a same-document move. A link, Enter and a
   * submitted field look the longest; any other click looks too, so a move
   * that starts after the first moment is still the answer's page. Typing,
   * choosing and scrolling look once, and look further only if the address
   * or title has already changed.
   */
  private navPolls(input: BrowserActInput, entry?: RefEntry): number {
    if (
      (input.action === "click" && (entry?.role === "link" || entry?.role === "menuitem")) ||
      (input.action === "press" && input.key?.toLowerCase() === "enter") ||
      (input.action === "type" && input.submit === true)
    ) {
      return SOFT_NAV_POLLS;
    }
    // Any other click can open a page without a full load too, a little sooner.
    if (input.action === "click") return CLICK_NAV_POLLS;
    return 1;
  }

  /**
   * Wait for a same-document move to commit, then for the page to settle,
   * before the answer reads the address and the outline. A move that never
   * comes ends after its bound, so a click that only acts on this page does
   * not wait the whole bound.
   */
  private async awaitAction(
    page: HostBrowserPage,
    before: { url: string; title: string },
    input: BrowserActInput,
    entry: RefEntry | undefined,
  ): Promise<void> {
    const polls = this.navPolls(input, entry);
    const read = (fn: () => string): string => {
      try {
        return fn();
      } catch {
        // The page closed itself during the wait. The click already happened.
        return "";
      }
    };
    const sleep = (ms: number): Promise<void> => this.core.commands.sleep(ms);
    try {
      for (let poll = 0; poll < polls; poll += 1) {
        await sleep(poll === 0 && polls === 1 ? ACT_SETTLE_MS : WAIT_POLL_MS);
        const url = read(() => page.url());
        const title = read(() => page.title());
        // An empty address is a page that closed itself. The click already landed.
        if (url === "") return;
        if (url === before.url && title === before.title) continue;
        await page.settle();
        for (let quiet = 0; quiet < POST_NAV_POLLS; quiet += 1) await sleep(WAIT_POLL_MS);
        await page.settle();
        return;
      }
      await page.settle();
    } catch {
      // A page that closed itself has already been acted on.
    }
  }
}
