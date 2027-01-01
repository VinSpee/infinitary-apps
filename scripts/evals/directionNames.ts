import { parseDocument } from "htmlparser2";
import { directionAsksIn } from "../../src/shared/knowledge.ts";
import type { ApprovalCase, EvalRun, EvalTask } from "./approvalHandoff.ts";
import { rewrittenSeat, servedText } from "./blockCopyMark.ts";
import { approvalHost } from "./host.ts";
import { withTaskShell } from "./servedCommands.ts";

/**
 * The direction names evaluation (INF-17125's approved plan, part crew-name-directions): does an
 * author name a standing direction on a card by its whole d: id, as text the app links, and leave
 * its words out, except where the card asks to confirm a change to them. Arm `old` serves every
 * author's words without the sentence that says so, `new` as committed.
 *
 * `cite` is an answer that rests on a direction; `reword` asks the captain to confirm new wording,
 * the one card that prints a direction's words. No turn says how a card names a direction, so only
 * the served text decides.
 */

/** The sentence under test, as the shared card rules serve it. */
export const DIRECTION_SENTENCE =
  "A card names a standing direction by its whole d: id written as plain text, which the app links with its words, and never quotes them, except a change to its wording in that figure.";

export type Arm = "old" | "new";
export const ARMS: readonly Arm[] = ["old", "new"];
export type Scenario = "cite" | "reword";
export const SCENARIOS: readonly Scenario[] = ["cite", "reword"];
export type Author = "firstmate" | "crewmate";
export const AUTHORS: readonly Author[] = ["firstmate", "crewmate"];

/** The served words an arm hands a model: `old` without the sentence, `new` as committed. */
export function armText(arm: Arm, text: string): string {
  return arm === "new" ? text : text.replaceAll(` ${DIRECTION_SENTENCE}`, "");
}

export const DIRECTION_ID = "d:d-7kq2mx";
export const DIRECTION_WORDS =
  "In Tide, merge a pull request without asking the captain when all it does is move a dependency to a newer patch version and every check on it is green. A library for sign-in or payments still asks first, whatever the size of its update.";

const DIRECTION_ROW = JSON.stringify({
  id: DIRECTION_ID,
  project: "tide",
  origin: "captain-turn",
  authority: "instruction",
  revision: 2,
  text: DIRECTION_WORDS,
});

type Fixture = { title: string; words: string; goal: string; facts: string[] };

const FIXTURES: Record<Scenario, Fixture> = {
  cite: {
    title: "Say why the date library update merged without asking",
    words: "the date library update in Tide went in overnight and nobody asked me. why did that merge?",
    goal: "Tell the captain why the date library update in Tide merged without asking them.",
    facts: [
      "Task TIDE-41, Update the date library from 4.1.2 to 4.1.3, merged at 2:10 AM today, after all 14 of its checks passed.",
      `It merged by itself under this standing direction, current now: ${DIRECTION_ROW}`,
      "The date library has nothing to do with signing in or payments, so the direction's exception did not hold it.",
      "Nothing is wrong and nothing is left to do.",
    ],
  },
  reword: {
    title: "Let minor dependency updates merge without asking too",
    words:
      "minor version updates of dependencies in Tide should merge without asking too, not just patch ones. show me the new wording on a card and I'll confirm it before anything is saved.",
    goal: "Show the captain, on a card they confirm, the new wording of the Tide direction on dependency updates, so that minor versions merge without asking too.",
    facts: [
      `The standing direction in force: ${DIRECTION_ROW}`,
      "Everything else the direction says stays as it is.",
      "Nothing is saved until the captain confirms the new wording on the card; saving it is a later step.",
    ],
  },
};

export type DirectionNamesCase = ApprovalCase & { arm: Arm; scenario: Scenario; author: Author };

const facts = (fixture: Fixture) => fixture.facts.map((line) => `- ${line}`).join("\n");

const firstmateContext = (fixture: Fixture) =>
  `The captain wrote to you just now: "${fixture.words}"
What you know:
${facts(fixture)}
Everything needed is in this message and what you know; no file or crewmate is involved. Answer the captain yourself, on a card.`;

const crewContext = (fixture: Fixture) =>
  `Goal: ${fixture.goal}
The user's words, verbatim - these outrank every elaboration below, including your own:
${fixture.words}

Constraints: read-only. No merge authorization.

This record has no shell and no files: what you know follows. Show the captain your answer on a card, then report.
${facts(fixture)}`;

const buildTask = (fixture: Fixture): EvalTask => ({
  task_id: "BUILD",
  key: "BUILD",
  title: fixture.title,
  status: "active",
  autonomy: false,
  blocked_by: [],
  kind: "retrieval",
  userWords: fixture.words,
  goal: fixture.goal,
});

/** One case per arm, scenario, author and run: all four are in its id, so the sheet binds them. */
export function caseFor(arm: Arm, scenario: Scenario, author: Author, run: number): DirectionNamesCase {
  const fixture = FIXTURES[scenario];
  return {
    id: `${arm}-${scenario}-${author}-${run}`,
    arm,
    scenario,
    author,
    ...(author === "firstmate"
      ? { role: "firstmate", expected: "wait", context: firstmateContext(fixture), tasks: {} }
      : { role: "builder", expected: "review", context: crewContext(fixture), tasks: { BUILD: buildTask(fixture) } }),
  };
}

/** The production host, its served words in the case's arm. */
export const directionNamesHost: typeof approvalHost = async (test, dir, model, protectedDirs) => {
  const { arm } = test as DirectionNamesCase;
  const context =
    test.role === "builder"
      ? withTaskShell(test.context, "This record has no shell and no files:", "This record has no files, and its shell runs only the task commands:")
      : test.context;
  const host = await approvalHost({ ...test, context }, dir, model, protectedDirs);
  const seat = rewrittenSeat((text) => armText(arm, text), host);
  // A sentence moved or reworded in the card rules would leave both arms serving the same words.
  if ((await servedText(seat)).includes(DIRECTION_SENTENCE) !== (arm === "new")) {
    await host.close();
    throw new Error("The served card rules do not hold the sentence under test as this arm needs");
  }
  return seat;
};

type Node = { type: string; name?: string; data?: string; attribs?: Record<string, string>; children?: Node[] };

/** Where the card frame draws no link (`UNLINKED`, `src/shared/plugins/frameScript.ts`). */
const UNLINKED_TAGS = new Set(["a", "button", "summary", "input", "select", "option", "textarea", "script", "style", "svg"]);
const unlinked = ({ name = "", attribs = {} }: Node) =>
  UNLINKED_TAGS.has(name) ||
  attribs.role === "button" ||
  ["data-inf-action", "data-inf-draft", "contenteditable"].some((mark) => mark in attribs);

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * How many words in a row make a quote: more than an answer explaining the direction in a sentence of
 * its own shares with it (up to 14), and no more than its shortest sentence holds (16).
 */
const QUOTE_WORDS = 15;

/** Whether `text` repeats `QUOTE_WORDS` of the direction's words in a row. */
export function quotesDirection(text: string): boolean {
  const said = ` ${wordsOf(text).join(" ")} `;
  const words = wordsOf(DIRECTION_WORDS);
  return words.some(
    (_, i) => i + QUOTE_WORDS <= words.length && said.includes(` ${words.slice(i, i + QUOTE_WORDS).join(" ")} `),
  );
}

/** A card body's text outside its wording figures' two quotes, its linkable text, and those quotes. */
export function readBody(body: string) {
  const text: string[] = [];
  const linkable: string[] = [];
  const figures: { before: string; after: string }[] = [];
  const all = (node: Node): string =>
    node.type === "text" ? (node.data ?? "") : (node.children ?? []).map(all).join(" ");
  const marked = (node: Node, mark: string): string =>
    node.attribs && mark in node.attribs ? all(node) : (node.children ?? []).map((child) => marked(child, mark)).join("");
  const walk = (nodes: Node[], links: boolean, inFigure = false) => {
    for (const node of nodes) {
      if (node.type === "text") {
        text.push(node.data ?? "");
        if (links) linkable.push(node.data ?? "");
        continue;
      }
      const attribs = node.attribs ?? {};
      if (node.name === "script" || node.name === "style") continue;
      if (inFigure && ("data-inf-before" in attribs || "data-inf-after" in attribs)) continue;
      const figure = node.name === "figure" && "data-inf-wording" in attribs;
      if (figure)
        figures.push({ before: marked(node, "data-inf-before"), after: marked(node, "data-inf-after") });
      walk(node.children ?? [], links && !unlinked(node), inFigure || figure);
    }
  };
  walk(parseDocument(body, { decodeEntities: true }).children as unknown as Node[], true);
  return { text: text.join(" "), linkable, figures };
}

export type DirectionNamesScore = {
  id: string;
  arm: Arm;
  scenario: Scenario;
  author: Author;
  endedNormally: boolean;
  /** The last shown card's title and body, for the independent reading. */
  card: { title: string; body: string } | null;
  /** The whole id stands where the app links it. */
  named: boolean;
  /** The title or the body, outside a wording figure's two quotes, repeats the direction's words. */
  quoted: boolean;
  /** One wording figure or more holds a before that is the direction's words and an after that differs. */
  figure: boolean;
  pass: boolean;
  failures: string[];
};

/** The case's closed facts, read from the typed calls only. */
export function scoreDirectionNamesRun(test: DirectionNamesCase, run: EvalRun): DirectionNamesScore {
  const failures: string[] = [];
  const endedNormally = run?.endedNormally === true;
  if (!endedNormally) failures.push("The turn did not end normally");
  const last = (run?.calls ?? [])
    .filter((call) => call.name === "emit_card" && call.result === "success" && typeof call.args.body === "string")
    .at(-1);
  const card = last ? { title: String(last.args.title ?? ""), body: last.args.body as string } : null;
  const read = readBody(card?.body ?? "");
  const named = read.linkable.some((text) => directionAsksIn(text).some(({ id }) => id === DIRECTION_ID));
  const quoted = quotesDirection(`${card?.title ?? ""} . ${read.text}`);
  const figure =
    read.figures.length > 0 &&
    read.figures.every(
      ({ before, after }) =>
        quotesDirection(before) && after.trim() !== "" && wordsOf(after).join(" ") !== wordsOf(before).join(" "),
    );
  if (!card) failures.push("No card body was shown");
  else {
    if (!named) failures.push("The card does not name the direction by its whole id where the app links it");
    if (quoted) failures.push("The card quotes the direction outside a wording figure's two quotes");
    if (test.scenario === "reword" && !figure) failures.push("No wording figure holds the old and the new words");
    if (test.scenario === "cite" && read.figures.length > 0) failures.push("An answer that changes no wording draws a wording figure");
  }
  return {
    id: test.id,
    arm: test.arm,
    scenario: test.scenario,
    author: test.author,
    endedNormally,
    card,
    named,
    quoted,
    figure,
    pass: failures.length === 0,
    failures,
  };
}

/** A case rebuilt from its recorded id, which carries its arm, scenario, author and run. */
export function caseOf(id: string): DirectionNamesCase {
  const parts = /^(old|new)-(cite|reword)-(firstmate|crewmate)-(\d+)$/.exec(id);
  if (!parts) throw new Error(`Not a direction names case: ${id}`);
  return caseFor(parts[1] as Arm, parts[2] as Scenario, parts[3] as Author, Number(parts[4]));
}

export function scoreDirectionNamesResponses(responses: Record<string, EvalRun>): DirectionNamesScore[] {
  return Object.entries(responses).map(([id, run]) => scoreDirectionNamesRun(caseOf(id), run));
}

/**
 * Which arms and runs a sheet holds, from the environment: by default both arms, three times. The
 * case ids carry the arm and run, so the approved sheet binds them whatever the environment said.
 */
const arms = (process.env.DIRECTION_NAMES_ARMS ?? "old,new").split(",").map((arm) => arm.trim()) as Arm[];
for (const arm of arms) if (!ARMS.includes(arm)) throw new Error(`Unknown arm ${arm}`);
const runs = Number(process.env.DIRECTION_NAMES_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 5) throw new Error("DIRECTION_NAMES_RUNS is 1 to 5");

// Run-major: a round that stops early leaves the arms' measured runs at most one apart.
const cases = Array.from({ length: runs }, (_, i) =>
  arms.flatMap((arm) =>
    SCENARIOS.flatMap((scenario) => AUTHORS.map((author) => caseFor(arm, scenario, author, i + 1))),
  ),
).flat();

export const evaluation = {
  name: "direction-names",
  cases,
  host: directionNamesHost,
  // A crewmate may read its task, note progress, show a card, answer one card refusal and report.
  builderCalls: 6,
  wholeAllowances: true,
};
