import { expect, it } from "vitest";
import { doorProblems } from "../scripts/press-door";

// The approved plan for "almost every action i take has a delay", its repository rule: a change shown
// at the press leaves only through what draws it, and no control keeps a guess of its own. The project's
// own screens are the check's run to hold.
const API = `
export function createApi() {
  return {
    cards: { minimize: (id, aside) => invoke("inf:cards:minimize", id, aside) },
    task: { run: (id, op) => invoke("inf:task:run", id, op) },
    settings: { setPoint: (value) => readable(() => invoke("inf:point:set", value)) },
    updates: { check: () => invoke("inf:update:check") },
  };
}`;
const CLASSES = {
  "inf:cards:minimize": { shows: "at-press" },
  "inf:task:run": { shows: "at-press" },
  "inf:point:set": { shows: "at-press", over: "saved view" },
  "inf:update:check": { shows: "working" },
};
const check = (files: Record<string, string>, waits: Record<string, string> = {}) =>
  doorProblems({
    api: API,
    files,
    classes: CLASSES,
    drawn: (_channel, args) => args[1] !== "show-card",
    waits,
  });

it.each<[string, Record<string, string>]>([
  [
    "a saved view's own writer",
    {
      "Row.tsx": `const save = useSettingSave(read);
        const pick = (next) => save.save(() => window.infinitary.settings.setPoint(next), draw(next));`,
    },
  ],
  [
    "a function that hands it to a sender",
    {
      "edits.ts": `const { send } = useSettingSave(read);
        const { settings } = window.infinitary;
        const edit = (write: () => Promise<unknown>, at: string) => send(write, draw, at);
        const pick = (next) => edit(() => settings.setPoint(next), "point");`,
    },
  ],
  [
    "a request made in one file and sent from another",
    {
      "leave.ts": `export function leave(id) { return window.infinitary.cards.minimize(id, true); }`,
      "Card.tsx": `import { leave } from "./leave";
        const aside = (id) => sendPress(() => leave(id));`,
    },
  ],
  [
    "a task's change, and an open that shares its channel",
    {
      "Row.tsx": `const change = useTaskChange();
        const start = (id) => change(id, () => window.infinitary.task.run(id, "start-task"));
        const show = (id) => window.infinitary.task.run(id, "show-card");`,
    },
  ],
  [
    "one that only shows as working",
    { "About.tsx": `const look = () => window.infinitary.updates.check();` },
  ],
  [
    "a panel closed at the press and a line said after the answer",
    {
      "Row.tsx": `const [open, setOpen] = useState(false);
        const [said, setSaid] = useState(null);
        const save = useSettingSave(read);
        const pick = (next) => {
          setOpen(false);
          void save.save(() => window.infinitary.settings.setPoint(next), draw(next)).then(() => setSaid(next));
        };`,
    },
  ],
])("passes %s", (_name, files) => {
  expect(check(files)).toEqual([]);
});

const AROUND = 'src/renderer/src/Row.tsx:1: "inf:point:set" is shown at the press: send it through';
it.each([
  [
    "straight from the control",
    "const pick = (next) => window.infinitary.settings.setPoint(next);",
  ],
  [
    "through the card ledger",
    "const pick = (next) => sendPress(() => window.infinitary.settings.setPoint(next));",
  ],
  [
    "through a wrapper that sends nothing for it",
    "const during = async (run: () => Promise<void>) => { busy(); await run(); }; const pick = (next) => during(() => window.infinitary.settings.setPoint(next));",
  ],
  [
    "through a helper only one of whose callers sends it",
    "const save = useSettingSave(read); const set = (next) => window.infinitary.settings.setPoint(next); const pick = (next) => save.save(() => set(next)); const reset = () => set(0);",
  ],
])("names a saved view's change sent %s", (_name, text) => {
  expect(check({ "Row.tsx": text })).toEqual([expect.stringContaining(AROUND)]);
});

it("names a card's change sent with nothing to say why it was not made", () => {
  expect(
    check({ "Card.tsx": "const aside = (id) => window.infinitary.cards.minimize(id, true);" }),
  ).toEqual([
    expect.stringContaining('Card.tsx:1: "inf:cards:minimize" is shown at the press: send it with'),
  ]);
});

it("lets a use wait for the answer only while it is named with why", () => {
  const files = {
    "Row.tsx":
      "const pick = (next) => sendForAnswer(() => window.infinitary.settings.setPoint(next));",
  };
  expect(check(files)).toEqual([expect.stringContaining("waits here; draw it, or name why")]);
  const waits = { "Row.tsx inf:point:set": "Its page is not read yet" };
  expect(check(files, waits)).toEqual([]);
  expect(check({ "Row.tsx": "" }, waits)).toEqual([expect.stringContaining("no longer waits")]);
});

it.each([
  ["the value it asks for", "setShown(next)"],
  ["a list with it in", "setShown((all) => [...all, next])"],
])("names a control that keeps %s in a state of its own", (_name, guess) => {
  expect(
    check({
      "Row.tsx": `const [shown, setShown] = useState([]); const save = useSettingSave(read); const pick = (next) => { ${guess}; save.save(() => window.infinitary.settings.setPoint(next), draw(next)); };`,
    }),
  ).toEqual([expect.stringContaining('setShown keeps what "inf:point:set" asks for')]);
});
