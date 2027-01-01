/**
 * Every press shows itself one way (primitives/predicted-changes.md). Three things hold it there:
 *
 *   1. Each change request a window can send has one class in `CHANGE_PRESSES`, and no other row stands there.
 *   2. A request shown at the press is made inside what draws it: a saved view's writer (`useSettingSave`),
 *      or, for cards, messages and tasks, `sendPress` or `sendChange`. One that only waits is named in `WAITS`.
 *   3. The function that makes it keeps none of what it asks for in a state of its own.
 *
 * It reads the source by names, with no types. It follows a request through the functions that hand it on, and
 * so does not see one passed as a bare value through props, whether a `draw` is right, or a guess kept in the
 * window's store or derived as a component renders; the journeys hold those. Plain Node type stripping; `pnpm check` runs it.
 *
 *   node scripts/press-door.ts    exits 1 naming each request that goes around
 */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

const FILE = "scripts/press-door.ts";
const SCREENS = "src/renderer/src/";
const API = "src/preload/api.ts";

/** What sends a request: a saved view's writer, the ledger of cards, messages and tasks, or a wait for the answer. */
type Sender = "saved view" | "ledger" | "answer";
const SENDERS: Record<string, Sender> = {
  sendPress: "ledger",
  sendChange: "ledger",
  sendForAnswer: "answer",
};
/** The writers a saved view hands out, by the names it gives them (`useSettingSave`). */
const WRITERS = ["save", "send"];
/** Hooks whose result, and types whose value, is itself a sender. */
const SENDER_HOOKS: Record<string, Sender> = { useTaskChange: "ledger", TaskChange: "ledger" };

/** Each use of a request shown at the press elsewhere that waits for its answer, by file and channel. */
export const WAITS: Record<string, string> = {
  "accounts/CustomApiFirstmate.tsx inf:settings:firstmate-model:set":
    "The first run goes on only once the first mate has its model",
  "app/shellCommands.ts inf:automation:pause-all":
    "The command opens the page, whose rules are not read yet",
  "settings/AccountRemoval.tsx inf:repos:configure":
    "The account goes only once each project is on the other one",
  "settings/BatchBranchField.tsx inf:repos:configure":
    "The first mate's computer reads the project's branches before it takes a name",
  "settings/CloudIntegration.tsx inf:integrations:cloud":
    "The provider tries the key before it is kept",
  "settings/CommitsAs.tsx inf:forges:commit-identity":
    "Its row is drawn over the sign-ins a sign-in's own steps push, which no saved view holds",
  "settings/DeviceSignIns.tsx inf:accounts:use-saved-resets":
    "Turning it on may sign Codex in first, whose steps its row shows",
  "settings/DevicesTab.tsx inf:devices:remove":
    "Its work comes here first, and the row says each step",
  "settings/DiscordSetup.tsx inf:integrations:discord":
    "Discord says whether the token works before it is kept",
  "settings/IntegrationsTab.tsx inf:integrations:cloud":
    "The step closes only once the account has its projects",
  "settings/IntegrationsTab.tsx inf:integrations:configure":
    "A new command runs once before it is kept",
  "settings/IntegrationsTab.tsx inf:integrations:other-account":
    "Only the first mate's computer can say whether another account can be added",
  "settings/IntegrationsTab.tsx inf:integrations:remove":
    "An inbox's notes are deleted for good and a cloud account's work comes home first, so neither reads as gone before it is",
  "settings/SubscriptionsTab.tsx inf:accounts:use-saved-resets":
    "Turning it on may sign Codex in first, whose steps its row shows",
};

type Class = { shows: string; over?: string };
type Fn = ts.FunctionLikeDeclaration;
type Site = { file: string; at: ts.Node; channel: string; asked: ts.Node[] };

const isFn = (node: ts.Node): node is Fn =>
  ts.isFunctionDeclaration(node) ||
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isMethodDeclaration(node);

const parse = (path: string, text: string) =>
  ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

function each(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => each(child, visit));
}

const squash = (text: string) => text.replace(/\s+/g, "").replace(/\?\./g, ".").replace(/!/g, "");

/** The window API's methods that send each channel, by their path under `window.infinitary`. */
export function apiPaths(text: string): Map<string, string> {
  const paths = new Map<string, string>();
  const under = (object: ts.ObjectLiteralExpression, at: string[]) => {
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const path = [...at, property.name.getText()];
      if (ts.isObjectLiteralExpression(property.initializer)) {
        under(property.initializer, path);
        continue;
      }
      each(property.initializer, (node) => {
        if (!ts.isCallExpression(node) || node.expression.getText() !== "invoke") return;
        const [channel] = node.arguments;
        if (channel && ts.isStringLiteralLike(channel)) paths.set(path.join("."), channel.text);
      });
    }
  };
  each(parse(API, text), (node) => {
    if (!ts.isFunctionDeclaration(node) || node.name?.text !== "createApi") return;
    for (const statement of node.body?.statements ?? [])
      if (
        ts.isReturnStatement(statement) &&
        statement.expression &&
        ts.isObjectLiteralExpression(statement.expression)
      )
        under(statement.expression, []);
  });
  return paths;
}

/** The name a function is called by: its own, its constant's (through a hook such as `useCallback`), or its key's. */
function nameOf(fn: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) return fn.name?.getText();
  let up = fn.parent;
  while (up && (ts.isParenthesizedExpression(up) || (ts.isCallExpression(up) && /^use[A-Z]/.test(up.expression.getText()))))
    up = up.parent;
  return up && (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) && ts.isIdentifier(up.name)
    ? up.name.text
    : undefined;
}

/** The named function a function is made inside, when there is one. */
function ownerOf(fn: ts.Node): string | undefined {
  let up = fn.parent;
  while (up && !(isFn(up) && nameOf(up))) up = up.parent;
  return up && nameOf(up);
}

/** Whether a node runs only once an answer is in, or after the branch that made the request has left. */
function runsApart(node: ts.Node, from: ts.Node, fn: ts.Node): boolean {
  for (let up = node; up !== fn && up.parent; up = up.parent) {
    const call = up.parent;
    if (
      ts.isCallExpression(call) &&
      call.expression !== up &&
      ts.isPropertyAccessExpression(call.expression) &&
      ["then", "catch", "finally"].includes(call.expression.name.text)
    )
      return true;
  }
  if (node.getStart() < from.end) return false;
  for (let up = from; up !== fn && up.parent; up = up.parent)
    if (ts.isBlock(up) && up.parent !== fn && node.getStart() >= up.end) {
      const last = up.statements.at(-1);
      if (last && ts.isReturnStatement(last)) return true;
    }
  return false;
}

/** What one file calls by name. */
class Names {
  readonly tree: ts.SourceFile;
  /** A name for part of the window API, with its path. */
  readonly api = new Map<string, string>();
  /** A name this file gives a sender. */
  readonly senders = new Map<string, Sender>();
  readonly own = new Set<string>();
  /** A name taken from what a hook hands out, as the hook and its own name for it. */
  readonly handed = new Map<string, string>();
  readonly file: string;

  constructor(file: string, text: string) {
    this.file = file;
    this.tree = parse(file, text);
    each(this.tree, (node) => {
      if (isFn(node)) {
        const name = nameOf(node);
        if (name) this.own.add(name);
      }
      if (ts.isVariableDeclaration(node) && node.initializer) this.reads(node.name, node.initializer);
      if (
        (ts.isParameter(node) || ts.isPropertySignature(node)) &&
        node.type &&
        ts.isIdentifier(node.name)
      ) {
        const kind = SENDER_HOOKS[node.type.getText()];
        if (kind) this.senders.set(node.name.text, kind);
      }
      if (
        ts.isBindingElement(node) &&
        ts.isIdentifier(node.name) &&
        WRITERS.includes((node.propertyName ?? node.name).getText()) &&
        !this.api.has(node.name.text)
      )
        this.senders.set(node.name.text, "saved view");
    });
  }

  private reads(name: ts.BindingName, from: ts.Expression) {
    const text = squash(from.getText());
    const path = /^window\.infinitary(?:\.([\w.]+))?$/.exec(text);
    const [root, ...rest] = text.split(".");
    const base = path ? (path[1] ?? "") : this.api.has(root ?? "") ? [this.api.get(root ?? ""), ...rest].filter(Boolean).join(".") : undefined;
    if (base !== undefined && /^[\w.]+$/.test(text)) {
      if (ts.isIdentifier(name)) this.api.set(name.text, base);
      else if (ts.isObjectBindingPattern(name))
        for (const one of name.elements)
          this.api.set(one.name.getText(), [base, (one.propertyName ?? one.name).getText()].filter(Boolean).join("."));
      return;
    }
    if (ts.isIdentifier(name) && ts.isPropertyAccessExpression(from) && WRITERS.includes(from.name.text))
      this.senders.set(name.text, "saved view");
    if (ts.isCallExpression(from) && ts.isObjectBindingPattern(name))
      for (const one of name.elements)
        this.handed.set(one.name.getText(), `${from.expression.getText()}.${(one.propertyName ?? one.name).getText()}`);
    const hook = ts.isCallExpression(from) ? SENDER_HOOKS[from.expression.getText()] : undefined;
    if (hook && ts.isIdentifier(name)) this.senders.set(name.text, hook);
  }

  /** The API path an expression reads, when it reads one. */
  path(node: ts.Node): string | undefined {
    const [root, ...rest] = squash(node.getText()).split(".");
    if (root === "window" && rest[0] === "infinitary") return rest.slice(1).join(".");
    const base = this.api.get(root ?? "");
    return base === undefined ? undefined : [base, ...rest].filter(Boolean).join(".");
  }
}

/** Every request a screen makes that is shown at the press, and whether it goes through what shows it. */
export function doorProblems(input: {
  api: string;
  files: Record<string, string>;
  classes: Record<string, Class>;
  /** Whether a request with these literal arguments is drawn; one that is not, such as an open, only shares its channel. */
  drawn?: (channel: string, args: readonly unknown[]) => boolean;
  waits?: Record<string, string>;
}): string[] {
  const { classes, waits = {}, drawn = () => true } = input;
  const paths = apiPaths(input.api);
  const files = Object.entries(input.files).map(([file, text]) => new Names(file, text));
  /** The functions that hand on what they are given to a sender, for the files that import them. */
  const wrappers = new Map<string, Sender>();
  const senderOf = (names: Names, call: ts.CallExpression): Sender | undefined => {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) {
      const known = names.senders.get(callee.text);
      if (known || names.own.has(callee.text)) return known;
      return SENDERS[callee.text] ?? wrappers.get(names.handed.get(callee.text) ?? callee.text);
    }
    if (!ts.isPropertyAccessExpression(callee) || names.path(callee) !== undefined) return undefined;
    return WRITERS.includes(callee.name.text) ? "saved view" : undefined;
  };
  /** The sender a node is handed to, by the nearest call around it whose argument it is in. */
  const around = (names: Names, node: ts.Node): { by: Sender; call: ts.CallExpression } | undefined => {
    for (let at = node; at.parent; at = at.parent) {
      if (!ts.isCallExpression(at.parent) || at.parent.expression === at) continue;
      const by = senderOf(names, at.parent);
      if (by) return { by, call: at.parent };
    }
    return undefined;
  };

  // A function whose own argument reaches a sender is a sender too, however many hand it on.
  for (let more = true; more; ) {
    more = false;
    for (const names of files)
      each(names.tree, (fn) => {
        if (!isFn(fn)) return;
        const name = nameOf(fn);
        if (!name || names.senders.has(name) || !fn.body) return;
        const given = new Set(
          fn.parameters.flatMap(({ name, type }) =>
            ts.isIdentifier(name) && type && ts.isFunctionTypeNode(type) ? [name.text] : [],
          ),
        );
        each(fn.body, (node) => {
          if (!ts.isIdentifier(node) || !given.has(node.text) || names.senders.has(name)) return;
          const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
          const passed = ts.isCallExpression(node.parent) && node.parent.arguments[0] === node;
          if (!called && !passed) return;
          const sent = around(names, node);
          if (!sent) return;
          names.senders.set(name, sent.by);
          const hook = ownerOf(fn);
          wrappers.set(hook ? `${hook}.${name}` : name, sent.by);
          more = true;
        });
      });
  }

  /** The senders every call of a function that makes a request itself is inside, across the files that call it. */
  const sentBy = (names: Names, name: string, seen: readonly string[] = []): Set<Sender | undefined> => {
    const by = new Set<Sender | undefined>();
    if (seen.includes(name)) return by;
    for (const other of files) {
      if (other !== names && !new RegExp(`import[^;]*\\b${name}\\b[^;]*from`).test(other.tree.text)) continue;
      each(other.tree, (node) => {
        if (!ts.isIdentifier(node) || node.text !== name) return;
        const { parent } = node;
        if (!parent || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return;
        if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isParameter(parent)) && parent.name === node) return;
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
        const sent = around(other, node);
        if (sent) by.add(sent.by);
        else if (ts.isCallExpression(parent) && parent.expression === node) for (const one of outward(other, node, [...seen, name])) by.add(one);
      });
    }
    return by;
  };
  /** The senders a node outside any goes through: those its named functions are handed to. */
  const outward = (names: Names, node: ts.Node, seen: readonly string[] = []): Set<Sender | undefined> => {
    const by = new Set<Sender | undefined>();
    for (let at = node.parent; at; at = at.parent) {
      const name = isFn(at) ? nameOf(at) : undefined;
      if (!name) continue;
      for (const one of sentBy(names, name, seen)) by.add(one);
      break;
    }
    return by.size ? by : new Set([undefined]);
  };

  const problems: string[] = [];
  if (paths.size === 0) problems.push(`${API}: no request was found in createApi; ${FILE} no longer reads it`);
  const waited = new Set<string>();
  const say = ({ file, at }: Site, words: string) => {
    const line = at.getSourceFile().getLineAndCharacterOfPosition(at.getStart()).line + 1;
    problems.push(`${SCREENS}${file}:${line}: ${words}`);
  };
  for (const names of files)
    each(names.tree, (node) => {
      if (!ts.isCallExpression(node)) return;
      const channel = paths.get(names.path(node.expression) ?? "");
      const row = channel === undefined ? undefined : classes[channel];
      if (!channel || row?.shows !== "at-press") return;
      const args = [...node.arguments];
      const literal = args.map((arg) => (ts.isStringLiteralLike(arg) ? arg.text : "asked"));
      if (args.some((arg) => ts.isStringLiteralLike(arg)) && !row.over && !drawn(channel, literal)) return;
      const site: Site = { file: names.file, at: node, channel, asked: args };
      const right: Sender = row.over ? "saved view" : "ledger";
      const sent = around(names, node);
      const by = sent ? new Set<Sender | undefined>([sent.by]) : outward(names, node);
      const wait = `${names.file} ${channel}`;
      for (const one of by) {
        if (one === right) continue;
        if (one === "answer" && row.over && waits[wait] !== undefined) {
          waited.add(wait);
          continue;
        }
        say(
          site,
          one === "answer"
            ? `"${channel}" is shown at the press elsewhere and waits here; draw it, or name why in WAITS (${FILE})`
            : row.over
              ? `"${channel}" is shown at the press: send it through the view its section saves (useSettingSave)`
              : `"${channel}" is shown at the press: send it with sendPress, sendChange or useTaskChange, which say why it was not made`,
        );
      }
      // A wait marks its own control as working, with what it asks for.
      if (by.has("answer")) return;
      for (const setter of ownGuesses(names, sent?.call ?? node, args))
        say(site, `${setter} keeps what "${channel}" asks for in a state of its own; its class draws it already`);
    });
  for (const wait of Object.keys(waits))
    if (!waited.has(wait)) problems.push(`${FILE}: WAITS names "${wait}", which no longer waits; remove it`);
  return problems;
}

/** The names an expression reads, apart from those only called or read for a property's name. */
function readsOf(node: ts.Node): Set<string> {
  const read = new Set<string>();
  each(node, (one) => {
    if (!ts.isIdentifier(one)) return;
    const { parent } = one;
    if (ts.isPropertyAccessExpression(parent) && parent.name === one) return;
    if (ts.isPropertyAssignment(parent) && parent.name === one) return;
    if (ts.isCallExpression(parent) && parent.expression === one) return;
    read.add(one.text);
  });
  return read;
}

/** The state setters a request's own function hands a value the request asks for, or a plain on and off. */
function ownGuesses(names: Names, from: ts.Node, asked: ts.Node[]): string[] {
  let fn: ts.Node | undefined = from.parent;
  while (fn && !isFn(fn)) fn = fn.parent;
  if (!fn) return [];
  const setters = new Set<string>();
  each(names.tree, (node) => {
    if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isArrayBindingPattern(node.name)) return;
    if (!/^(React\.)?useState\b/.test(node.initializer.getText())) return;
    // Made as the component draws, not at a press: its other presses are no part of it.
    if (node.getStart() >= fn.getStart() && node.end <= fn.end) return;
    const setter = node.name.elements[1];
    if (setter && ts.isBindingElement(setter)) setters.add(setter.name.getText());
  });
  const values = new Set(asked.flatMap((arg) => [...readsOf(arg)]));
  const found = new Set<string>();
  each(fn, (node) => {
    if (!ts.isCallExpression(node)) return;
    const name = node.expression.getText();
    if (!setters.has(name) || runsApart(node, from, fn)) return;
    if (node.arguments.some((arg) => [...readsOf(arg)].some((read) => values.has(read)))) found.add(name);
  });
  return [...found];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runner = await openModuleRunner();
  try {
    const { CHANGE_PRESSES, pressOf, unclassedChanges } = await runner.import<
      typeof import("../src/shared/changePresses.ts")
    >(join(REPO_ROOT, "src/shared/changePresses.ts"));
    const { invokeContract, VIEW_INVOKE_CHANNELS } = await runner.import<
      typeof import("../src/shared/ipc.ts")
    >(join(REPO_ROOT, "src/shared/ipc.ts"));
    const changing = VIEW_INVOKE_CHANNELS.filter((channel) => invokeContract[channel].effect === "change");
    const files = globSync(`${SCREENS}**/*.{ts,tsx}`, { cwd: REPO_ROOT }).filter(
      (path) => !/\.test\.|TestKit|testKit|\.generated\./.test(path),
    );
    const problems = [
      ...unclassedChanges(changing, Object.keys(CHANGE_PRESSES)).map(
        (channel) => `src/shared/changePresses.ts: "${channel}" needs one class there, and a row only while a window can send it as a change`,
      ),
      ...doorProblems({
        api: readFileSync(join(REPO_ROOT, API), "utf8"),
        files: Object.fromEntries(files.map((path) => [path.slice(SCREENS.length), readFileSync(join(REPO_ROOT, path), "utf8")])),
        classes: CHANGE_PRESSES,
        drawn: (channel, args) => pressOf(channel, args) !== undefined,
        waits: WAITS,
      }),
    ];
    if (problems.length) {
      console.error(problems.join("\n"));
      process.exitCode = 1;
    }
  } finally {
    await runner.close();
  }
}
