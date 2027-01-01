import { ownTaskCommand } from "../axi/names.ts";
import { readPosix } from "./posixLine.ts";
import { readPowerShell } from "./powerShellLine.ts";
import {
  ASSIGNMENT,
  type Command,
  type Expansion,
  LEADING,
  type Reading,
  type Word,
} from "./shellLine.ts";

/**
 * What a shell would put in place of the text a crewmate wrote for one of the app's commands
 * (docs/action-gate.md, "Text the shell would change"). The shell changes double-quoted and bare
 * text before the command starts, so the command cannot see what was lost and only a reading of
 * the line, before it runs, can say so. A line is read for its words alone: nothing here decides
 * what any other program on it may do.
 */

/** The two families of shell a crewmate's line runs in: zsh, bash and dash read alike here. */
export type LineShell = "posix" | "powershell";

/** A change the shell would make: in which command, and the expansion as written or an apostrophe. */
export type ChangedText = { command: string; written: string };

/**
 * The commands that carry a crewmate's words into the app or out to where others read them, and
 * the flags that do in commands that otherwise take a program, a path or a page's fields, where a
 * variable is the point.
 */
const TEXT_COMMANDS: ReadonlyMap<string, RegExp | undefined> = new Map([
  ["infinitary-task-axi", undefined],
  ["infinitary-card-axi", undefined],
  ["infinitary-change-axi", undefined],
  ["infinitary-forge-axi", undefined],
  ["infinitary-knowledge-axi", undefined],
  ["infinitary-panel-axi", undefined],
  ["infinitary-integrations-axi", undefined],
  ["infinitary-feedback-axi", undefined],
  ["infinitary-share-axi", undefined],
  ["infinitary-secrets-axi", /^--(?:reason|name|place|how)$/],
  ["infinitary-stops-axi", /^--label$/],
  ["infinitary-browser-axi", /^--reason$/],
]);

/** The first change a shell would make to an app command's text unasked, or undefined. */
export function changedText(line: string, shell: LineShell): ChangedText | undefined {
  // Most lines name no app command, so they are not read at all.
  if (!/(?:infinitary|fm)-[a-z]+-axi/.test(line)) return undefined;
  const reading = shell === "posix" ? readPosix(line) : readPowerShell(line);
  for (const command of reading.commands) {
    const at = command.words.findIndex((word) => textCommand(word) !== undefined);
    const name = at >= 0 && textCommand(command.words[at] as Word);
    if (!name || !command.words.slice(0, at).every(mayLead)) continue;
    const only = TEXT_COMMANDS.get(name);
    for (let i = at + 1; i < command.words.length; i++) {
      const word = command.words[i] as Word;
      const before = command.words[i - 1]?.text ?? "";
      const flag = /^(--[a-z-]+)=/.exec(word.text)?.[1] ?? before;
      if (only && word.text === "--") break; // another program's own words follow
      if (word.apostrophe || (!only && endsEarly(word, flag, command.words[i + 1])))
        return { command: name, written: APOSTROPHE };
      if (only && !only.test(flag)) continue;
      const changed = word.expansions.find(
        (each) => !passes(each, word, flag, command, reading, new Set()),
      );
      if (changed) return { command: name, written: changed.written };
    }
  }
  return undefined;
}

const APOSTROPHE = "'";

/**
 * A flag's single-quoted value with a bare word after it, as `'the crews' plan'` leaves: the quote
 * that ended it was an apostrophe. A quoted word there is another input of the command's own.
 */
function endsEarly(word: Word, flag: string, next: Word | undefined): boolean {
  return (
    !!word.single &&
    /^--[a-z-]+$/.test(flag) &&
    !!next?.text &&
    next.bare &&
    !/^(?:-|[\d*]?>)/.test(next.text)
  );
}

/**
 * Whether an expansion may fill in. Outside quotes a variable is always meant, though what the
 * line put in it may not be, and a command is when it is a flag's whole value.
 */
function passes(
  each: Expansion,
  word: Word,
  flag: string,
  command: Command,
  reading: Reading,
  seen: Set<string>,
): boolean {
  if (meant(each, word, flag, command, reading, seen)) return true;
  if (each.quoted) return false;
  if (each.kind === "command") return whole(word) && /^--[a-z-]+$/.test(flag);
  return each.kind === "name" ? !reading.set.has(each.name ?? "") : each.kind === "other";
}

/** A word that is one expansion alone, after its `--flag=` if it has one. */
function whole(word: Word): boolean {
  return word.text.replace(/^--[a-z-]+=/, "").trim() === "" && word.expansions.length === 1;
}

function textCommand(word: Word): string | undefined {
  if (word.expansions.length > 0 && !/[\\/]/.test(word.text)) return undefined;
  const base = word.text.slice(
    Math.max(word.text.lastIndexOf("/"), word.text.lastIndexOf("\\")) + 1,
  );
  const name = ownTaskCommand(base.replace(/\.cmd$/i, ""));
  return TEXT_COMMANDS.has(name) ? name : undefined;
}

function mayLead(word: Word): boolean {
  return (
    LEADING.has(word.text) || ASSIGNMENT.test(word.text) || /^(?:-\S*|\d+[smh]?)$/.test(word.text)
  );
}

/**
 * Whether the line itself shows an expansion was meant: a variable it sets, a function's own
 * arguments inside a function, a command's exit code or process number, a value that is one file's
 * words or one command's JSON. A path, an address or an id may also hold a variable set outside
 * the line, since no sentence goes there.
 */
function meant(
  each: Expansion,
  word: Word,
  flag: string,
  command: Command,
  reading: Reading,
  seen: Set<string>,
): boolean {
  const path = PATH_FLAG.test(flag) || namesFile(word.text, flag);
  const keeps = (values: readonly Word[]) =>
    values.every((value) => keptValue(value, command, reading, seen));
  switch (each.kind) {
    case "command":
      if (VALUE_FLAG.test(flag) || PATH_FLAG.test(flag)) return true;
      return (
        whole(word) &&
        (JSON_FLAG.test(flag) ||
          (each.file?.every(
            (one) => inFolder(one) || meant(one, word, "--file", command, reading, seen),
          ) ??
            false))
      );
    case "other":
      return path;
    case "digit":
    case "args":
      if (/^\$\d[\d.,]*\d/.test(each.written)) return false; // `$14.99` is an amount anywhere
      if (!command.inFunction && !reading.args) return false;
      if (seen.has(ARGUMENTS)) return true; // a function may hand its own on
      seen.add(ARGUMENTS);
      return keeps([...(command.inFunction ? callers(reading) : []), ...(reading.args ?? [])]);
    case "name": {
      const name = each.name ?? "";
      const given = reading.set.get(name);
      if (path || VALUE_FLAG.test(flag)) return true;
      if (!given) return false;
      if (seen.has(name)) return true;
      seen.add(name);
      return keeps(given) && (!reading.parameters.has(name) || keeps(callers(reading)));
    }
  }
}

/** Stands for a function's or the line's own arguments among the names already followed. */
const ARGUMENTS = "$@";

/** What the line hands the functions it defines. */
function callers({ commands, functions }: Reading): Word[] {
  return commands.flatMap(({ words: [first, ...rest] }) =>
    first && (functions.has(first.text) || functions.has(first.text.toLowerCase())) ? rest : [],
  );
}

/**
 * Whether a value the line keeps for later holds what was written. A sentence is judged as an app
 * command's own text is, and so is what the value takes from another the line gives; a value with
 * no space in it, a path and one command's answer are meant.
 */
function keptValue(value: Word, command: Command, reading: Reading, seen: Set<string>): boolean {
  const sentence = /\s/.test(value.text);
  const inFunction = command.inFunction || reading.functions.size > 0;
  return (
    !value.apostrophe &&
    value.expansions.every((each) => {
      if (meant(each, value, "", { ...command, inFunction }, reading, seen)) return true;
      if (each.kind === "digit" || each.kind === "args") return false;
      if (sentence && each.quoted && !(each.kind === "name" && SPACED_PATH.test(value.text)))
        return false;
      return each.kind !== "name" || !reading.set.has(each.name ?? "");
    })
  );
}

/** A path through a folder whose name holds a space; after its last slash, no sentence goes on. */
const SPACED_PATH = /^(?:~|\.{1,2}|[A-Za-z]:)?[\\/](?=\S)(?:[^\\/\n]*[\\/])*\S*$/;

/** `@path` for a flag that takes a file either way, or `--input`'s bare path. */
function namesFile(text: string, flag: string): boolean {
  return (
    /^@(?:\S*|\/[^\n]+)$/.test(text) || (flag === "--input" && /^(?:[^\s{]+|\/[^\n]+)$/.test(text))
  );
}

/** A folder or a name for a passing file, in the path of a file whose words are sent. */
function inFolder(each: Expansion): boolean {
  return each.kind === "other" || /^(?:TMPDIR|PWD)$/.test(each.name ?? "");
}

/** A flag whose value the app opens, writes or finds a file by, rather than keeps as words. */
const PATH_FLAG = /^--(?:[a-z-]+-file|files?|folder|samples|test-path|browser-page|out)$/;
/** A flag that names an address, a time or a number, where no sentence goes. */
const VALUE_FLAG = /^--(?:path|since|limit|offset|[a-z-]*id|[a-z-]*minutes|at)$/;
/** A flag that takes JSON: a whole value one command prints is never a sentence. */
const JSON_FLAG =
  /^--(?:[a-z-]+-json|input|validation|diagnosis|story|responses|conflict-repair|check-back|rerun|repair|plan|actions|patch|param)$/;

/** What a crewmate reads when its line did not run because its shell would change its text. */
export function changedTextRefusal({ command, written }: ChangedText, shell: LineShell): string {
  const posix = shell === "posix";
  // i18n-exempt: served to the crewmate's model, never shown
  return [
    written === APOSTROPHE
      ? `An apostrophe ends the single-quoted text you gave ${command}, so your shell would read the words after it as its own, and nothing on this line ran.`
      : `Your shell would replace ${written} in the text you gave ${command} before the app reads it, so nothing on this line ran.`,
    `Put the text in single quotes, where the shell changes nothing, writing an apostrophe inside as ${posix ? "'\\''" : "''"}; or save it to a file and give that flag's file form, such as --text-file for --text, which suits long text and words from outside.`,
    posix
      ? `To fill a value in on purpose, set it in a named variable first on the same line, such as SHA=$(git rev-parse HEAD), holding that value alone, and write "$SHA"; a whole value of "$(cat FILE)" passes too.`
      : 'To fill a value in on purpose, set it in a named variable first on the same line, such as $sha = git rev-parse HEAD, holding that value alone, and write "$sha"; a whole value of "$(Get-Content -Raw FILE)" passes too.',
  ].join(" ");
}
