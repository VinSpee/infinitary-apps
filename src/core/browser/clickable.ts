/**
 * Which elements a page makes clickable without calling them a control
 * (docs/task-browser.md, "What a crewmate reads"), off the snapshot the host
 * reads: the outline gives each a line and a ref, and a click on one lands
 * on the element's own part, never on a control or a frame inside it.
 *
 * Two facts tell: the pointer the page shows over an element, and a click
 * listener of its own. The outermost element that shows the hand is the row;
 * what is inside it only inherits the hand, unless it is an entry: a menu or
 * a table's body may show the hand and listen for all its rows at once, and
 * one ref for them all would press the first. A listener with no hand may as
 * well watch a whole part of the page, so such an element counts only while
 * it holds one row's worth of words.
 */

import type { BrowserNode } from "./outline";
import {
  attributeAt,
  boxesIn,
  drawnIn,
  editableParts,
  type PageSize,
  type PageSnapshot,
  type SnapshotDocument,
  stylesIn,
  textAt,
} from "./reading";

/** The page shows its hand over the element, or the element only listens for a click. */
export type Clickable = "hand" | "listens";

/** The page itself and what stands for it, frames, and fields the browser draws: never a row. */
const NEVER_ROWS = new Set([
  "HTML",
  "BODY",
  "MAIN",
  "IFRAME",
  "FRAME",
  "FRAMESET",
  "OBJECT",
  "EMBED",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "OPTION",
  "OPTGROUP",
]);

/** What takes a click for itself, by its tag. A link, an `input` and a player tell by an attribute too. */
const CONTROL_TAGS = new Set([
  "BUTTON",
  "SELECT",
  "TEXTAREA",
  "SUMMARY",
  "OPTION",
  "IFRAME",
  "FRAME",
  "OBJECT",
  "EMBED",
]);

/** The roles a page gives its own controls, as it writes them. */
const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

/** What holds several things a person tells apart, so a listener around one watches them all. */
const GROUP_TAGS = new Set([
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "UL",
  "OL",
  "DL",
  "MENU",
  "FORM",
  "FIELDSET",
  "NAV",
]);
const GROUP_ROLES = new Set([
  "feed",
  "form",
  "grid",
  "list",
  "menu",
  "menubar",
  "navigation",
  "radiogroup",
  "table",
  "tablist",
  "toolbar",
  "tree",
  "treegrid",
]);

/** One thing of a list or a table, however many lines it stacks. */
const ITEM_TAGS = new Set(["LI", "TR"]);
const ITEM_ROLES = new Set(["listitem", "row"]);

/** One thing too, though it may stand alone. */
const CARD_TAGS = new Set(["ARTICLE", "FIGURE"]);

const PICTURE_TAGS = new Set(["IMG", "SVG", "CANVAS"]);

/** How far a wrapper reaches past the one thing in it and still is only that thing's wrapper, in pixels. */
const WRAPPER_EDGE = 8;

type Box = { x: number; y: number; width: number; height: number };
type Span = Pick<Box, "y" | "height">;

/** What one document of a snapshot says of its elements, by their place in it. */
class ClickableDocument {
  readonly ids: readonly number[];
  readonly marks: (Clickable | undefined)[] = [];
  readonly boxes: ReadonlyMap<number, Box>;
  private readonly names: readonly string[];
  private readonly inside: number[][] = [];
  /** Hidden from screen readers or made inert, so the outline reads nothing of it. */
  private readonly unread: boolean[] = [];
  private readonly shown: boolean[] = [];
  /** The first element of each id, which a label's `for` names. */
  private readonly named = new Map<string, number>();
  private readonly labels = new Map<number, boolean>();
  private readonly entries = new Map<number, ReadonlySet<number>>();
  private readonly editable: readonly (number | undefined)[];
  private readonly drawn: (at: number) => boolean;
  private readonly style: ReturnType<typeof stylesIn>;

  constructor(
    private readonly document: SnapshotDocument,
    private readonly strings: string[],
    private readonly window: PageSize,
  ) {
    const { nodes } = document;
    this.ids = nodes?.backendNodeId ?? [];
    this.names = (nodes?.nodeName ?? []).map((name) => textAt(strings, name).toUpperCase());
    this.boxes = boxesIn(document);
    this.style = stylesIn(document, strings);
    this.drawn = drawnIn(document, strings);
    this.editable = editableParts(document, strings);
    this.names.forEach((_, at) => {
      const up = this.parentOf(at);
      this.inside[at] = [];
      this.inside[up]?.push(at);
      this.unread[at] =
        (this.unread[up] ?? false) ||
        this.attribute(at, "aria-hidden") === "true" ||
        this.attribute(at, "inert") !== undefined;
      const id = this.attribute(at, "id");
      if (id && !this.named.has(id)) this.named.set(id, at);
    });
    // Whether anything of an element is drawn: itself, or a part that reaches out of it.
    for (let at = this.names.length - 1; at >= 0; at -= 1)
      this.shown[at] = this.drawn(at) || this.childrenOf(at).some((child) => this.shown[child]);
    this.mark();
  }

  parentOf(at: number): number {
    return this.document.nodes?.parentIndex?.[at] ?? -1;
  }

  childrenOf(at: number): readonly number[] {
    return this.inside[at] ?? [];
  }

  /** Whether an element is the document's own root, which every page has and a dialog leaves in the tree. */
  isRoot(at: number): boolean {
    return this.names[at] === "HTML" || this.names[at] === "#DOCUMENT";
  }

  /** Whether the browser draws an element's list of options, rather than the page. */
  isNativeList(at: number): boolean {
    return this.names[at] === "SELECT";
  }

  /** Whether the outline may name an element: not one hidden from screen readers. */
  reads(at: number): boolean {
    return !this.unread[at];
  }

  /** Whether an element takes a click for itself: a control, a frame, an editable part, or a marked one. */
  pressed(at: number): boolean {
    return (
      this.marks[at] !== undefined ||
      this.control(at) ||
      this.editable[at] === at ||
      (this.names[at] === "LABEL" && this.fieldTakes(at))
    );
  }

  takesPointer(at: number): boolean {
    return this.style(at, "pointer-events") !== "none";
  }

  isText(at: number): boolean {
    return this.names[at] === "#TEXT";
  }

  /** The drawn pieces of text inside an element that are its own: none of a control's, a frame's or another row's. */
  ownText(at: number): number[] {
    if (this.isText(at)) return [at];
    return (this.inside[at] ?? []).flatMap((child) => {
      if (this.isText(child)) return this.words(child) && this.drawn(child) ? [child] : [];
      return this.pressed(child) ? [] : this.ownText(child);
    });
  }

  private attribute(at: number, name: string): string | undefined {
    return attributeAt(this.document.nodes?.attributes?.[at], this.strings, name);
  }

  private roleOf(at: number): string {
    return this.attribute(at, "role")?.toLowerCase().split(/\s+/)[0] ?? "";
  }

  private words(at: number): string {
    return textAt(this.strings, this.document.nodes?.nodeValue?.[at]).trim();
  }

  private control(at: number): boolean {
    const name = this.names[at] ?? "";
    if (CONTROL_TAGS.has(name) || CONTROL_ROLES.has(this.roleOf(at))) return true;
    if (name === "A" || name === "AREA") return this.attribute(at, "href") !== undefined;
    if (name === "INPUT") return this.attribute(at, "type")?.toLowerCase() !== "hidden";
    if (name === "VIDEO" || name === "AUDIO") return this.attribute(at, "controls") !== undefined;
    return false;
  }

  private mark(): void {
    const listeners = new Set(this.document.nodes?.isClickable?.index);
    const hand: boolean[] = [];
    // An element with no box of its own (`display: contents`) hands its listener to what it holds.
    const handed: boolean[] = [];
    // Under a control's hand, or the whole page's, an entry says nothing new.
    const taken: boolean[] = [];
    // Inside one row, only rows of its own are told apart: its other lines are its words.
    const single: boolean[] = [];
    const entry: boolean[] = [];
    this.names.forEach((name, at) => {
      const up = this.parentOf(at);
      const placed = this.boxes.has(at);
      const listens = listeners.has(at) || (handed[up] ?? false);
      const shows = placed ? this.showsHand(at) : (hand[up] ?? false);
      hand[at] = shows;
      handed[at] = !placed && listens;
      taken[at] = shows && (taken[up] === true || this.page(at) || this.takesForItself(at));
      single[at] = shows && (single[up] === true || this.item(at) || CARD_TAGS.has(name));
      if (!placed) return;
      const inherits = shows && hand[up] === true;
      const oneOfSeveral =
        inherits && !taken[up] && (this.item(at) || (!single[up] && this.entriesOf(up).has(at)));
      const kind =
        name === "SUMMARY" || (shows && !inherits) || oneOfSeveral
          ? "hand"
          : listens && this.takesPointer(at)
            ? "listens"
            : undefined;
      if (!kind || !this.mayMark(at)) return;
      this.marks[at] = kind;
      entry[at] = oneOfSeveral;
    });
    const holdsEntries: boolean[] = [];
    // Innermost first: what is inside an element is settled before the element itself.
    for (let at = this.names.length - 1; at >= 0; at -= 1) {
      const up = this.parentOf(at);
      if (up >= 0 && (entry[at] || (holdsEntries[at] && hand[at]))) holdsEntries[up] = true;
      if (this.marks[at] === undefined) continue;
      if (
        this.wraps(at) ||
        this.pressedByControl(at) ||
        (holdsEntries[at] && !this.saysOwn(at)) ||
        (this.marks[at] === "listens" && this.watches(at))
      )
        this.marks[at] = undefined;
    }
  }

  private item(at: number): boolean {
    return ITEM_TAGS.has(this.names[at] ?? "") || ITEM_ROLES.has(this.roleOf(at));
  }

  /** The page itself and what stands for it, whose hand is no one element's. */
  private page(at: number): boolean {
    return (
      this.isRoot(at) ||
      this.names[at] === "BODY" ||
      this.names[at] === "MAIN" ||
      this.roleOf(at) === "main"
    );
  }

  /** Whether a click anywhere on an element is one press of it, unlike a list whose options the page draws. */
  private takesForItself(at: number): boolean {
    if (this.names[at] === "LABEL") return this.fieldTakes(at);
    return this.control(at) && (this.roleOf(at) !== "listbox" || this.isNativeList(at));
  }

  /**
   * The parts of an element that are each a thing of its own, as a menu's
   * entries are: of one tag and one under another, two of them at least with
   * the same first class. A card's title and text most often differ there,
   * and stay one row. Paragraphs are one text.
   */
  private entriesOf(at: number): ReadonlySet<number> {
    const known = this.entries.get(at);
    if (known) return known;
    const tags = new Map<string, Map<string, number[]>>();
    for (const child of this.childrenOf(at)) {
      const name = this.names[child] ?? "";
      if (this.isText(child) || name === "P" || !this.boxes.has(child) || !this.shown[child])
        continue;
      if (/^(|inline)$/.test(this.style(child, "display"))) continue;
      const first = this.attribute(child, "class")?.split(/\s+/)[0] ?? "";
      const kinds = tags.get(name) ?? new Map<string, number[]>();
      const alike = kinds.get(first) ?? [];
      alike.push(child);
      tags.set(name, kinds.set(first, alike));
    }
    const entries = new Set(
      [...tags.values()]
        .map((kinds) => [...kinds.values()])
        .filter((kinds) => kinds.some((alike) => this.linesOf(alike) > 1))
        .flat(2),
    );
    this.entries.set(at, entries);
    return entries;
  }

  private linesOf(parts: readonly number[]): number {
    return stacked(parts.flatMap((part) => this.boxes.get(part) ?? []));
  }

  /** Whether an element shows words or a picture outside every control, frame and row in it. */
  private saysOwn(at: number): boolean {
    return this.childrenOf(at).some((child) => {
      if (this.isText(child)) return this.words(child) !== "" && this.drawn(child);
      if (this.pressed(child)) return false;
      return (
        (PICTURE_TAGS.has(this.names[child] ?? "") && this.drawn(child)) || this.saysOwn(child)
      );
    });
  }

  private showsHand(at: number): boolean {
    return (
      /(^|[\s,])pointer$/.test(this.style(at, "cursor")) &&
      this.takesPointer(at) &&
      this.style(at, "visibility") !== "hidden"
    );
  }

  private mayMark(at: number): boolean {
    const name = this.names[at] ?? "";
    if (NEVER_ROWS.has(name) || name.startsWith("::") || this.roleOf(at) === "main") return false;
    if (name === "#DOCUMENT" || this.editable[at] !== undefined) return false;
    if (name === "LABEL" && this.fieldTakes(at)) return false;
    return !this.fillsPage(at) && this.shown[at] === true;
  }

  /** Whether an element covers most of the page, or the whole of its window, as an app's root or a backdrop does. */
  private fillsPage(at: number): boolean {
    const { width, height } = this.boxes.get(at) ?? { width: 0, height: 0 };
    const { contentWidth = 0, contentHeight = 0 } = this.document;
    const page = Math.max(contentWidth * contentHeight, this.window.width * this.window.height);
    return (
      width * height > page / 2 ||
      (width >= this.window.width * 0.9 && height >= this.window.height * 0.9)
    );
  }

  /** Whether a label's own field is there to be clicked, which then says all the label does. */
  private fieldTakes(label: number): boolean {
    const known = this.labels.get(label);
    if (known !== undefined) return known;
    const takes = this.fieldOf(label);
    this.labels.set(label, takes);
    return takes;
  }

  private fieldOf(label: number): boolean {
    const named = this.attribute(label, "for");
    const field = named
      ? this.named.get(named)
      : this.within(label).find((at) =>
          /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(this.names[at] ?? ""),
        );
    if (field === undefined || !this.control(field)) return false;
    const { width, height } = this.boxes.get(field) ?? { width: 0, height: 0 };
    return (
      width > 1 &&
      height > 1 &&
      this.takesPointer(field) &&
      this.style(field, "visibility") !== "hidden"
    );
  }

  /** Everything inside an element, in the page's order. */
  private within(at: number): number[] {
    const found: number[] = [];
    const next = [...this.childrenOf(at)].reverse();
    for (let part = next.pop(); part !== undefined; part = next.pop()) {
      found.push(part);
      for (const child of [...this.childrenOf(part)].reverse()) next.push(child);
    }
    return found;
  }

  /** Whether an element shows nothing but one control or row, drawn as large as itself. */
  private wraps(at: number): boolean {
    const outer = this.boxes.get(at);
    let only = at;
    for (;;) {
      const shown = this.childrenOf(only).filter((child) => this.shown[child]);
      const [next] = shown;
      if (next === undefined || shown.length > 1 || !outer) return false;
      if (this.pressed(next)) {
        const inner = this.boxes.get(next);
        return inner !== undefined && this.drawn(next) && reachesEdges(inner, outer);
      }
      only = next;
    }
  }

  /** Whether an element stands in the middle of a control, where a click on that control presses it. */
  private pressedByControl(at: number): boolean {
    let up = this.parentOf(at);
    while (up >= 0 && !this.takesForItself(up)) up = this.parentOf(up);
    const outer = this.boxes.get(up);
    const inner = this.boxes.get(at);
    if (!outer || !inner) return false;
    const x = outer.x + outer.width / 2;
    const y = outer.y + outer.height / 2;
    return (
      x >= inner.x && x <= inner.x + inner.width && y >= inner.y && y <= inner.y + inner.height
    );
  }

  /** Whether an element that only listens stands around several things, rather than being one row. */
  private watches(at: number): boolean {
    const parts = [at, ...this.within(at)];
    if (parts.some((part) => this.group(part))) return true;
    if (this.item(at)) return false;
    const blocks = new Map<number, Span>();
    for (const part of parts) {
      if (!this.isText(part) || !this.words(part) || !this.drawn(part)) continue;
      const box = this.boxes.get(part);
      if (!box) continue;
      let block = this.parentOf(part);
      while (block !== at && /^(|inline|contents)$/.test(this.style(block, "display")))
        block = this.parentOf(block);
      const held = blocks.get(block) ?? box;
      const y = Math.min(box.y, held.y);
      blocks.set(block, {
        y,
        height: Math.max(box.y + box.height, held.y + held.height) - y,
      });
    }
    return stacked([...blocks.values()]) > 1;
  }

  private group(at: number): boolean {
    return GROUP_TAGS.has(this.names[at] ?? "") || GROUP_ROLES.has(this.roleOf(at));
  }
}

function reachesEdges(inner: Box, outer: Box): boolean {
  return (
    inner.x - outer.x <= WRAPPER_EDGE &&
    inner.y - outer.y <= WRAPPER_EDGE &&
    outer.x + outer.width - (inner.x + inner.width) <= WRAPPER_EDGE &&
    outer.y + outer.height - (inner.y + inner.height) <= WRAPPER_EDGE
  );
}

/** How many lines blocks make one under another; blocks side by side are one line. */
function stacked(blocks: Span[]): number {
  let lines = 0;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const block of blocks.sort((a, b) => a.y - b.y)) {
    if (block.y >= bottom) lines += 1;
    bottom = Math.max(bottom, block.y + block.height);
  }
  return lines;
}

function documentsOf(snapshot: PageSnapshot, window: PageSize): ClickableDocument[] {
  const strings = snapshot.strings ?? [];
  return (snapshot.documents ?? []).map((each) => new ClickableDocument(each, strings, window));
}

/** A clickable element the tree has no node for, and what stands around it. */
type Missing = {
  target: number;
  kind: Clickable;
  /** The next such element around it, before any the tree has. */
  outer?: Missing;
  /** The nearest element around it that the tree has; none where that is the root. */
  holder?: number;
};

/**
 * Say of each node whether its page makes it clickable
 * (`BrowserNode.clickable`), and which lists of options the browser draws.
 * The tree has no node for some clickable elements, such as a `span` that
 * only shows the hand, so each gets one (`BrowserNode.added`): around what it
 * holds, or, for an icon that holds nothing the tree reads, where it stands
 * in the nearest element around it that the tree has. Never in the root:
 * behind an open dialog the tree drops the whole page but that, and only the
 * snapshot still tells of what is there.
 */
export function applyClickable(
  nodes: readonly BrowserNode[],
  snapshot: PageSnapshot,
  window: PageSize,
): BrowserNode[] {
  const inTree = new Set(nodes.map((node) => node.target));
  const facts = new Map<number, Pick<BrowserNode, "clickable" | "nativeList">>();
  const missing: Missing[] = [];
  /** The innermost missing element around each one the tree has. */
  const around = new Map<number, Missing>();
  /** Where each element comes in its own document. */
  const places = new Map<number, number>();
  for (const page of documentsOf(snapshot, window)) {
    const within: Pick<Missing, "outer" | "holder">[] = [];
    page.ids.forEach((target, at) => {
      places.set(target, at);
      const kind = page.reads(at) ? page.marks[at] : undefined;
      const { outer, holder } = within[page.parentOf(at)] ?? {};
      if (inTree.has(target)) {
        if (outer) around.set(target, outer);
        if (kind) facts.set(target, { clickable: kind });
        if (page.isNativeList(at)) facts.set(target, { ...facts.get(target), nativeList: true });
        within[at] = page.isRoot(at) ? {} : { holder: target };
      } else if (kind) {
        const each: Missing = {
          target,
          kind,
          ...(outer ? { outer } : {}),
          ...(holder === undefined ? {} : { holder }),
        };
        missing.push(each);
        within[at] = { ...within[page.parentOf(at)], outer: each };
      } else {
        within[at] = within[page.parentOf(at)] ?? {};
      }
    });
  }
  const read = nodes.map((node) =>
    node.target === undefined ? { ...node } : { ...node, ...facts.get(node.target) },
  );
  return missing.length === 0 ? read : withMissing(read, missing, { around, places });
}

/** The nodes of a page with one more for each missing element, which takes what it holds from the node around it. */
function withMissing(
  nodes: BrowserNode[],
  missing: readonly Missing[],
  told: { around: ReadonlyMap<number, Missing>; places: ReadonlyMap<number, number> },
): BrowserNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const byTarget = new Map<number, BrowserNode>();
  for (const node of nodes)
    if (node.target !== undefined && !byTarget.has(node.target)) byTarget.set(node.target, node);
  type Added = BrowserNode & { childIds: string[] };
  const added = new Map<Missing, { node: Added; under: BrowserNode }>();
  const add = (each: Missing, under: BrowserNode): Added => {
    const node: Added = {
      id: `${under.id}:row${each.target}`,
      role: "generic",
      name: "",
      ignored: false,
      childIds: [],
      target: each.target,
      properties: {},
      clickable: each.kind,
      added: true,
    };
    added.set(each, { node, under });
    byId.set(node.id, node);
    return node;
  };

  for (const node of nodes) {
    const childIds: string[] = [];
    for (const id of node.childIds) {
      const path: Missing[] = [];
      let each = told.around.get(byId.get(id)?.target ?? -1);
      for (; each; each = each.outer) path.unshift(each);
      let into = childIds;
      for (const outer of path) {
        const known = added.get(outer);
        // What one element holds may stand under two nodes; the first has it.
        if (known && known.under !== node) break;
        const holder = known?.node ?? add(outer, node);
        if (!known) into.push(holder.id);
        into = holder.childIds;
      }
      into.push(id);
    }
    node.childIds = childIds;
  }

  const placeOf = (id: string): number | undefined => {
    const node = byId.get(id);
    const own = node?.target === undefined ? undefined : told.places.get(node.target);
    if (own !== undefined || !node) return own;
    for (const child of node.childIds) {
      const place = placeOf(child);
      if (place !== undefined) return place;
    }
    return undefined;
  };
  const wordless = new Map<BrowserNode, string[]>();
  for (const each of missing) {
    if (added.has(each)) continue;
    const under = (each.outer && added.get(each.outer)?.node) ?? byTarget.get(each.holder ?? -1);
    if (!under) continue;
    const icon = add(each, under).id;
    const beside = wordless.get(under);
    if (beside) beside.push(icon);
    else wordless.set(under, [icon]);
  }
  for (const [under, waiting] of wordless) {
    const placed = under.childIds.flatMap((id) => {
      const place = placeOf(id) ?? -1;
      const first = waiting.findIndex((icon) => (placeOf(icon) ?? 0) > place);
      return [...waiting.splice(0, first < 0 ? waiting.length : first), id];
    });
    under.childIds = [...placed, ...waiting];
  }
  return [...nodes, ...[...added.values()].map((each) => each.node)];
}

/** Where a row may be clicked, as one snapshot of its document has it. */
export type RowReading = {
  /** The browser's numbers of the row's own pieces of text, in reading order. */
  text: number[];
  /**
   * Whether a click that lands on an element reaches the row and nothing
   * else: up from the element to the row stands no control, no frame, no
   * other row and no editable part.
   */
  lands: (hit: number) => boolean;
};

/**
 * One element as a click must find it, by the browser's own number for it;
 * nothing once the snapshot no longer holds it. A piece of text takes no
 * click itself: the element that shows it does.
 */
export function rowReading(
  snapshot: PageSnapshot,
  window: PageSize,
  target: number,
): RowReading | undefined {
  for (const page of documentsOf(snapshot, window)) {
    const at = page.ids.indexOf(target);
    if (at < 0) continue;
    let row = page.isText(at) ? page.parentOf(at) : at;
    if (page.isText(at)) while (row >= 0 && !page.takesPointer(row)) row = page.parentOf(row);
    return {
      text: page.ownText(at).flatMap((each) => page.ids[each] ?? []),
      lands: (hit) => {
        for (let up = page.ids.indexOf(hit); up >= 0; up = page.parentOf(up)) {
          if (up === row) return true;
          if (page.pressed(up)) return false;
        }
        return false;
      },
    };
  }
  return undefined;
}
