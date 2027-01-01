import { describe, expect, it } from "vitest";
import recorded from "../../../tests/fixtures/clickable-rows/reading.json";
import handEverywhere from "../../../tests/fixtures/clickable-rows/whole-page-hand.json";
import { hostNodes } from "../../../tests/helpers/typedNamesPage";
import { outlinePage, RefBook } from "./outline";

/**
 * What of a page reads as clickable (docs/task-browser.md, "What a crewmate
 * reads"). Outside issue #2065: a row a page makes clickable without a role
 * or a link had no ref, so nobody could click it. Over what the built-in
 * engine answered the host for one page (tests/fixtures/clickable-rows/
 * reading.json, which holds the page's source): its document, `body` and root
 * listen too, as a page with analytics or React does.
 */

describe("what a page makes clickable", () => {
  it("reads each such row, icon, heading and picture with a ref, and the rest of the page as before", async () => {
    const outline = outlinePage(await hostNodes(recorded), new RefBook(() => 1));
    expect(outline.text.split("\n")).toEqual([
      'heading "Flights to Oslo" (level 1)',
      'clickable "Morning $120" [g1:e1]',
      'clickable "Noon $140" [g1:e2]',
      '  button "Save noon" [g1:e3]',
      // Only a listener tells of these two; a list's item may stack its lines.
      'clickable "Evening $160" [g1:e4]',
      "list",
      '  clickable "Night $90 One stop" [g1:e5]',
      'clickable "Two flights" [g1:e6]',
      '  clickable "Second flight" [g1:e7]',
      'clickable "More flights" [g1:e8]',
      'heading "Bags" [g1:e9] (level 2)',
      'image "Map of Oslo" [g1:e10]',
      'text "Sort by"',
      'clickable "Price" [g1:e11]',
      'text "or"',
      'clickable "Time" [g1:e12]',
      'text ", then by"',
      'clickable "Price" [g1:e13]',
      // The tab's own words are in its middle, where a click on the tab presses them.
      "tablist",
      '  tab "Fares ×" [g1:e14]',
      '    clickable "×" [g1:e15]',
      'heading "About seats" (level 2)',
      '  link "seats" [g1:e16] → https://flights.example/oslo#seats',
      // A listener around several things watches them all: a part of the page, a dialog, a table.
      'heading "Notes" (level 3)',
      'text "Check in early"',
      'dialog "Cookies"',
      '  text "We use cookies"',
      '  button "Accept" [g1:e17]',
      'table "Prices"',
      "  row",
      '    text "Extra"',
      '    text "Price"',
      "  row",
      '    text "Meal"',
      '    text "$12"',
      // It shows the hand and takes no clicks.
      'text "Sold out"',
      // A label and a wrapper say only what the control in them does.
      'checkbox "Window seat" [g1:e18] (not checked)',
      'link "Bag rules" [g1:e19] → https://flights.example/oslo#rules',
      // What one writes in a row is not the row's own words.
      'clickable "Note" [g1:e20]',
      '  text "Aisle, please"',
      // One listener under one hand serves them all: a table's rows, a menu's entries, a list's options.
      'table "Cities"',
      "  row",
      '    text "City"',
      '    text "From"',
      '  clickable "Bergen $90" [g1:e21]',
      '  clickable "Bodø $110" [g1:e22]',
      'clickable "Rename" [g1:e23]',
      'clickable "Share" [g1:e24]',
      'clickable "Delete" [g1:e25]',
      // The lines of one card, one item or one button are its words.
      'clickable "Late flight Lands at noon Two seats No bags" [g1:e26]',
      "list",
      '  clickable "Early flight Lands at six" [g1:e27]',
      'button "Buy Two left Ends today" [g1:e28]',
      // Words of its own keep the ref of what holds the entries.
      'clickable "Bag prices" [g1:e29]',
      '  clickable "Cabin bag" [g1:e30]',
      '  clickable "Checked bag" [g1:e31]',
      // Side by side is one row, whatever listens for its parts.
      'clickable "Copy Paste" [g1:e32]',
      'listbox "Meal" [g1:e33]',
      '  option "Fish" [g1:e34]',
      '  clickable "Soup" [g1:e35]',
      '  option "Rice" [g1:e36]',
      // The browser draws this list itself, so `select` chooses in it.
      'listbox "Cabin" [g1:e37] (options: Economy, Comfort, Business)',
      // Icons drawn by a style alone: one only listens, and the browser's tree leaves out the other.
      'text "Late fees"',
      "clickable [g1:e38]",
      'text "apply"',
      "clickable [g1:e39]",
      'text "today"',
      // One line of words that listens, over the whole window.
      'text "New fares every hour"',
    ]);
  });

  // A page may show the hand over all of itself, so that a phone sends it clicks.
  it("gives a row no ref for a hand the whole page shows", async () => {
    const outline = outlinePage(await hostNodes(handEverywhere), new RefBook(() => 1));
    expect(outline.text.split("\n")).toEqual([
      "list",
      "  listitem",
      '    text "Morning"',
      "  listitem",
      '    text "Evening"',
      'table "Cities"',
      "  row",
      '    text "City"',
      "  row",
      '    text "Bergen"',
      'text "Window seat"',
      'text "Aisle seat"',
      'clickable "More flights" [g1:e1]',
    ]);
  });

  // An open modal dialog leaves the browser's tree its root, `html` and the dialog; the page snapshot keeps the page behind it.
  it("reads nothing that lies behind an open dialog", async () => {
    const byId = new Map(recorded.tree.map((node) => [node.nodeId, node]));
    const [root, html] = recorded.tree;
    const dialog = recorded.tree.find((node) => node.role.value === "dialog");
    if (!root || !html || !dialog) throw new Error("the page has no dialog");
    const inside = (node: typeof dialog): (typeof dialog)[] => [
      node,
      ...node.childIds.flatMap((id) => inside(byId.get(id) as typeof dialog)),
    ];
    const tree = [root, { ...html, childIds: [dialog.nodeId] }, ...inside(dialog)];
    const outline = outlinePage(await hostNodes({ ...recorded, tree }), new RefBook(() => 1));
    expect(outline.text.split("\n")).toEqual([
      'dialog "Cookies"',
      '  text "We use cookies"',
      '  button "Accept" [g1:e1]',
    ]);
  });
});
