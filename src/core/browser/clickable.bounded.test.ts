import { expect, it } from "vitest";
import { type BrowserNode, outlinePage, RefBook } from "./outline";

/**
 * What a page with rows it makes clickable reads as (docs/task-browser.md,
 * "What a crewmate reads"), over every page up to a bound on the real code.
 * Intent: the review of outside issue #2065's first fix: a row's line loses
 * none of the page's words, shows nothing held back, and its ref keeps a
 * human check for the captain.
 */

const CHECK = "https://challenges.cloudflare.com/turnstile";
const TYPED = "4111 1111";
const KEY = `github_pat_${"A1b2C3d4E5".repeat(4)}`;

/** The pieces of a page, and what may hold others. */
const HOLDERS = {
  "a part that shows the hand": { role: "generic", clickable: "hand" },
  "a part that listens": { role: "generic", clickable: "listens" },
  "a list's item that shows the hand": { role: "listitem", clickable: "hand" },
  "a dialog that shows the hand": { role: "dialog", clickable: "hand" },
  "a heading": { role: "heading" },
  "a button": { role: "button" },
  "a human check": { role: "Iframe", frameUrl: CHECK },
} as const satisfies Record<string, Partial<BrowserNode>>;
const ENDS = {
  words: { role: "StaticText" },
  "a hidden key": { role: "StaticText" },
  "a typed field": { role: "textbox", value: TYPED, name: "Card" },
  "an editable part": { role: "generic", properties: { editable: "richtext" } },
} as const satisfies Record<string, Partial<BrowserNode>>;
type Piece = { name: keyof typeof HOLDERS | keyof typeof ENDS; inside: Piece[] };

/** Every page of `count` pieces, each beside or inside another. */
function* pagesOf(count: number): Generator<Piece[]> {
  if (count === 0) {
    yield [];
    return;
  }
  for (let within = 0; within < count; within += 1)
    for (const rest of pagesOf(count - 1 - within))
      for (const inside of pagesOf(within)) {
        for (const name of Object.keys(HOLDERS) as (keyof typeof HOLDERS)[])
          yield [{ name, inside }, ...rest];
        if (within === 0)
          for (const name of Object.keys(ENDS) as (keyof typeof ENDS)[])
            yield [{ name, inside: [] }, ...rest];
      }
}

type Built = BrowserNode & {
  inCheck: boolean;
  inLeaf: boolean;
  /** What a press on it goes to: itself, or the innermost control, clickable part or frame around it. */
  taker?: Built;
};

/** The page as the host reads it: a heading and a button are named by the words in them. */
function nodesOf(pieces: readonly Piece[]): Built[] {
  const nodes: Built[] = [];
  const add = (piece: Piece, inCheck: boolean, inLeaf: boolean, around?: Built): Built => {
    const is: Partial<BrowserNode> =
      piece.name in HOLDERS
        ? HOLDERS[piece.name as keyof typeof HOLDERS]
        : ENDS[piece.name as keyof typeof ENDS];
    const at = nodes.length + 1;
    const leaf = is.role === "heading" || is.role === "button";
    const node: Built = {
      id: String(at),
      ignored: false,
      childIds: [],
      properties: {},
      target: at,
      role: "generic",
      name:
        piece.name === "words"
          ? `word${at}`
          : piece.name === "a hidden key"
            ? `Key ${at}: ${KEY}`
            : "",
      ...is,
      inCheck,
      inLeaf,
    };
    const takes = is.clickable || /^(button|textbox|Iframe)$/.test(is.role ?? "");
    node.taker = takes ? node : around;
    nodes.push(node);
    const inside = piece.inside.map((each) =>
      add(each, inCheck || piece.name === "a human check", inLeaf || leaf, node.taker),
    );
    node.childIds = inside.map((each) => each.id);
    if (piece.name === "an editable part") {
      const id = `${at}:text`;
      nodes.push({ ...node, id, role: "StaticText", name: TYPED, childIds: [], target: undefined });
      node.childIds = [id];
    }
    if (leaf) node.name = wordsIn(node, nodes).join(" ");
    return node;
  };
  const root: Built = {
    id: "0",
    role: "RootWebArea",
    name: "",
    ignored: false,
    childIds: [],
    properties: {},
    inCheck: false,
    inLeaf: false,
  };
  root.childIds = pieces.map((piece) => add(piece, false, false).id);
  return [root, ...nodes];
}

function wordsIn(node: BrowserNode, nodes: readonly Built[]): string[] {
  if (node.properties.editable) return [];
  if (node.role === "StaticText") return [node.name];
  return node.childIds.flatMap((id) => {
    const child = nodes.find((each) => each.id === id);
    return child ? wordsIn(child, nodes) : [];
  });
}

// The rule: every word of a page still reads, what the captain typed and a
// hidden key never do, each part that shows the hand around something to read
// has a ref, and so has each clickable one with nothing in it, as an icon a
// style draws; a hidden key keeps its own, and every ref in or around a human
// check carries the check, as does one on words whose press goes to what holds
// it. A search that asks for every line breaks none of this.
it("reads every page of up to four parts with all its words, no more, and a ref for each row", () => {
  let pages = 0;
  for (const count of [1, 2, 3, 4])
    for (const pieces of pagesOf(count)) {
      pages += 1;
      const nodes = nodesOf(pieces);
      const refs = new RefBook(() => 1);
      for (const search of [{}, { found: () => true }]) {
        const outline = outlinePage(nodes, refs, { typedOnly: true, hideKeys: true, ...search });
        const said = () => `${JSON.stringify(pieces)}\n${outline.text}`;
        for (const node of nodes)
          if (node.name.startsWith("word") && node.role === "StaticText")
            if (!outline.text.includes(node.name))
              expect.unreachable(`lost ${node.name}: ${said()}`);
        for (const kept of [TYPED, KEY])
          if (`${outline.text}\n${outline.words}`.includes(kept))
            expect.unreachable(`read ${kept}: ${said()}`);
        for (const [, ref = ""] of outline.text.matchAll(/\[(g1:e\d+)\]/g)) {
          const entry = refs.resolve(ref);
          const node = nodes.find((each) => each.target === entry?.target);
          const holds = (each: BrowserNode): boolean =>
            each.role === "Iframe" ||
            each.childIds.some((id) =>
              holds(nodes.find((child) => child.id === id) as BrowserNode),
            );
          const near =
            !!node && (node.inCheck || holds(node) || (!!node.taker && holds(node.taker)));
          if (!!entry?.check !== near) expect.unreachable(`${ref} and the check: ${said()}`);
          if (outline.text.split(`[${ref}]`).length !== 2)
            expect.unreachable(`${ref} twice: ${said()}`);
        }
        for (const node of nodes) {
          const shows =
            node.clickable !== undefined &&
            (node.childIds.length === 0 ||
              (node.clickable === "hand" && wordsIn(node, nodes).length > 0));
          const key = node.name.endsWith(KEY) && node.role === "StaticText" && !node.inLeaf;
          if ((shows || key) && !refs.names(node.target ?? 0))
            expect.unreachable(`no ref on ${node.id}: ${said()}`);
        }
      }
    }
  expect(pages).toBeGreaterThan(20_000);
}, 30_000);
