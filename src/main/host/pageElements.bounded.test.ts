import { type PageSnapshot, SNAPSHOT_STYLES } from "@core/browser/reading";
import type { HostPageEvents } from "@core/host";
import { expect, it } from "vitest";
import { pageElements } from "./pageElements";
import { AskGrants, protocolCommands, protocolState } from "./pageProtocol";
import { PageFrames, type SessionSend } from "./taskBrowserFrames";

/**
 * Where a click on a row a page makes clickable lands (docs/task-browser.md,
 * "Input actions"), over every case up to a bound on the real code, with an
 * engine that answers for small drawn pages. Intent: the review of outside
 * issue #2065's first fix, whose click on a row's middle pressed the button
 * drawn there.
 */

type Box = { x: number; y: number; width: number; height: number };

/** What a row may hold or lie under, and whether a click on it goes to it instead of the row. */
const PARTS = {
  words: { tag: "DIV", takes: false },
  button: { tag: "BUTTON", takes: true },
  link: { tag: "A", takes: true, attributes: ["href", "#"] },
  frame: { tag: "IFRAME", takes: true },
  label: { tag: "LABEL", takes: true },
  editable: { tag: "DIV", takes: true, attributes: ["contenteditable", ""] },
  "another row": { tag: "DIV", takes: true, listens: true },
  "a button shown only under the pointer": { tag: "BUTTON", takes: true, hovered: true },
  "something else drawn over it": { tag: "DIV", takes: true, over: true },
} as const satisfies Record<string, object>;
type Kind = keyof typeof PARTS;
const KINDS = Object.keys(PARTS) as Kind[];

type Element = {
  tag: string;
  box?: Box;
  up: number;
  attributes?: readonly string[];
  listens?: boolean;
  hovered?: boolean;
  takes?: boolean;
  text?: string;
  styles?: Partial<Record<(typeof SNAPSHOT_STYLES)[number], string>>;
};

const ROW = 2;
/** The row is three thirds wide, and as many high. */
const THIRD = { width: 30, height: 10 };
type Cells = { left: number; top: number; right: number; bottom: number };
const boxOf = ({ left, top, right, bottom }: Cells): Box => ({
  x: left * THIRD.width,
  y: top * THIRD.height,
  width: (right - left) * THIRD.width,
  height: (bottom - top) * THIRD.height,
});

/** Every block of the row's thirds, one row high or as high as asked. */
const blocks = (rows: number): Cells[] => {
  const spans = (count: number) =>
    [0, 1, 2].flatMap((from) =>
      [1, 2, 3].flatMap((to) => (from < to && to <= count ? [[from, to]] : [])),
    );
  return spans(3).flatMap(([left = 0, right = 0]) =>
    spans(rows).map(([top = 0, bottom = 0]) =>
      rows === 1 ? { left, right, top: 0, bottom: 3 } : { left, right, top, bottom },
    ),
  );
};

type Part = { kind: Kind; cells: Cells };

/** A page of one row holding the given parts, the second in the first where `nested`. */
function pageOf(parts: readonly Part[], nested: boolean): Element[] {
  const hand = { cursor: "pointer" };
  const elements: Element[] = [
    { tag: "HTML", up: -1, box: { x: 0, y: 0, width: 1280, height: 800 } },
    { tag: "BODY", up: 0, box: { x: 0, y: 0, width: 1280, height: 800 } },
    { tag: "DIV", up: 1, box: { x: 0, y: 0, width: 90, height: 30 }, styles: hand },
    { tag: "#text", up: ROW, box: { x: 2, y: 2, width: 20, height: 6 }, text: "Row", styles: hand },
  ];
  let first = ROW;
  for (const { kind, cells } of parts) {
    const { tag, ...is } = { over: false, ...PARTS[kind] };
    const editable = kind === "editable";
    const up = is.over ? 1 : nested ? first : ROW;
    elements.push({
      ...is,
      tag,
      up,
      box: boxOf(cells),
      styles: {
        ...(is.over ? {} : hand),
        ...(editable ? { "-webkit-user-modify": "read-write" } : {}),
      },
    });
    const at = elements.length - 1;
    // A label counts for the field in it, whose own box is a corner of the label's.
    if (kind === "label")
      elements.push({
        tag: "INPUT",
        up: at,
        box: { ...boxOf(cells), width: 5, height: 5 },
        takes: true,
      });
    if (first === ROW && !is.over) first = at;
  }
  return elements;
}

/** The engine's answers for such a page: a later element is drawn over an earlier one. */
function engineOf(elements: readonly Element[]) {
  let pointer: { x: number; y: number } | undefined;
  const pressed: { x: number; y: number }[] = [];
  const holds = (box: Box, { x, y }: { x: number; y: number }) =>
    x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
  const inRow = (at: number): boolean =>
    at === ROW || (at > 0 && inRow((elements[at] as Element).up));
  const topmost = (point: { x: number; y: number }, hovering: boolean): number => {
    let hit = 0;
    elements.forEach((each, at) => {
      if (each.tag === "#text" || (each.hovered && !hovering)) return;
      if (each.box && holds(each.box, point)) hit = at;
    });
    return hit;
  };
  const hovering = (point = pointer): boolean => !!point && inRow(topmost(point, false));
  /** Whether a click at a point, with the pointer there, is the row's alone. */
  const reaches = (point: { x: number; y: number }): boolean => {
    let at = topmost(point, hovering(point));
    while (at > ROW && !(elements[at] as Element).takes) at = (elements[at] as Element).up;
    return at === ROW;
  };
  const snapshot = (): PageSnapshot => {
    const strings: string[] = [];
    const string = (text: string) => strings.push(text) - 1;
    const shown = elements.flatMap((each, at) =>
      each.box && (!each.hovered || hovering()) ? [{ ...each, at, box: each.box }] : [],
    );
    return {
      documents: [
        {
          nodes: {
            nodeName: elements.map((each) => string(each.tag)),
            nodeValue: elements.map((each) => (each.text ? string(each.text) : -1)),
            backendNodeId: elements.map((_, at) => at + 1),
            attributes: elements.map((each) => (each.attributes ?? []).map(string)),
            parentIndex: elements.map((each) => each.up),
            isClickable: { index: elements.flatMap((each, at) => (each.listens ? [at] : [])) },
          },
          layout: {
            nodeIndex: shown.map((each) => each.at),
            bounds: shown.map(({ box }) => [box.x, box.y, box.width, box.height]),
            styles: shown.map((each) =>
              SNAPSHOT_STYLES.map((name) => string(each.styles?.[name] ?? "")),
            ),
          },
        },
      ],
      strings,
    };
  };
  const send = (async (method: string, params: Record<string, unknown>) => {
    if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { pageX: 0, pageY: 0 } };
    if (method === "DOMSnapshot.captureSnapshot") return snapshot();
    if (method === "Input.dispatchMouseEvent") {
      pointer = params as typeof pointer;
      if (params.type === "mousePressed" && pointer) pressed.push(pointer);
    }
    if (method === "DOM.getNodeForLocation")
      return { backendNodeId: topmost(params as { x: number; y: number }, hovering()) + 1 };
    if (method === "DOM.getContentQuads") {
      const { x, y, width, height } = (elements[Number(params.backendNodeId) - 1] as Element)
        .box as Box;
      return { quads: [[x, y, x + width, y, x + width, y + height, x, y + height]] };
    }
    return {};
  }) as unknown as SessionSend;
  return { send, reaches, pressed };
}

// The rule: a click on a row's ref lands where only the row takes it - never
// on a control, a frame, a label or another row in it, nor on what is drawn
// over it - and is refused only when no third of the row is free of those.
it("clicks a row clear of any one part in nine places of it, and any two over its width", async () => {
  const wide = KINDS.flatMap((kind) => blocks(1).map((cells) => ({ kind, cells })));
  const cases = [
    ...KINDS.flatMap((kind) =>
      blocks(3).map((cells) => ({ parts: [{ kind, cells }], nested: false })),
    ),
    ...wide.flatMap((one) =>
      wide.flatMap((two) => [false, true].map((nested) => ({ parts: [one, two], nested }))),
    ),
  ];
  let refused = 0;
  for (const { parts, nested } of cases) {
    const { send, reaches } = engineOf(pageOf(parts, nested));
    const elements = pageElements(send, {
      size: { width: 1280, height: 800 },
      frames: new PageFrames(send, async () => undefined),
    });
    const point = await elements.clearPoint(ROW + 1);
    const middles = [0, 1, 2].flatMap((left) =>
      [0, 1, 2].map((top) => boxOf({ left, top, right: left + 1, bottom: top + 1 })),
    );
    const free = middles.some((box) =>
      reaches({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
    );
    const said = JSON.stringify({ parts, nested, point });
    if (point === "covered") refused += 1;
    expect(point === "covered", said).toBe(!free);
    if (point && point !== "covered") expect(reaches(point), said).toBe(true);
  }
  expect(cases.length).toBe(KINDS.length * 36 + (KINDS.length * 6) ** 2 * 2);
  expect(refused).toBeGreaterThan(0);
});

// Intent: the review of this fix: nothing tested that a drag, too, never presses a control in its row.
it.each([
  { covers: "all of a row", right: 3, dragged: false },
  { covers: "two thirds of it", right: 2, dragged: true },
])("holds a row clear of a button over $covers, or drags nothing", async ({ right, dragged }) => {
  const cells = { left: 0, top: 0, right, bottom: 3 };
  const elements = pageOf([{ kind: "button", cells }], false);
  const { send, reaches, pressed } = engineOf(elements);
  elements.push({ tag: "DIV", up: 1, box: { x: 200, y: 200, width: 40, height: 40 } });
  const page = {
    sendTo: send,
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://shop.example/",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
  };
  const { drag } = protocolCommands(page, protocolState(page, { width: 1280, height: 800 }));
  expect(await drag(ROW + 1, elements.length, { clear: true })).toBe(dragged);
  expect(pressed.map(reaches)).toEqual(dragged ? [true] : []);
});
