import type { ReplayCard } from "../calls.ts";

export default {
  title: "Add a CSV export to the board",
  body: "<p>Three people asked for the board as a spreadsheet file. The export takes about a day to build.</p>",
  actions: [
    { id: "add", label: "Add the export", default: true },
    { id: "later", label: "Not for now", declines: true },
  ],
} satisfies ReplayCard;
