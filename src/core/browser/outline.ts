/**
 * The page as a crewmate reads it (docs/task-browser.md, "What a crewmate
 * reads"): the browser's own accessibility tree, folded into one short line
 * per heading, piece of text, control and element the page makes clickable
 * without calling it a control. Each control and each clickable element
 * carries a ref (`g3:e5`) that its commands take: it names its page's book
 * (`g3`) as well as the control (`e5`), so it is refused anywhere but on the
 * page that gave it, never used on another page's element. A line whose own
 * words hide a key carries one too, so a bring can point at the key it
 * never shows (docs/secrets.md, "Bringing a key a website shows"). A ref stays the
 * same for the same element until the page moves to a new address,
 * including a move that does not load a new document.
 *
 * Pure: the host reads the tree (`HostBrowserPage.nodes`), this module
 * writes the words. A password field's value never appears, and once the
 * captain has held the page neither does any text typed into it that the
 * crewmate did not type itself (`OutlineOptions.typedOnly`), nor a key in
 * a format a service issues or words shaped like one
 * (`OutlineOptions.hideKeys`). A line shows
 * a time element's machine-readable time and a title tooltip, and a passage
 * longer than the line can be read in full (`passageOf`). Which of the
 * lines one answer shows is `window.ts`'s.
 *
 * A frame's own document, which the host reads beneath the frame's node,
 * reads under a line naming its site, by the same rules; a frame of a
 * known human check says so, and its controls' refs carry it, so the
 * crewmate's commands refuse them (docs/task-browser.md, "Frames").
 */

import { cutText } from "@shared/textCut";
import type { Clickable } from "./clickable";
import { browserCommand } from "./commandWords";
import { HiddenValues } from "./hiddenValues";
import { type PageKeyRule, pageKeyRule } from "./keyShapes";

/** One accessibility node, as the host reads it off the page. */
export type BrowserNode = {
  id: string;
  role: string;
  name: string;
  value?: string;
  ignored: boolean;
  childIds: readonly string[];
  /** The page element behind the node, which the host can act on; absent for a virtual node. */
  target?: number;
  /** The node's states: checked, disabled, expanded, selected, level, url, focused... */
  properties: Readonly<Record<string, string | number | boolean>>;
  /**
   * Whether the page's window shows the element now: absent when the host
   * could not tell, as for an element the page does not lay out.
   */
  onScreen?: boolean;
  /** Where the page's window shows the element, in the page's own pixels from the window's top left. */
  box?: { x: number; y: number; width: number; height: number };
  /**
   * Where the element's own document lays its text out, in that document's
   * pixels, whether or not the window shows it now.
   */
  layout?: { x: number; y: number; width: number; height: number };
  /**
   * For a frame whose document the host read (its children): that
   * document's address, which its line names the site of.
   */
  frameUrl?: string;
  /**
   * The elements whose words the browser put together into `name`, in
   * order: the control's label, or what `aria-labelledby` names. Empty when
   * the page wrote the name out itself, such as in `aria-label`; absent when
   * the node's own content names it, or the host could not tell. An element
   * here that no node stands for may hold text someone typed.
   */
  namedBy?: readonly number[];
  /**
   * Whether the page itself has typed text in the element that the tree may
   * not give: in a field it leaves out, such as one the page does not draw, or
   * has no node for. The browser still puts it in the names it builds from there.
   */
  typedInside?: boolean;
  /**
   * On a document's first node: the typed text it draws that its tree does
   * not read, with `unknown` where the host could not tell. Never read out:
   * it only keeps a picture from being taken.
   */
  drawnTyped?: readonly (DrawnTyped | "unknown")[];
  /**
   * On the page's first node: every word a picture shows, its frames'
   * included (`drawnText` in `reading.ts`). Never read out, as `drawnTyped`
   * is not.
   */
  drawnText?: DrawnText;
  /** How the page makes the element clickable, whatever its role (`clickable.ts`). */
  clickable?: Clickable;
  /** The browser's tree has no such node: the host added it for a clickable element. */
  added?: true;
  /** The browser draws this list of options itself (`select`), so none of them is on the page to be clicked. */
  nativeList?: true;
};

/** The words a picture shows, in the page's reading order, and whether the tree leaves any out. */
export type DrawnText = { pieces: readonly DrawnPiece[]; unread: boolean };

/**
 * A piece of text, a field's own included; a field's hint, a list's option or
 * an image's words, which are `aside`, since they name no key after them; or
 * the element of a frame from another site, where that frame's own words go.
 */
export type DrawnPiece = { text: string; aside?: boolean } | { frame: number };

/** A field or an editable part, and the text it holds. */
export type DrawnTyped = { target: number; text: string };

/**
 * What a ref names: the element, the words the crewmate read it by, the site
 * of the human check it sits in, which only the captain answers, and whether
 * a click on it must find a place clear of what is inside it.
 */
export type RefEntry = {
  ref: string;
  target: number;
  role: string;
  name: string;
  check?: string;
  clear?: true;
};

/** A ref as the outline writes it: its book, then its control, as in `g3:e5`. */
export const REF_PATTERN = "g\\d+:e\\d+";

export function parseRef(ref: string): { book: number; control: number } | undefined {
  const match = /^g(\d+):e(\d+)$/.exec(ref.trim().toLowerCase());
  return match ? { book: Number(match[1]), control: Number(match[2]) } : undefined;
}

/**
 * The refs of one document: the same element keeps its ref across reads,
 * and a new address starts a new book (the caller replaces it, including
 * a move that does not load a new document, and also when the captain
 * hands the page back). A book takes its number from `mint` when a read
 * first names a ref from it, and every ref it gives carries that number.
 */
export class RefBook {
  private readonly byTarget = new Map<number, RefEntry>();
  private readonly byRef = new Map<string, RefEntry>();
  /** What the crewmate typed into each element, in this book's time. */
  private readonly typed = new Map<number, string>();
  private next = 1;
  private book: number | undefined;

  constructor(private readonly mint: () => number) {}

  get number(): number | undefined {
    return this.book;
  }

  refFor(target: number, role: string, name: string, check?: string, clear = false): string {
    const read: Omit<RefEntry, "ref"> = {
      target,
      role,
      name,
      ...(check ? { check } : {}),
      ...(clear ? { clear: true } : {}),
    };
    const known = this.byTarget.get(target);
    if (known) {
      delete known.check;
      delete known.clear;
      Object.assign(known, read);
      return known.ref;
    }
    this.book ??= this.mint();
    const entry: RefEntry = { ref: `g${this.book}:e${this.next}`, ...read };
    this.next += 1;
    this.byTarget.set(target, entry);
    this.byRef.set(entry.ref, entry);
    return entry.ref;
  }

  /** Whether the book already gave the element a ref, which its line then keeps. */
  names(target: number): boolean {
    return this.byTarget.has(target);
  }

  resolve(ref: string): RefEntry | undefined {
    return this.byRef.get(ref.trim().toLowerCase());
  }

  /** The crewmate typed this into the element, replacing what it held. */
  noteTyped(target: number, text: string): void {
    this.typed.set(target, text);
  }

  /**
   * The crewmate typed this at the element's cursor, which held `held`. The
   * whole is the crewmate's to read only when all of `held` was.
   */
  noteAdded(target: number, held: string, text: string): void {
    const own = this.holdsTyped(target, held) ? this.typed.get(target) : "";
    if (own || !squash(held)) this.typed.set(target, `${own}${text}`);
  }

  /** Whether the element holds just what the crewmate typed into it: then it is the crewmate's to read. */
  holdsTyped(target: number, value: string): boolean {
    const typed = this.typed.get(target);
    return typed !== undefined && squash(typed) === squash(value);
  }
}

/**
 * Where a ref the current page's book does not hold came from, read off
 * the browser's books: the words a crewmate reads say which, so it never
 * guesses that an old ref still names something.
 */
export type RefStanding =
  /** Not written as a whole ref, such as a bare `e5`. */
  | { kind: "not-a-ref" }
  /** The current page's own book, which never gave this control. */
  | { kind: "this-page" }
  /** The other page's book, while this one is current. */
  | { kind: "other-page"; page: number; current: number }
  /** A page of this browser that has since moved to a new address or closed. */
  | { kind: "earlier-page" }
  /** A page from before the captain last handed this browser back. */
  | { kind: "handed-back" }
  | { kind: "earlier-browser" }
  /** No book this browser's task has had. */
  | { kind: "unknown" };

export const REF_FROM_EARLIER_PAGE =
  "is from a page this browser showed before it moved to a new address or closed";

export const REF_FROM_BEFORE_HANDBACK =
  "is from before the captain handed this browser back, and refs from then are gone";

const REF_LOOK_AGAIN = `Use a ref from the latest answer, or run ${browserCommand("snapshot")} for the page's refs now.`;

/** The words that refuse a ref, by where it stands; none is ever used on another element. */
export function refusedRefWords(ref: string, standing: RefStanding): string {
  const shown = ref.trim();
  switch (standing.kind) {
    case "not-a-ref":
      return `${JSON.stringify(shown)} is not a whole ref. A ref names the page it came from as well as its control, and is copied whole, with its g number, from the latest answer.`;
    case "this-page":
      return `There is no ${shown} on the page now. ${REF_LOOK_AGAIN}`;
    case "other-page":
      return `${shown} is a ref on page ${standing.page}, and your commands act on page ${standing.current} now. Use this page's refs, or switch with ${browserCommand(`selectpage ${standing.page}`)}.`;
    case "earlier-page":
      return `${shown} ${REF_FROM_EARLIER_PAGE}, so it is not used on the page now. ${REF_LOOK_AGAIN}`;
    case "handed-back":
      return `${shown} ${REF_FROM_BEFORE_HANDBACK}. ${REF_LOOK_AGAIN}`;
    case "earlier-browser":
      return `${shown} is from a browser this task had before, which has stopped. ${REF_LOOK_AGAIN}`;
    case "unknown":
      return `There is no ${shown} in this browser. ${REF_LOOK_AGAIN}`;
  }
}

/** Controls a crewmate can act on; each gets a ref when the host can reach its element. */
const CONTROLS = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "treeitem",
  "option",
  "ToggleButton",
  "PopUpButton",
]);

/** Controls whose value is what someone typed or chose. */
const FIELDS = new Set(["textbox", "searchbox", "combobox", "slider", "spinbutton"]);

/** Fields that hold what someone typed, whatever the browser says of them. */
const TYPED = new Set(["textbox", "searchbox", "spinbutton"]);

/**
 * Whether a node holds text someone typed: a typed field, or anything the
 * browser marks editable - an input a list completes, a part of the page
 * one writes in. A list's chosen option is one of the site's own words.
 */
export function typedInto(node: BrowserNode): boolean {
  return TYPED.has(node.role) || Boolean(node.properties.editable);
}

/** Whether a node is a frame, whose content is another document's. */
export function isFrame(node: BrowserNode): boolean {
  return node.role === "Iframe" || node.role === "IframePresentational";
}

/** Whether what a node holds may name it: never a document, a frame or a field. */
function namedByContent(node: BrowserNode): boolean {
  return node.role !== "RootWebArea" && !isFrame(node) && !FIELDS.has(node.role);
}

/** What `typedHidden` answers: the page's nodes, and which of them hold the text it kept back. */
export type TypedHidden = {
  nodes: BrowserNode[];
  /** Nodes with such text somewhere in their content, that the tree reads and a picture would show. */
  around: ReadonlySet<string>;
};

/**
 * A page's nodes with the text someone typed kept out of every name
 * (`OutlineOptions.typedOnly`). Text the crewmate typed itself (`refs`)
 * still reads.
 *
 * The browser builds a name from a label or from content, and a field in
 * there gives its value: a radio labelled `Other: [box]` is named by what was
 * typed in the box. Each name that may take such text in is put together again
 * from the same parts, `(value hidden)` in the field's place. It goes by the
 * parts a name came from, never by finding the typed text in it: a single
 * typed digit is in many names that hold nothing typed, and the browser spaces
 * the text its own way.
 *
 * The browser's rules for names are long and its own to change, so the words
 * put together again only ever come from parts that hold no typed text, and
 * they stand for the browser's name wherever the two differ.
 */
export function typedHidden(nodes: readonly BrowserNode[], refs?: RefBook): TypedHidden {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map(nodes.flatMap((node) => node.childIds.map((id) => [id, node.id])));
  const childrenOf = (node: BrowserNode): BrowserNode[] =>
    node.childIds.flatMap((id) => byId.get(id) ?? []);
  const showsText = (node: BrowserNode): boolean =>
    flat(String(node.value ?? "")) !== "" ||
    (node.role === "StaticText" ? flat(node.name) !== "" : childrenOf(node).some(showsText));

  const kept = new Set<string>();
  const around = new Set<string>();
  const keep = (node: BrowserNode): void => {
    kept.add(node.id);
    for (const child of childrenOf(node)) keep(child);
  };
  const find = (node: BrowserNode): void => {
    const value = String(node.value ?? "");
    const holds = typedInto(node) && (FIELDS.has(node.role) ? flat(value) !== "" : showsText(node));
    if (!holds) {
      for (const child of childrenOf(node)) find(child);
      return;
    }
    if (value && node.target !== undefined && refs?.holdsTyped(node.target, value)) return;
    keep(node);
    for (let up = parents.get(node.id); up && !around.has(up); up = parents.get(up)) around.add(up);
  };
  for (const node of nodes) if (!parents.has(node.id)) find(node);

  const byTarget = new Map<number, BrowserNode>();
  for (const node of nodes) {
    if (node.target !== undefined && !byTarget.has(node.target)) byTarget.set(node.target, node);
  }
  const sourcesOf = (node: BrowserNode): BrowserNode[] =>
    (node.namedBy ?? []).flatMap((target) => byTarget.get(target) ?? []);

  const namedByMissing = (node: BrowserNode): boolean =>
    node.namedBy?.some((target) => !byTarget.has(target)) ?? false;
  const holding = new Set(kept);
  for (const node of nodes) if (node.typedInside || namedByMissing(node)) holding.add(node.id);
  if (holding.size === 0) return { nodes: [...nodes], around };

  // Every node whose words may take kept text in: what it sits in, and what either one names.
  const takers = new Map<string, string[]>();
  for (const node of nodes) {
    for (const part of [...childrenOf(node), ...sourcesOf(node)]) {
      const known = takers.get(part.id);
      if (known) known.push(node.id);
      else takers.set(part.id, [node.id]);
    }
  }
  // A set's own loop reaches what is added to it on the way.
  for (const id of holding) for (const taker of takers.get(id) ?? []) holding.add(taker);

  /** What the parts of a name, or a node's content alone, say without the kept text. */
  const composed = (named: BrowserNode, parts: readonly BrowserNode[]): string => {
    const read = new Set<string>();
    const wordsOf = (node: BrowserNode): string[] => {
      if (read.has(node.id) || SILENT.has(node.role)) return [];
      read.add(node.id);
      // The browser leaves a field's own value out of the label it sits in.
      if (node === named) return kept.has(node.id) ? [] : childrenOf(node).flatMap(wordsOf);
      // What the page hides mostly names nothing; where it does, the browser's name has more words.
      if (kept.has(node.id)) return node.ignored ? [] : [HIDDEN_VALUE_WORDS];
      const clear = !holding.has(node.id);
      const own = (clear && flat(String(node.value ?? ""))) || flat(node.name);
      if (own && (clear || node.namedBy?.length === 0)) return [own];
      return (node.namedBy?.length ? sourcesOf(node) : childrenOf(node)).flatMap(wordsOf);
    };
    return parts
      .flatMap(wordsOf)
      .filter((word, at, words) => word !== HIDDEN_VALUE_WORDS || word !== words[at - 1])
      .join(" ");
  };
  /** The browser's own words where the clear ones account for them all, else the clear ones. */
  const accounted = (given: string, clear: string): string => {
    if (unspaced(given) === unspaced(clear)) return given;
    return clear.includes(HIDDEN_VALUE_WORDS) ? clear : flat(`${clear} ${HIDDEN_VALUE_WORDS}`);
  };

  const holds = (parts: readonly BrowserNode[]): boolean =>
    parts.some((part) => holding.has(part.id));
  return {
    around,
    nodes: nodes.map((node) => {
      if (!holding.has(node.id)) return node;
      const value = String(node.value ?? "");
      const content = childrenOf(node);
      const inContent = kept.has(node.id) || node.typedInside === true || holds(content);
      const sources = sourcesOf(node);
      const inName = node.namedBy
        ? namedByMissing(node) || holds(sources)
        : inContent && namedByContent(node);
      const name =
        node.name && inName
          ? accounted(node.name, composed(node, node.namedBy ? sources : content))
          : node.name;
      // A list the page draws itself takes its value from its content, as a name may.
      const inValue =
        FIELDS.has(node.role) &&
        inContent &&
        (kept.has(node.id) || accounted(value, composed(node, content)) !== value);
      return { ...node, name, ...(inValue ? { value: "•" } : {}) };
    }),
  };
}

/**
 * Whether a picture of the page would show typed text that no line of its
 * outline answers for, less what the crewmate typed itself (`refs`).
 */
export function unreadTypedOn(
  nodes: readonly BrowserNode[],
  refs: RefBook,
): "none" | "some" | "unknown" {
  const found = nodes.flatMap((node) => node.drawnTyped ?? []);
  if (found.some((each) => each !== "unknown" && !refs.holdsTyped(each.target, each.text)))
    return "some";
  return found.includes("unknown") ? "unknown" : "none";
}

/**
 * Whether a picture of the page would show a key its tree does not read. The
 * words it draws are judged as a page's own are (`keysHidden`), so one rule
 * says what a key is; the page's own come with them, since words anywhere on
 * a page name its recovery codes, its title and what is around a frame included.
 */
export function unreadKeyOn(nodes: readonly BrowserNode[], known?: HiddenValues): boolean {
  const drawn = nodes.find((node) => node.drawnText)?.drawnText;
  if (!drawn?.unread) return false;
  const words = drawn.pieces.flatMap((piece, at): BrowserNode[] =>
    "frame" in piece
      ? []
      : [
          {
            id: `${at}`,
            role: piece.aside ? "generic" : "StaticText",
            name: piece.text,
            ignored: false,
            properties: {},
            childIds: [],
          },
        ],
  );
  return keysHidden(words, nodes, known).hidden;
}

/** One line each, their text folded into its name; what else in them can be used gets a line beneath. */
const LEAVES = new Set([...CONTROLS, "heading", "image", "img", "math", "meter", "progressbar"]);

/** Roles that frame what they hold: a line of their own, their content indented beneath. */
const FRAMES = new Set([
  "navigation",
  "main",
  "banner",
  "contentinfo",
  "complementary",
  "search",
  "form",
  "dialog",
  "alertdialog",
  "alert",
  "status",
  "list",
  "listitem",
  "table",
  "row",
  "grid",
  "tablist",
  "tabpanel",
  "menu",
  "menubar",
  "tree",
  "radiogroup",
  "toolbar",
  "article",
  "figure",
]);

/** Named only, a group or region is a frame too; unnamed it says nothing. */
const NAMED_FRAMES = new Set(["group", "region"]);

/** Unnamed, these hold one thing of a list or a table, so one the page makes clickable is a row, and one in a row is its words. */
const ITEMS = new Set(["listitem", "row", "article", "figure"]);

/** Leaves that only say something, so in a row their words are the row's. */
const WORDED = new Set(["heading", "image", "img"]);

/** The role of a line for an element the page makes clickable without calling it a control. */
export const CLICKABLE = "clickable";

/** Nodes that never say anything a reader needs. */
const SILENT = new Set(["InlineTextBox", "ListMarker", "LineBreak", "MenuListPopup"]);

/** Option names a list's line shows before it says how many more there are. */
const OPTIONS_SHOWN = 12;

/** Characters of a name or a passage one outline line shows before it says the rest was cut. */
export const TEXT_SHOWN = 2_000;

/** Characters of one passage `passageOf` reads in full before it says how many remain. */
export const FULL_TEXT_MAX = 80_000;

/** What a line says when its text was cut, so a later read can ask for the rest by its ref. */
export const CUT_SHORT = "cut short";

const NAME_MAX = TEXT_SHOWN;

/** Chromium draws a password field's value as bullets; such a value is never read out. */
const HIDDEN_VALUE = /^•+$/;

export const HIDDEN_VALUE_WORDS = "(value hidden)";

const HIDDEN_TEXT_LINE = `editable text ${HIDDEN_VALUE_WORDS}`;

function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unspaced(text: string): string {
  return text.replace(/\s+/g, "");
}

function squash(text: string): string {
  const line = flat(text);
  return line.length > NAME_MAX ? `${cutText(line, NAME_MAX - 1)}…` : line;
}

function cutShort(text: string): boolean {
  return flat(text).length > NAME_MAX;
}

/** A time and a title tooltip the outline names, kept short enough for one line. */
type Mark = { datetime?: string; title?: string };

function markText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function clipMark(text: string, max: number): string {
  return text.length > max ? `${cutText(text, max - 1)}…` : text;
}

/**
 * Each node's machine-readable time and title tooltip. A `datetime` or
 * `title` on an element applies to the text inside it; an accessible
 * description applies only to its own node.
 */
export function marksById(nodes: readonly BrowserNode[]): Map<string, Mark> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Set(nodes.flatMap((node) => node.childIds));
  const marks = new Map<string, Mark>();
  const collect = (id: string, from?: Mark): void => {
    const node = byId.get(id);
    if (!node) return;
    const datetime = markText(node.properties.datetime) ?? from?.datetime;
    const ownTitle = markText(node.properties.title);
    const title = ownTitle ?? from?.title ?? markText(node.properties.description);
    if (datetime || title) {
      marks.set(id, {
        ...(datetime ? { datetime } : {}),
        ...(title ? { title } : {}),
      });
    }
    const passed: Mark = {
      ...(datetime ? { datetime } : {}),
      ...(ownTitle || from?.title ? { title: ownTitle ?? from?.title } : {}),
    };
    // A frame's document is its own: the frame's title names the frame, not what is inside it.
    const next = !isFrame(node) && (passed.datetime || passed.title) ? passed : undefined;
    for (const child of node.childIds) collect(child, next);
  };
  for (const node of nodes) {
    if (!children.has(node.id)) collect(node.id);
  }
  return marks;
}

/** The time and the title a line adds in brackets, of every node whose words it shows. */
function annotation(
  shown: readonly BrowserNode[],
  marks: ReadonlyMap<string, Mark>,
  said?: string,
): string {
  const bits = shown.flatMap((node) => {
    const mark = marks.get(node.id);
    if (!mark) return [];
    const title = mark.title && flat(mark.title);
    const told = title === flat(node.name) || mark.title === mark.datetime || said === title;
    return [
      ...(mark.datetime ? [`time: ${clipMark(mark.datetime, 80)}`] : []),
      ...(mark.title && !told ? [`title: ${JSON.stringify(clipMark(mark.title, 200))}`] : []),
    ];
  });
  return bits.length > 0 ? ` (${[...new Set(bits)].join(", ")})` : "";
}

/**
 * One node's passage in full, for a crewmate that was shown a cut line.
 * The same protection as the outline: a password, and once the captain has
 * held the page any text the crewmate did not type itself, is never read out.
 * `rule` is the whole page's rule for a key, since a label or a list of
 * codes elsewhere on the page decides too.
 */
export function passageOf(
  page: BrowserNode,
  refs: RefBook,
  options: OutlineOptions = {},
  rule: PageKeyRule = pageKeyRule([page]),
): { hidden: true } | { hidden: false; text: string; omitted: number } {
  // What the crewmate typed is matched before a key in it is hidden: hidden, it never matches.
  const typed = page.value === undefined ? "" : String(page.value);
  const own = page.target !== undefined && refs.holdsTyped(page.target, typed || page.name);
  const node = options.hideKeys ? nodeKeysHidden(page, rule).node : page;
  const value = node.value === undefined ? "" : String(node.value);
  if (HIDDEN_VALUE.test(value) || (options.typedOnly && typedInto(node) && !own)) {
    return { hidden: true };
  }
  const raw = FIELDS.has(node.role) && value ? value : node.name;
  const text = raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return { hidden: false, ...wholePassage(text) };
}

/** A passage within what one answer reads out, and how much of it is left. */
function wholePassage(text: string): { text: string; omitted: number } {
  if (text.length <= FULL_TEXT_MAX) return { text, omitted: 0 };
  return { text: cutText(text, FULL_TEXT_MAX), omitted: text.length - FULL_TEXT_MAX };
}

/**
 * What a clickable line says in full, put together from the pieces in it as
 * the line itself is: no one node of the page holds it. Nothing when no line
 * carries the ref.
 */
export function rowPassage(
  page: readonly BrowserNode[],
  refs: RefBook,
  ref: string,
  options: OutlineOptions = {},
): { text: string; omitted: number } | undefined {
  const row = outlinePage(page, refs, options).lines.find(
    (line) => line.role === CLICKABLE && line.text.includes(` [${ref}]`),
  );
  return row && wholePassage(row.full ?? "");
}

function quoted(text: string): string {
  return JSON.stringify(squash(text));
}

/**
 * A link's address, shortened to its path when it stays on the page's own
 * site; without its query and fragment when `bare`, where a signed-in
 * site keeps tokens and codes.
 */
function shortAddress(href: string, pageUrl: string | undefined, bare: boolean): string {
  try {
    const url = new URL(href);
    if (bare) {
      url.search = "";
      url.hash = "";
    }
    const page = pageUrl ? new URL(pageUrl) : undefined;
    if (page && url.origin === page.origin) return `${url.pathname}${url.search}${url.hash}`;
    return url.href;
  } catch {
    return href;
  }
}

/** Whether an outline line is a control or heading named exactly `text`; a row names itself alone. */
function namesLine(line: string | undefined, text: string): boolean {
  if (!line) return false;
  const body = line.trimStart();
  return !/^(text|clickable) /.test(body) && body.includes(` ${quoted(text)}`);
}

function stateWords(node: BrowserNode): string[] {
  const props = node.properties;
  const words: string[] = [];
  if (node.role === "heading" && typeof props.level === "number")
    words.push(`level ${props.level}`);
  if (props.checked === "true" || props.checked === true) words.push("checked");
  else if (props.checked === "mixed") words.push("partly checked");
  else if (props.checked === "false" || props.checked === false) words.push("not checked");
  if (props.pressed === "true" || props.pressed === true) words.push("pressed");
  if (props.selected === true && node.role !== "option") words.push("selected");
  if (props.expanded === true) words.push("expanded");
  else if (props.expanded === false) words.push("collapsed");
  if (props.disabled === true) words.push("disabled");
  if (props.readonly === true) words.push("read-only");
  if (props.required === true) words.push("required");
  if (props.invalid === "true") words.push("invalid");
  if (props.focused === true) words.push("focused");
  return words;
}

export type OutlineOptions = {
  /** The page's address, so a link to the same site reads as its path. */
  pageUrl?: string;
  /** Links read without their query and fragment: the page may show the captain's account. */
  withholdQueries?: boolean;
  /**
   * Text typed into the page - a typed field's value, an editable part's
   * text, either one in the name of what holds it (`typedHidden`) - read out
   * only where it is just what the crewmate typed itself
   * (`RefBook.noteTyped`): once the captain has held the page, any other
   * may be what he typed - a card number, a code - whether or not he sent it.
   */
  typedOnly?: boolean;
  /**
   * A key in a format a service issues (`keyFormats.ts`) reads as
   * `[key hidden]` wherever the page's words reach the crewmate - a name,
   * a value, an address, a tooltip - and so do words shaped like a key
   * (`keyShapes.ts`) and recovery codes, and an address that holds one of
   * those; a search or wait never finds one: once the captain has held the
   * page, it may show a key he just made.
   */
  hideKeys?: boolean;
  /** What the page's browser has hidden before, which this read hides too and adds to. */
  hiddenValues?: HiddenValues;
  /**
   * Whether a search asks for some words, read on a line by its number. A
   * plain line of those gets a ref too, and so does the piece of a clickable
   * line that says them, since a page may listen for its clicks from far
   * above, where nothing tells which part of it a click is for.
   */
  found?: (words: string, line: number) => boolean;
};

/**
 * The page's nodes with every key in a known format, every run shaped like
 * a key and every recovery code hidden in their words
 * (`OutlineOptions.hideKeys`), and whether any was: then a picture would
 * show it. `around` is what else the page says (`pageKeyRule`).
 */
export function keysHidden(
  nodes: readonly BrowserNode[],
  around: readonly BrowserNode[] = [],
  known?: HiddenValues,
): {
  nodes: BrowserNode[];
  hidden: boolean;
} {
  const rule = pageKeyRule(nodes, around, known);
  const read = nodes.map((node) => nodeKeysHidden(node, rule));
  return { nodes: read.map((each) => each.node), hidden: read.some((each) => each.hidden) };
}

function nodeKeysHidden(
  node: BrowserNode,
  rule: PageKeyRule,
): { node: BrowserNode; hidden: boolean } {
  let hidden = false;
  const hide = <T>(value: T): T => {
    if (typeof value !== "string") return value;
    const read = rule(node, value);
    if (read !== value) hidden = true;
    return read as T;
  };
  const properties: Record<string, string | number | boolean> = {};
  // A link's address is hidden once shortened (`leafLine`): hidden first, it may not parse.
  for (const [key, value] of Object.entries(node.properties)) {
    properties[key] = key === "url" ? value : hide(value);
  }
  return {
    node: {
      ...node,
      name: hide(node.name),
      ...(node.value !== undefined ? { value: hide(node.value) } : {}),
      properties,
    },
    hidden,
  };
}

/**
 * The issuers of human checks, by the address of the frame they draw in
 * (docs/task-browser.md, "Frames"): a list of their own hosts and paths,
 * a floor and never a claim that nothing else is one. A crewmate reads
 * such a frame and never answers it; only the captain does.
 */
const HUMAN_CHECKS: readonly { host: RegExp; path?: RegExp }[] = [
  { host: /^challenges\.cloudflare\.com$/ },
  { host: /(^|\.)hcaptcha\.com$/ },
  { host: /^(www\.)?(google|recaptcha)\.(com|net)$/, path: /^\/recaptcha\// },
  { host: /(^|\.)(arkoselabs|funcaptcha)\.com$/ },
  { host: /(^|\.)captcha-delivery\.com$/ },
];

/** The host a web address names; none for any other address, such as `data:`, which may hold a page's whole content. */
export function frameHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

export function humanCheckOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const found = HUMAN_CHECKS.some(
      (check) => check.host.test(host) && (!check.path || check.path.test(parsed.pathname)),
    );
    return found ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

// i18n-exempt: served to a crewmate model, not shown to a person
export const HUMAN_CHECK_WORDS =
  "a human check, which only the captain answers; on a search engine's page, search another way instead";

/** One line of the outline, and what a window needs to know of it (`window.ts`). */
export type OutlineLine = {
  /** The line as the crewmate reads it, indented by its depth. */
  text: string;
  depth: number;
  /** The node's role; `text` for a piece of text. */
  role: string;
  /** Whether the page's window shows it now, when the host could tell. */
  onScreen?: boolean;
  /**
   * What a search for words reads: the line, and the whole of a passage it
   * shows cut short. Never text the outline keeps back.
   */
  words: string;
  /** The whole of what a clickable line says, which its ref reads when the line shows it cut short. */
  full?: string;
};

export type Outline = {
  /** Every line of the outline, joined: the whole page as the crewmate reads it. */
  text: string;
  lines: OutlineLine[];
  /** Every piece of text the page shows, for a wait on some words to appear. */
  words: string;
  /**
   * What holds text `typedOnly` kept back, one each as its line
   * names it (`textbox "Card number" [g1:e1]`), wherever it is on the page:
   * a picture would show it.
   */
  withheld: string[];
  /** Whether a key, in a known format or shaped like one, reads as `[key hidden]` somewhere on the page. */
  keys: boolean;
};

/**
 * Fold the tree into the crewmate's outline, giving each reachable control
 * a ref from `refs`. The root is the node no other node names as a child.
 */
export function outlinePage(
  page: readonly BrowserNode[],
  refs: RefBook,
  options: OutlineOptions = {},
): Outline {
  const typing = options.typedOnly ? typedHidden(page, refs) : undefined;
  const read = typing?.nodes ?? page;
  const known = options.hiddenValues ?? new HiddenValues();
  const hiding = options.hideKeys ? keysHidden(read, [], known) : { nodes: read, hidden: false };
  const nodes = hiding.nodes;
  const onPage = new Map(read.map((node) => [node.id, node]));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map(nodes.flatMap((node) => node.childIds.map((id) => [id, node] as const)));
  const roots = nodes.filter((node) => !parents.has(node.id));
  const lines: OutlineLine[] = [];
  const words: string[] = [];
  const withheld: string[] = [];
  let linkKeys = false;
  const seen = new Set<string>();
  const marks = marksById(nodes);
  /** What a search may give a ref to: the node of a line with none, and each piece of a row that has several. */
  const plain = new Map<OutlineLine, readonly BrowserNode[]>();

  const emit = (
    depth: number,
    line: string,
    role: string,
    onScreen: boolean | undefined,
    full?: string,
  ): OutlineLine => {
    const text = `${"  ".repeat(depth)}${line}`;
    const emitted: OutlineLine = {
      text,
      depth,
      role,
      ...(onScreen !== undefined ? { onScreen } : {}),
      words: full ? `${line}\n${full}` : line,
      ...(full && role === CLICKABLE ? { full } : {}),
    };
    lines.push(emitted);
    return emitted;
  };
  /** Whether a node's own words hide a key: its value, tooltip or address do not count. */
  const namesHidden = (node: BrowserNode): boolean => onPage.get(node.id)?.name !== node.name;
  const lastLine = (): string | undefined => lines.at(-1)?.text;

  /** The human check each element holds, by the element's id: a press on it could reach the check. */
  const checkInside = new Map<string, string>();
  for (const node of nodes) {
    const check = humanCheckOf(node.frameUrl);
    let holder = check && parents.get(node.id);
    while (check && holder && !checkInside.has(holder.id)) {
      checkInside.set(holder.id, check);
      holder = parents.get(holder.id);
    }
  }

  /**
   * The human check a press on an element could reach. What is no control of
   * its own, such as a piece of a row's words, hands its press to the
   * clickable element it stands in, so that element's check is its own too.
   */
  const checkReached = (node: BrowserNode): string | undefined => {
    let taker: BrowserNode | undefined = node;
    while (taker && !taker.clickable && !isControl(taker) && !isFrame(taker))
      taker = parents.get(taker.id);
    return checkInside.get((taker && !isFrame(taker) ? taker : node).id);
  };

  /**
   * A node's ref as its line writes it. Only a control that holds none other
   * is pressed at its middle, wherever that is.
   */
  const refOf = (
    node: BrowserNode,
    role: string,
    name: string,
    check: string | undefined,
    clear = true,
  ): string => {
    if (node.target === undefined) return "";
    return ` [${refs.refFor(node.target, role, name, check ?? checkReached(node), clear)}]`;
  };

  const named = (node: BrowserNode): boolean =>
    node.target !== undefined && refs.names(node.target);

  /** Whether an element whose role names no control has its ref on the line: a click, a key or a search asks for one. */
  const refers = (node: BrowserNode): boolean =>
    node.clickable !== undefined || namesHidden(node) || named(node);

  const optionNames = (node: BrowserNode): string[] => {
    const names: string[] = [];
    const walk = (id: string): void => {
      const child = byId.get(id);
      if (!child || seen.has(child.id)) return;
      seen.add(child.id);
      if (child.role === "option" || child.role === "MenuListOption") {
        if (child.name) names.push(squash(child.name));
        return;
      }
      for (const next of child.childIds) walk(next);
    };
    for (const id of node.childIds) walk(id);
    return names;
  };

  const leafLine = (node: BrowserNode, head: string, listed: boolean): string => {
    const value = node.value === undefined ? "" : String(node.value);
    let line = head;
    // A field inside this one reads as part of its line, so this line answers for it.
    const holds = typing?.around.has(node.id) === true;
    if (holds) withheld.push(line);
    if (FIELDS.has(node.role) && value) {
      // What the crewmate typed is matched before a key in it is hidden: hidden, it never matches.
      const typed = onPage.get(node.id)?.value;
      const own =
        node.target !== undefined &&
        refs.holdsTyped(node.target, typed === undefined ? "" : String(typed));
      if (options.typedOnly && typedInto(node) && !own) {
        if (!holds) withheld.push(line);
        line += ` ${HIDDEN_VALUE_WORDS}`;
      } else {
        line += HIDDEN_VALUE.test(value) ? ` ${HIDDEN_VALUE_WORDS}` : `: ${quoted(value)}`;
      }
    }
    if (node.role === "link" && typeof node.properties.url === "string") {
      const address = shortAddress(
        node.properties.url,
        options.pageUrl,
        options.withholdQueries === true,
      );
      const found = () => {
        linkKeys = true;
      };
      line += ` → ${options.hideKeys ? known.hideAddress(address, found) : address}`;
    }
    if (!listed && (node.role === "combobox" || node.role === "listbox")) {
      const names = optionNames(node);
      if (names.length > 0) {
        const shown = names.slice(0, OPTIONS_SHOWN).join(", ");
        const more =
          names.length > OPTIONS_SHOWN ? `, and ${names.length - OPTIONS_SHOWN} more` : "";
        line += ` (options: ${shown}${more})`;
      }
    }
    const states = stateWords(node);
    if (states.length > 0) line += ` (${states.join(", ")})`;
    line += annotation([node], marks);
    if (node.name && cutShort(node.name)) line += ` (${CUT_SHORT})`;
    return line;
  };

  /** Mark a node's whole subtree read, less the parts given, answering whether any of it shows text. */
  const fold = (id: string, parts?: readonly string[]): boolean => {
    const node = byId.get(id);
    if (!node || seen.has(node.id) || parts?.includes(node.id)) return false;
    seen.add(node.id);
    let text = node.role === "StaticText" && squash(node.name) !== "";
    for (const child of node.childIds) text = fold(child, parts) || text;
    return text;
  };

  const isControl = (node: BrowserNode): boolean => !node.ignored && CONTROLS.has(node.role);

  const isGroup = (node: BrowserNode): boolean =>
    !node.ignored && (FRAMES.has(node.role) || (NAMED_FRAMES.has(node.role) && node.name !== ""));

  /** The outermost things inside a node that `wanted` picks. */
  const outermost = (node: BrowserNode, wanted: (inner: BrowserNode) => boolean): string[] =>
    node.childIds.flatMap((id) => {
      const inner = byId.get(id);
      if (!inner || seen.has(id) || SILENT.has(inner.role)) return [];
      return wanted(inner) ? [id] : outermost(inner, wanted);
    });

  /** Whether a node reads as a clickable line: its role says no more than that it holds something. */
  const isRow = (node: BrowserNode): boolean =>
    node.clickable !== undefined &&
    !isFrame(node) &&
    (node.ignored || ITEMS.has(node.role) || !(LEAVES.has(node.role) || isGroup(node)));

  /** Whether what a row holds keeps a line of its own beneath the row's, so its words are not the row's. */
  const isRowPart = (node: BrowserNode): boolean => {
    if (node.clickable || isFrame(node) || node.properties.editable) return true;
    if (node.ignored) return false;
    if (LEAVES.has(node.role) && !WORDED.has(node.role)) return true;
    if (isGroup(node)) return !ITEMS.has(node.role) || (node.name !== "" && !!node.namedBy);
    return namesHidden(node) && (node.role === "StaticText" || WORDED.has(node.role));
  };

  /** What a row says itself, what in it keeps a line of its own, and both as the page has them. */
  const readRow = (row: BrowserNode) => {
    const parts: string[] = [];
    const said: BrowserNode[] = [];
    const inside: BrowserNode[] = [];
    let unnamedImage = false;
    const read = (node: BrowserNode): void => {
      if (seen.has(node.id) || SILENT.has(node.role)) return;
      if (node !== row && isRowPart(node)) {
        parts.push(node.id);
        inside.push(node);
        return;
      }
      const whole =
        node.role === "StaticText" ||
        (WORDED.has(node.role) && !node.ignored && outermost(node, isRowPart).length === 0);
      if (whole && flat(node.name)) {
        said.push(node);
        inside.push(node);
      } else if (whole && node.role !== "StaticText") unnamedImage ||= node.role !== "heading";
      else for (const id of node.childIds) if (byId.has(id)) read(byId.get(id) as BrowserNode);
    };
    read(row);
    const isImage = (node: BrowserNode) => node.role === "image" || node.role === "img";
    const text = flat(
      said
        .filter((node) => !isImage(node))
        .map((node) => node.name)
        .join(" "),
    );
    // A picture's words often only repeat the text beside it.
    const body = flat(
      said
        .filter((node) => !isImage(node) || !text.includes(flat(node.name)))
        .map((node) => node.name)
        .join(" "),
    );
    // A name the browser made of the row's content says what its parts do too.
    const own = row.namedBy && row.role !== "StaticText" ? flat(row.name) : "";
    const words = body.includes(own) ? body : own.includes(body) ? own : `${own} ${body}`;
    return { parts, said, inside, words, unnamedImage };
  };

  /** Write a row's line and what is in it, unless it only listens around other things and says nothing itself. */
  const emitRow = (
    node: BrowserNode,
    depth: number,
    onScreen: boolean | undefined,
    check: string | undefined,
  ): boolean => {
    const { parts, said, inside, words: text, unnamedImage } = readRow(node);
    if (!text && node.clickable === "listens" && parts.length > 0) return false;
    // Two pieces of one row may do two things. One a search gave a ref to keeps its line.
    const pieces = said.length > 1 ? said : [];
    const beneath = inside
      .filter((each) => parts.includes(each.id) || (pieces.includes(each) && named(each)))
      .map((each) => each.id);
    fold(node.id, beneath);
    if (text) words.push(text);
    const states = stateWords(node);
    const line = [
      CLICKABLE,
      text ? ` ${quoted(text)}` : "",
      refOf(node, CLICKABLE, squash(text), check),
      !text && unnamedImage ? " (image)" : "",
      states.length > 0 ? ` (${states.join(", ")})` : "",
      annotation([node, ...said.filter((each) => each !== node)], marks, text),
      cutShort(text) ? ` (${CUT_SHORT})` : "",
    ].join("");
    plain.set(emit(depth, line, CLICKABLE, onScreen, text), pieces);
    for (const id of beneath) walk(id, depth + 1, onScreen, check);
    return true;
  };

  // `check` is the human check a node sits in, whose controls only the captain uses.
  const walk = (id: string, depth: number, shown?: boolean, check?: string): void => {
    const node = byId.get(id);
    if (!node || seen.has(node.id)) return;
    // An element the host could not place reads as where its parent is.
    const onScreen = node.onScreen ?? shown;
    if (SILENT.has(node.role)) {
      seen.add(node.id);
      return;
    }
    // Text in an editable part of the page is what someone typed there. No
    // ref reaches it, so the crewmate never typed it: read that it holds
    // text, never the text.
    if (options.typedOnly && !FIELDS.has(node.role) && node.properties.editable) {
      if (fold(node.id) && lastLine() !== `${"  ".repeat(depth)}${HIDDEN_TEXT_LINE}`) {
        withheld.push("editable text");
        emit(depth, HIDDEN_TEXT_LINE, "editable", onScreen);
      }
      return;
    }
    if (isRow(node) && emitRow(node, depth, onScreen, check)) return;
    seen.add(node.id);
    if (node.role === "StaticText") {
      const text = squash(node.name);
      if (text) {
        // A wait for words reads the passage, not only the cut line.
        words.push(flat(node.name));
        // A label read right after its control says nothing new.
        if (!namesLine(lastLine(), text)) {
          const cut = cutShort(node.name);
          const ref = cut || refers(node) ? refOf(node, "text", text, check) : "";
          // i18n-exempt: served to a crewmate model, not shown to a person
          const head = `text ${quoted(text)}`;
          const line = emit(
            depth,
            `${head}${ref}${annotation([node], marks)}${cut ? ` (${CUT_SHORT})` : ""}`,
            "text",
            onScreen,
            flat(node.name),
          );
          if (!ref) plain.set(line, [node]);
        }
      }
      return;
    }
    if (node.ignored) {
      for (const child of node.childIds) walk(child, depth, onScreen, check);
      return;
    }
    if (LEAVES.has(node.role)) {
      if (node.name) words.push(flat(node.name));
      // The label a control is named by, read just before it, folds into the control's line.
      const label = `${"  ".repeat(depth)}text ${quoted(node.name)}`;
      if (node.name && lastLine()?.startsWith(label)) {
        lines.pop();
      }
      const name = squash(node.name);
      const head = `${node.role === "img" ? "image" : node.role}${name ? ` ${quoted(name)}` : ""}`;
      const control = CONTROLS.has(node.role);
      // A heading's link, or a tab's cross, is as much there to be used as
      // what holds it, and a frame's own line says whose check it is. A field
      // in a control reads as part of its line.
      const kept = (inner: BrowserNode): boolean =>
        isFrame(inner) ||
        inner.clickable !== undefined ||
        (isControl(inner) && !(control && FIELDS.has(inner.role)));
      const list = node.role === "combobox" || node.role === "listbox";
      const whole = node.nativeList || (FIELDS.has(node.role) && !list);
      const parts = whole ? [] : outermost(node, kept);
      // A field that opens a list is pressed where it is typed in, which is a part of it.
      const clear = !control || (parts.length > 0 && !FIELDS.has(node.role));
      const ref = control || refers(node) ? refOf(node, node.role, name, check, clear) : "";
      const line = emit(
        depth,
        leafLine(node, `${head}${ref}`, parts.length > 0),
        node.role,
        onScreen,
        node.name ? flat(node.name) : undefined,
      );
      if (!ref) plain.set(line, [node]);
      if (list && parts.length === 0) return;
      // A control's own text is its name; mark the rest read so it is not repeated.
      for (const child of node.childIds) fold(child, parts);
      for (const part of parts) walk(part, depth + 1, onScreen, check);
      return;
    }
    if (isFrame(node)) {
      // A frame's own document, which the host read beneath it, reads under
      // a line naming its site; a human check's controls are the captain's.
      const host = frameHost(node.frameUrl);
      const inCheck = humanCheckOf(node.frameUrl) ?? check;
      const named = node.name ? ` ${quoted(node.name)}` : "";
      const from = host ? ` from ${options.hideKeys ? known.hideAddress(host) : host}` : "";
      const head = `frame${named}${from}${inCheck && inCheck !== check ? `: ${HUMAN_CHECK_WORDS}` : ""}`;
      if (node.childIds.length === 0) {
        emit(depth, `${head} (its content could not be read)`, "frame", onScreen);
        return;
      }
      emit(depth, head, "frame", onScreen);
      const at = lines.length;
      for (const child of node.childIds) walk(child, depth + 1, onScreen, inCheck);
      const line = lines[at - 1];
      if (lines.length === at && line) line.text += " (shows nothing to read)";
      return;
    }
    if (isGroup(node)) {
      const named = node.name ? `${node.role} ${quoted(node.name)}` : node.role;
      const ref = node.clickable === "hand" ? refOf(node, node.role, squash(node.name), check) : "";
      emit(depth, `${named}${ref}`, node.role, onScreen);
      for (const child of node.childIds) walk(child, depth + 1, onScreen, check);
      return;
    }
    for (const child of node.childIds) walk(child, depth, onScreen, check);
  };

  for (const root of roots) walk(root.id, 0);
  const asked = (words: string, at: number) => options.found?.(words, at + 1) === true;
  const found = lines
    .flatMap((line, at) => {
      const nodes = asked(line.words, at) ? (plain.get(line) ?? []) : [];
      return line.role === CLICKABLE ? nodes.filter((node) => asked(node.name, at)) : nodes;
    })
    .flatMap((node) => (node.target === undefined ? [] : [{ ...node, target: node.target }]));
  if (found.length > 0) {
    // An element with a ref shows it on every read, so its line is written as any later read has it.
    for (const node of found) refs.refFor(node.target, node.role, squash(node.name));
    const { found: _, ...rest } = options;
    return outlinePage(page, refs, rest);
  }

  return {
    text: lines.map((line) => line.text).join("\n"),
    lines,
    words: words.join("\n"),
    withheld,
    keys: hiding.hidden || linkKeys,
  };
}
