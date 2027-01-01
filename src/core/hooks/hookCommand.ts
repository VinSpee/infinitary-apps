import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { HOOK_FILE_MAX_BYTES, type HookArg, type HookFile, type HookPart } from "@shared/hooks";
import { hostPlatform } from "../platform";
import { digestFile, needsItsFolder } from "../programFile";
import {
  type ArgumentReader,
  argumentReader,
  type InlineCode,
  isCode,
  NOTHING,
  plainReader,
  type Reading,
  type RunsAs,
  SHELL_WORD,
} from "./hookPrograms";
import { cmdFindsPath, fileThere } from "./windowsProgram";

/**
 * The files a hook's command line names, and the line with each replaced by
 * a placeholder for its kept copy (docs/hooks.md, "Kept copies"): only a
 * copy of what the person approved runs, never the file as it is later. A
 * native program is the exception: it loads the libraries beside it, so it
 * runs where it is installed, while its bytes are the approved ones.
 *
 * A file counts when a word of the line, quotes taken off, resolves to a
 * regular file under the home folder or the project's folder: an absolute
 * path, one under `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (in Claude Code's
 * documented form `"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh` too), or a
 * relative path, which Claude Code runs from the project's folder. A word
 * that names a file from the project's folder and is not kept so marks the
 * hook `unkept`, since it would run what the crewmate's working copy holds:
 * one under `$CLAUDE_PROJECT_DIR`, `./` or `../` anywhere in the line, or a
 * relative path where the line names a program to run or the script a shell
 * or interpreter runs (`.claude/hooks/guard.sh`, `bash scripts/check.sh`),
 * itself or behind a program that starts another (`timeout 5 ./guard.sh`),
 * in a user hook or missing from the project's folder. A name with no folder
 * counts only as that script (`python3 guard.py`): anywhere else it may be
 * any word. Other relative arguments, such as `eslint src/`, are what a
 * program reads, which is not pinned. Once the line has left the top of the
 * working copy, as after `cd packages/a`, a relative path is never looked up
 * in the project's folder, where another file may have its name. What code
 * given inline names (`bash -c '...'`) is not kept either: that code stays as
 * written, and a shell's that starts with a file from the project's folder
 * marks the hook `unkept`. Where nothing in the line says which files from
 * the working copy a program runs, `mayRun` names that program.
 */

export type HookPlaces = {
  home: string;
  /** The project's own folder, for a project's hook; never a task's working copy. */
  project?: string;
};

/** A run of characters a shell reads as one word's text, quotes and expansions of the two folders included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|<>()`'"])+/g;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A word's text with its quotes taken off. */
function unquoted(word: string): string {
  let text = "";
  for (const piece of word.match(/"[^"]*"|'[^']*'|[^'"]+/g) ?? []) {
    if (piece.startsWith("'")) text += piece.slice(1, -1);
    else text += piece.startsWith('"') ? piece.slice(1, -1) : piece;
  }
  return text;
}

/** Whether a path is absolute where `platform` reads it. */
const absoluteOn = (text: string, platform: NodeJS.Platform) =>
  platform === "win32" ? win32.isAbsolute(text) : isAbsolute(text);

/**
 * A text that starts with the project's folder, by its variable or from
 * where a hook runs. Windows parts folders at either slash; elsewhere `\`
 * is a character of a name, as in the pattern `.\w+$`.
 */
const namesProject = (text: string, platform: NodeJS.Platform) =>
  /^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?\/)/.test(text) ||
  (platform === "win32" && /^\.\.?\\/.test(text));

/**
 * A path, or a script's name, that is looked up from the folder a shell is
 * in; what `~` or a variable starts leads where that says.
 */
const isRelative = (text: string, platform: NodeJS.Platform) =>
  text !== "" && !absoluteOn(text, platform) && !/^[~$]/.test(text);

/**
 * A text that names a file from the project's folder, which a crewmate's
 * hook would read from its working copy, where the crewmate writes, unless
 * a kept copy runs in its place.
 */
function fromProject(
  text: string,
  role: RunsAs | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): boolean {
  if (isCode(role)) return codeRuns(text, role, platform) === "first";
  if (role === "module") return false;
  if (platform === "win32")
    return fromProjectOnWindows(inShWords(text, platform), role !== undefined);
  if (namesProject(text, platform)) return true;
  return role !== undefined && text.includes("/") && isRelative(text, platform);
}

/**
 * `fromProject` for a line cmd.exe runs, whose paths take either slash and
 * may start at a drive's own folder (`C:guard.cmd`). cmd.exe expands
 * neither `~` nor `$NAME`, and leaves `%NAME%` as it is while this computer
 * has no such variable, so a path under one of those that has no kept copy
 * is read from the working copy, as any other relative path is. A path under
 * a variable it has, such as `%USERPROFILE%\guard.cmd`, leads where that
 * variable says.
 */
function fromProjectOnWindows(text: string, runs: boolean): boolean {
  if (namesProject(text, "win32")) return true;
  if (!runs || win32.isAbsolute(text)) return false;
  const variable = /^%([^%:]+)(?::[^%]*)?%/.exec(text)?.[1];
  const known = variable !== undefined && process.env[variable] !== undefined;
  return text.includes("/") || (!known && /\\|^[A-Za-z]:/.test(text));
}

/** A word's text with the home and project folders named as sh names them, where cmd.exe has names of its own. */
function inShWords(text: string, platform = hostPlatform()): string {
  if (platform !== "win32") return text;
  return text
    .replace(/^~\\/, "~/")
    .replace(/%(?:CLAUDE_PROJECT_DIR|CD)%(?=[\\/])/gi, () => "$CLAUDE_PROJECT_DIR");
}

/** The folder the line is in: a path from the top of the working copy, `~` outside it, undefined when it cannot be told. */
type Folder = string | undefined;
const TOP = ".";
const OUTSIDE = "~";

/**
 * Where the commands that `&` would start on their own and the pipeline a
 * line is in began: in neither does a `cd` move what follows.
 */
type Began = { list: Folder; pipe: Folder; piped: boolean };
const beganIn = (folder: Folder): Began => ({ list: folder, pipe: folder, piped: false });

/** The folder that `cd` or a folder option naming `to` leads to. */
function folderAfter(from: Folder, to: string): Folder {
  if (/^(?:\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\}|%CLAUDE_PROJECT_DIR%)$/i.test(to))
    return TOP;
  if (isAbsolute(to) || /^(?:~|\$HOME\b|\$\{HOME\}|%USERPROFILE%)/i.test(to)) return OUTSIDE;
  if (from === undefined || to === "" || to === "-" || /[$%]/.test(to)) return undefined;
  if (from === OUTSIDE) return OUTSIDE;
  return posix.join(from, to.replace(/\\/g, "/")).replace(/(?<=.)\/$/, "");
}

/** The line with each break after a backslash as spaces, as a shell joins them, every index kept. */
const joinedLines = (command: string) =>
  command.replace(/\\\r?\n/g, (joint) => " ".repeat(joint.length));

type LineWord = Reading & {
  word: string;
  index: number;
  /** What `role` is for: the word without its quotes, or the part of it the program runs. */
  text: string;
  /** `text` is all of the word, so a kept copy's path can stand in its place. */
  whole: boolean;
  /** What an organization's hook is read by, on each command's first word and its interpreter's arguments alone. */
  plain?: RunsAs | undefined;
  /** A command's own program, past what may stand before one; one that program starts is not. */
  starts: boolean;
  /** Certainly a file from the folder the line is in, so a script with no folder in its name is one too. */
  runs?: "program" | "script" | undefined;
  folder: Folder;
  /** Its command has a program that runs what it reads from standard input, once the line is read. */
  waits: () => boolean;
};

/** The condition of cmd.exe's `if`, which stands before the command it guards. */
const CMD_CONDITION =
  /^if\s+(?:\/i\s+)?(?:not\s+)?(?:(?:cmdextversion|defined|errorlevel|exist)\s+(?:"[^"]*"|[^\s"])+|(?:"[^"]*"|[^\s"=])+(?:\s*==\s*|\s+(?:equ|geq|gtr|leq|lss|neq)\s+)(?:"[^"]*"|[^\s"])+)/i;

/**
 * How many more pieces of code inside others are read for one word of a
 * hook's line. A person's line holds a few; past that nothing says what runs,
 * so a line made to hold thousands cannot keep the app busy.
 */
type Left = { lines: number };
const linesLeft = (): Left => ({ lines: 10 });

/** What parts one command from the next: `&&`, `||`, `|`, `|&`, `&`, `;` or a line break, and no redirection such as `>&` or `>|`. */
const JOINT = /(?<![<>|&])(?:&&|\|\||\|&?|&(?!>)|[;\n])/y;

/** The words that open and close commands which `|` and `&` then take as one. */
const OPENS = /^(?:\{|if|while|until|for|case|select)$/;
const CLOSES = /^(?:\}|fi|done|esac)$/;

/**
 * Each word of a command line with whether the line runs it: a program, at
 * the line's start and after each `;`, `&`, `|`, `(` or line break, never
 * after a redirection such as `&>` or `2>&1`, or what that program runs, as
 * an argument or from `<`: a script, code given inline, as `bash -c` or
 * `node -e` takes it, or another program, whose own arguments are read next
 * (`argumentReader`).
 *
 * `plain` is what an organization's hook is read by. It knows only a
 * program at a command's start and the arguments of an interpreter named
 * there: reading more would stop every call of a hook that runs now.
 *
 * Everything else follows the line as a shell does: past what stands before
 * a program with its options, past redirections, and into the folder a `cd`
 * leads to. Text over several lines, in quotes or after `<<`, and a comment
 * are never commands. `sh` is whether a shell other than cmd.exe and
 * PowerShell reads it, whose `&` starts what stands before it on its own.
 */
function* lineWords(
  command: string,
  sh = hostPlatform() !== "win32",
  left = linesLeft(),
): Generator<LineWord> {
  let end = 0;
  let plainly = NOTHING;
  /** The quote, `#` or `<<` whose text the words are in, and the word that ends a `<<`. */
  let aside = "";
  let heredoc = "";
  /** The command's own program has not come yet. */
  let starts = true;
  let args = NOTHING;
  let folder: Folder = TOP;
  /** The folder an option gives this one command. */
  let own: { folder: Folder } | undefined;
  let moves = false;
  let from = beganIn(TOP);
  /** `from` of each command such as `{` or `if` that is open. */
  const groups: Began[] = [];
  /** Each program of this command so far runs what follows it within the line's own shell, as `command` does. */
  let within = false;
  /** Where the text starts of a quote over several lines that opens a word, and does not go on with one as in `MSG="`. */
  let opened: number | undefined;
  /** cmd.exe's `for`, whose command follows its `do`. */
  let loop = false;
  /** Where the condition of a cmd.exe `if` ends. */
  let guarded = 0;
  /** What each open parenthesis or backquote returns the line to. */
  const outer: {
    by: string;
    at: number;
    folder: Folder;
    starts: boolean;
    args: ArgumentReader;
    own: { folder: Folder } | undefined;
    within: boolean;
    loop: boolean;
    from: Began;
  }[] = [];
  /** The last substitution, as written, which names the program it gives. */
  let given = "";
  const pushed: Folder[] = [];
  const begin = (text: string) => {
    moves = /^(?:cd|chdir|pushd)$/i.test(text);
    if (/^pushd$/i.test(text)) pushed.push(folder);
    if (/^popd$/i.test(text) && pushed.length > 0) folder = pushed.pop();
  };
  const part = (joint: string) => {
    const piped = joint === "|" || joint === "|&";
    if (piped || from.piped) folder = from.pipe;
    if (joint === "&" && sh) folder = from.list;
    const list = /^[&;\n]$/.test(joint) ? folder : from.list;
    from = { list, pipe: piped ? from.pipe : folder, piped };
  };

  for (const match of command.matchAll(WORD)) {
    const word = match[0];
    const text = unquoted(word);
    const index = match.index ?? 0;
    const between = command.slice(end, index);
    const gap = between.replace(/&>>?|>>?&|<&/g, "");
    const first = end === 0 ? /^\s*$/.test(gap) : /[;&|(\n]/.test(gap);
    if (first) plainly = plainReader(text);
    const plain = first ? "program" : plainly.read(text).role;

    let shell = "";
    /** The word goes on from a substitution, as `/lib` does in `$(pwd)/lib`. */
    let joined = false;
    for (const [offset, ch] of [...between].entries()) {
      const at = end + offset;
      if (ch === "\n" && aside === "#") aside = "";
      if (ch === "\n" && aside === "" && heredoc) aside = "<<";
      if (ch === aside) {
        aside = "";
        // The text those quotes held is one argument, such as code after `-c`.
        if (opened !== undefined) args.read(command.slice(opened, at));
      }
      // A quote WORD left alone has its pair on a later line.
      else if (/['"]/.test(ch) && !aside && command.includes("\n", at)) {
        aside = ch;
        opened = /[^\s;&|(]/.test(command[at - 1] ?? "") ? undefined : at + 1;
      } else if (!aside) {
        shell += ch;
        if (moves && /[;&|\n()`]/.test(ch)) {
          folder = /[(`]/.test(ch) ? undefined : OUTSIDE;
          moves = false;
        }
        JOINT.lastIndex = at;
        const joint = JOINT.exec(command)?.[0];
        if (joint) part(joint);
        const closes = ch === ")" || (ch === "`" && outer.at(-1)?.by === ch);
        joined = closes && outer.length > 0;
        if (closes) {
          const back = outer.pop();
          // A `)` that closes nothing ends a `case` pattern, and a command follows it.
          ({ folder, starts, args, own, within, loop, from } = back ?? {
            folder,
            starts: true,
            args: NOTHING,
            own: undefined,
            within: false,
            loop: false,
            from: beganIn(folder),
          });
          if (back) given = command.slice(back.by === "`" ? back.at : back.at - 1, at + 1);
        } else if (ch === "(" || ch === "`") {
          if (ch === "`" && !/[^\s;&|(]/.test(command[at - 1] ?? "")) {
            // `$(` leaves its `$` as a word of its own; what backquotes give is a word too.
            if (starts) args = argumentReader("$");
            else args.read("$");
            starts = false;
          }
          outer.push({ by: ch, at, folder, starts, args, own, within, loop, from });
          from = beganIn(folder);
          starts = true;
          args = NOTHING;
          own = undefined;
          loop = false;
        }
      }
    }
    end = index + word.length;
    const inText = aside !== "";
    if (aside === "<<" && text === heredoc && between.includes("\n")) aside = heredoc = "";
    if (!inText && word.startsWith("#")) aside = "#";

    let begins = false;
    let reading: Reading = {};
    if (!inText && !aside && !joined) {
      if (/[;&|(\n]/.test(shell.replace(/&>>?|>>?&|<&|>\|/g, ""))) {
        starts = true;
        args = NOTHING;
        own = undefined;
      }
      if (starts && OPENS.test(text)) {
        groups.push(from);
        from = beganIn(folder);
      }
      if (starts && CLOSES.test(text)) from = groups.pop() ?? from;
      const redirect = /[<>]+[&|]?(?=\s*$)/.exec(shell)?.[0];
      if (redirect !== undefined || (/^\d+$/.test(word) && /[<>]/.test(command[end] ?? ""))) {
        if (redirect === "<<") heredoc = text.replace(/^-/, "");
        if (redirect === "<" && args.waits()) reading = { role: "script" };
      } else if (index < guarded) {
        // cmd.exe reads its condition's words, and runs none.
      } else if (/^if$/i.test(text) && (starts || args.starts())) {
        guarded = index + (CMD_CONDITION.exec(command.slice(index))?.[0].length ?? 0);
      } else if (starts || (loop && /^do$/i.test(text))) {
        starts = SHELL_WORD.test(text);
        if (!starts) {
          begins = true;
          reading = { role: "program" };
          args = argumentReader(text);
          loop = /^for$/i.test(text);
        }
      } else {
        reading = args.read(text, word);
        const code = isCode(reading.role) ? reading.role : reading.maybe;
        if (code && code !== "other") {
          const { text: line = text } = reading;
          let known: boolean | undefined;
          const waits = () => {
            known ??= codeWaits(line, code, left);
            return known;
          };
          args = { ...args, waits };
        }
        if (moves && !/^(?:-[A-Za-z@]+|--|\/d)$/i.test(text)) {
          folder = code ? undefined : folderAfter(folder, text);
          moves = false;
        }
        if (reading.folder !== undefined)
          own = { folder: folderAfter(own ? own.folder : folder, reading.folder) };
      }
      if (reading.role === "program") {
        // The `cd` of a process that another program starts, as in `sudo cd /opt`, moves that process alone.
        const inside: boolean = begins || within;
        if (inside) begin(text);
        within = inside && /^@?(?:call|command|eval)$/i.test(text);
      }
    }
    const here = own ? own.folder : folder;
    const { role, mayRun } = reading;
    const script = role === "script" && !reading.data && !reading.packaged;
    const program = role === "program" || script ? role : undefined;
    yield {
      ...reading,
      word,
      index,
      text: reading.text ?? text,
      whole: reading.text === undefined,
      plain,
      starts: begins,
      runs: here === OUTSIDE ? undefined : program,
      mayRun: here === OUTSIDE ? undefined : mayRun === "$" ? given : mayRun,
      folder: here,
      waits: args.waits,
    };
  }
}

/**
 * Every word as the words after it leave it: no `mayRun` that they settle, and
 * no text for code that goes on with them.
 */
const settled = <Word extends Reading & { text: string }>(words: Iterable<Word>): Word[] =>
  [...words].map((each) => {
    if (each.mayRunIf?.() === false) return { ...each, mayRun: undefined };
    return each.ends?.() === false ? { ...each, text: "" } : each;
  });

/** Whether a program that code starts runs what it reads from standard input, or may, where no more is read. */
function codeWaits(line: string, code: InlineCode, left: Left): boolean {
  if (left.lines <= 0) return true;
  left.lines -= 1;
  return settled(lineWords(joinedLines(line), code === "shell", left)).some((each) => each.waits());
}

/**
 * Whether the line runs a word from the working copy, unless a kept copy
 * runs in its place. One that starts with a variable is what that variable
 * holds, but for the two that cmd.exe reads as the working copy.
 */
function runsWorkingCopy(
  { text, plain, role, runs }: LineWord,
  platform: NodeJS.Platform = hostPlatform(),
): boolean {
  if (fromProject(text, isCode(role) ? role : plain, platform)) return true;
  if (!runs) return false;
  if (platform === "win32" && fromProjectOnWindows(inShWords(text, platform), true)) return true;
  if (/^%(?!(?:CLAUDE_PROJECT_DIR|CD)%)[^%]+%/i.test(text)) return false;
  return (runs === "script" || text.includes("/")) && isRelative(text, platform);
}

/** PowerShell's own names for the folder a hook runs in, the project's. */
const POWERSHELL_PROJECT = /^\$(?:\{?env:CLAUDE_PROJECT_DIR\b|\{?pwd\b)/i;

/** Whether a program or script inline code runs is a file from the project's folder. */
function codeRunsFile(
  { text, runs }: LineWord,
  code: InlineCode,
  platform: NodeJS.Platform,
): boolean {
  if (!runs) return false;
  // sh reads a shell's code on Windows too.
  if (code === "shell")
    return (
      namesProject(text, platform) ||
      ((runs === "script" || text.includes("/")) && isRelative(text, platform))
    );
  const named = inShWords(text, "win32");
  if (namesProject(named, "win32") || POWERSHELL_PROJECT.test(text)) return true;
  if (/^[~$]/.test(text) || (/^%/.test(text) && hostPlatform() !== "win32")) return false;
  return fromProjectOnWindows(named, true) || (runs === "script" && isRelative(named, "win32"));
}

/**
 * Whether code a program is given inline runs a file from the project's
 * folder: `first` when its first command does, and `later` when a later one
 * would, which a `cd` before it may have moved, or when nothing in the code
 * says whether it does, as where an argument after it names what runs (`$1`)
 * or the code holds too much more code to read.
 */
function codeRuns(
  line: string,
  code: InlineCode | undefined,
  platform: NodeJS.Platform,
  left = linesLeft(),
): "first" | "later" | undefined {
  if (code === undefined || code === "other" || line === "") return undefined;
  if (left.lines <= 0) return "later";
  left.lines -= 1;
  let commands = 0;
  let later = false;
  for (const each of settled(lineWords(joinedLines(line), code === "shell", left))) {
    if (each.starts) commands += 1;
    const own = isCode(each.role) ? each.role : undefined;
    // A full path in code is not looked up, so nothing says whether it is a line.
    const inner = codeRuns(each.text, own ?? each.orLine ?? each.maybe, platform, left);
    const runs = (own && inner === "first") || codeRunsFile(each, code, platform);
    if (runs && commands <= 1) return "first";
    const given = each.runs && /^\$\{?[\d@*]/.test(each.text);
    later ||= runs || Boolean(given) || (each.mayRun ?? inner) !== undefined;
  }
  return later ? "later" : undefined;
}

/**
 * A word as cmd.exe reads it on this computer: a full path that holds a space
 * is a file where that file is, and else a line.
 */
async function lookedUp<Word extends Reading & { text: string }>(each: Word): Promise<Word> {
  if (!each.orLine) return each;
  if (await cmdFindsPath(each.text)) return { ...each, maybe: undefined };
  return each.maybe ? each : { ...each, role: each.orLine };
}

/** The program that may run a file from the working copy which neither a kept copy nor Not run covers. */
function mayRunOf(
  { role, maybe, text, by, mayRun }: Reading & { text: string },
  platform: NodeJS.Platform,
): string | undefined {
  if (mayRun !== undefined) return mayRun;
  const runs = codeRuns(text, isCode(role) ? role : maybe, platform);
  return runs === "later" || (maybe && runs) ? by : undefined;
}

/** The first file under `top` of those a program runs when they are there, by its path from it. */
async function presentFile(
  { runsIfThere = [], folder }: Pick<LineWord, "runsIfThere" | "folder">,
  top: string | undefined,
): Promise<string | undefined> {
  if (top === undefined || folder === undefined || folder === OUTSIDE) return undefined;
  for (const path of runsIfThere)
    if (await fileThere(join(top, folder, path))) return posix.join(folder, path);
  return undefined;
}

/**
 * What a hook runs from `top`, the working copy it runs in or its project's
 * own folder, because of the files this computer holds: a file there that a
 * program looks for, as `python3 -m guard` does `guard.py`, or a full path
 * that is a line because no such file is. No copy of one is kept.
 */
export async function fileRunThere(
  hook: {
    parts: readonly HookPart[];
    args?: readonly HookPart[] | undefined;
    files: readonly { name: string }[];
  },
  top: string | undefined,
): Promise<string | undefined> {
  // Only the name of a kept file says what the words after it are.
  const at = (index: number) => `/${inOneWord(hook.files[index]?.name ?? "")}`;
  const words = hook.args
    ? execTexts([...hook.parts, ...hook.args], at)
    : lineWords(joinedLines(runLine(hook.parts, at) ?? ""));
  for (const word of settled<Reading & { text: string; folder: Folder }>(words)) {
    const file = await presentFile(word, top);
    if (file !== undefined) return file;
    const { orLine, role, text } = await lookedUp(word);
    if (orLine && role === orLine && codeRuns(text, role, hostPlatform()) === "first") return text;
  }
  return undefined;
}

/**
 * A word's text with its quotes taken off and the two folders' names
 * expanded; undefined when it expands anything else, is a name with no
 * folder that is not a script the line runs, or is relative where the line
 * has left the top of the working copy.
 */
function wordPath({ text, runs, folder }: LineWord, places: HookPlaces): string | undefined {
  const project = places.project;
  const expanded = inShWords(text)
    .replace(/^~(?=\/|$)/, places.home)
    .replace(/\$\{HOME\}|\$HOME\b/g, places.home)
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, project ?? "\u0000");
  if (expanded.includes("\u0000") || expanded.includes("$")) return undefined;
  if (runs !== "script" && !expanded.includes("/") && !expanded.includes(sep)) return undefined;
  if (expanded.startsWith("-")) return undefined;
  if (isAbsolute(expanded)) return resolve(expanded);
  return project && folder === TOP ? resolve(project, expanded) : undefined;
}

/** A path as a disk that ignores the case and form of letters reads it, or wider: ß reads as SS. */
const folded = (path: string) => path.normalize("NFC").toUpperCase();

/** Whether two paths lead to one folder, as the disk itself numbers its folders. */
async function sameFolder(path: string, other: string): Promise<boolean> {
  try {
    // Whole numbers: a Windows folder's is past what a plain number holds exactly.
    const [one, two] = await Promise.all([
      stat(path, { bigint: true }),
      stat(other, { bigint: true }),
    ]);
    return one.dev === two.dev && one.ino === two.ino;
  } catch {
    return false;
  }
}

/**
 * Whether `path` is under `folder`, in whatever letter case it names it.
 * The disk says whether two spellings are one folder: a Mac's or a Windows
 * PC's can tell letter case apart, for one drive or one folder alone.
 */
async function under(path: string, folder: string): Promise<boolean> {
  if (path === folder || path.startsWith(`${folder}${sep}`)) return true;
  const named = path.split(sep).slice(0, folder.split(sep).length).join(sep);
  return folded(named) === folded(folder) && (await sameFolder(named, folder));
}

/** A file a command names; a program's bytes are not held, since no copy of it is kept. */
export type NamedHookFile = HookFile & { data?: Buffer };

async function readNamed(path: string): Promise<NamedHookFile | "large" | undefined> {
  try {
    const found = await stat(path);
    if (!found.isFile()) return undefined;
    const exec = (found.mode & 0o111) !== 0;
    if (await needsItsFolder(path))
      return { path, sha256: await digestFile(path), size: found.size, exec, program: true };
    if (found.size > HOOK_FILE_MAX_BYTES) return "large";
    const data = await readFile(path);
    return { path, sha256: sha256(data), size: data.length, exec, data };
  } catch {
    return undefined;
  }
}

/** What a hook's command names, each file read now. */
type NamedFiles = {
  files: NamedHookFile[];
  large: boolean;
  /** A word names a file from the project's folder that has no kept copy, so it would run from the working copy. */
  unkept: boolean;
  /** The first program that may run files from the working copy, where nothing in the command says which. */
  mayRun?: string;
};

/**
 * Where the regular file at `path` sits in `files`, read into it once;
 * `large` for one too large to keep, and undefined when there is none under
 * the home folder or the project's folder.
 */
async function fileAt(
  path: string | undefined,
  files: NamedHookFile[],
  places: HookPlaces,
): Promise<number | "large" | undefined> {
  const inside =
    path !== undefined &&
    ((await under(path, places.home)) ||
      (places.project !== undefined && (await under(path, places.project))));
  if (!inside) return undefined;
  const index = files.findIndex((file) => file.path === path);
  if (index >= 0) return index;
  const read = await readNamed(path);
  return read === undefined || read === "large" ? read : files.push(read) - 1;
}

/** Where the quotes of a program that cmd.exe's `/c` is given open, in a word that may hold `/c` too. */
const QUOTED_PROGRAM = /^(?:\/[a-z](?::\w+)?)*(?=")/i;

/** The files a command names and its parts, each file read now. */
export async function hookCommandFiles(
  command: string,
  places: HookPlaces,
): Promise<NamedFiles & { parts: HookPart[] }> {
  const files: NamedHookFile[] = [];
  const parts: HookPart[] = [];
  let large = false;
  let unkept = false;
  let mayRun: string | undefined;
  let at = 0;
  /** What has to stand before a program in quotes, once a copy's path with quotes of its own comes after it. */
  let leads: { place: number; lead: string }[] = [];
  for (const said of settled(lineWords(joinedLines(command)))) {
    const { word, index: start } = said;
    if (said.starts) leads = [];
    if ((await presentFile(said, places.project)) !== undefined) unkept = true;
    const named = said.whole && !isCode(said.role) && !(said.reread && runsWorkingCopy(said));
    const index = named ? await fileAt(wordPath(said, places), files, places) : undefined;
    const each = typeof index === "number" ? said : await lookedUp(said);
    // A file with a kept copy is not one the program finds in the working copy.
    if (each.role || typeof index !== "number") mayRun ??= mayRunOf(each, hostPlatform());
    if (index === "large") large = true;
    const quotes = typeof index === "number" ? 0 : QUOTED_PROGRAM.exec(word)?.[0].length;
    if (each.lead && quotes !== undefined) leads.push({ place: start + quotes, lead: each.lead });
    if (index === undefined || index === "large") {
      if (runsWorkingCopy(each)) unkept = true;
      continue;
    }
    let before = "";
    for (const { place, lead } of leads) {
      before += command.slice(at, place) + lead;
      at = place;
    }
    leads = [];
    before += command.slice(at, start);
    if (before) parts.push(before);
    parts.push({ file: index });
    at = start + word.length;
  }
  if (at < command.length) parts.push(command.slice(at));
  return { files, parts, large, unkept, ...(mayRun ? { mayRun } : {}) };
}

/**
 * `text` with `${CLAUDE_PROJECT_DIR}` replaced by `folder`: the one thing
 * Claude Code replaces in an exec-form hook, where `$CLAUDE_PROJECT_DIR`,
 * `$HOME` and `~` reach the program as they are.
 */
export const withProject = (text: string, folder: string) =>
  text.replace(/\$\{CLAUDE_PROJECT_DIR\}/g, () => folder);

type ExecWord = Reading & {
  /** The argument as written. */
  whole: string;
  /** What `role` is for: the argument, or the part of it the program runs. */
  text: string;
  folder: Folder;
};

/**
 * Each text of Claude Code's exec form, a program with its arguments
 * (docs/hooks.md, "A hook with args"), with what the program does with it.
 * Nothing is a shell's here: each text is one word as it stands, quotes, `~`
 * and `$HOME` included.
 */
function* execWords(command: string, args: readonly string[]): Generator<ExecWord> {
  yield { whole: command, text: command, role: "program", folder: TOP };
  const reader = argumentReader(command);
  let folder: Folder = TOP;
  for (const whole of args) {
    const reading = reader.read(whole);
    const to = reading.folder;
    if (to !== undefined) {
      // A full path leads outside after a program that starts another. An interpreter, which
      // still waits for its script when its own option names one, is not followed there.
      const leaves = absoluteOn(to, hostPlatform()) && !reader.waits();
      const after = folderAfter(folder, to);
      folder = after === OUTSIDE && folder !== OUTSIDE && !leaves ? undefined : after;
    }
    const mayRun = folder === OUTSIDE ? undefined : reading.mayRun;
    yield { ...reading, whole, text: reading.text ?? whole, mayRun, folder };
  }
}

/** `execWords` of an approved hook, each file it keeps at the path `at` gives. */
function execTexts(
  parts: readonly HookPart[],
  at: (index: number) => string | undefined,
): Generator<ExecWord> {
  const [command = "", ...args] = parts.map((part) =>
    typeof part === "string" ? part : (at(part.file) ?? ""),
  );
  return execWords(command, args);
}

/** Whether a program is named by a path, not looked up by its name; Windows reads `C:guard.exe` as one. */
const byPath = (text: string, platform: NodeJS.Platform) =>
  text.includes("/") || (platform === "win32" && /\\|^[A-Za-z]:/.test(text));

/**
 * Whether the working copy decides what a text of an exec-form hook runs or
 * names, unless a kept copy takes its place. The program, by a path, and the
 * script a shell or interpreter runs, by any name, are what runs.
 */
function execFromProject(
  { text, role, data, folder }: ExecWord,
  platform: NodeJS.Platform,
): boolean {
  if (isCode(role)) return codeRuns(text, role, platform) === "first";
  if (role === "module") return false;
  const runs = (role === "script" && !data) || (role === "program" && byPath(text, platform));
  const here = folder !== OUTSIDE && !absoluteOn(text, platform);
  return (runs && here) || namesProject(text, platform);
}

/**
 * The files an exec-form hook names, each with the place of its kept copy.
 * Code given inline is no path: it stays as written.
 */
export async function hookArgsFiles(
  command: string,
  args: readonly string[],
  places: HookPlaces,
): Promise<NamedFiles & { parts: HookPart[]; args: HookArg[] }> {
  const platform = hostPlatform();
  const files: NamedHookFile[] = [];
  const kept: HookArg[] = [];
  let large = false;
  let unkept = false;
  let mayRun: string | undefined;
  for (const said of settled(execWords(command, args))) {
    const { whole, text, role, folder } = said;
    if ((await presentFile(said, places.project)) !== undefined) unkept = true;
    const placed = withProject(text, places.project ?? "\u0000");
    // A path that needs more around it than itself cannot stand here: an argument is the path alone.
    const holds =
      whole === text && !((said.reread || said.lead) && execFromProject(said, platform));
    const names =
      holds && !isCode(role) && ((role === "script" && !said.data) || byPath(text, platform));
    const path =
      !names || placed.includes("\u0000")
        ? undefined
        : isAbsolute(placed)
          ? resolve(placed)
          : places.project && folder === TOP
            ? resolve(places.project, placed)
            : undefined;
    const file = await fileAt(path, files, places);
    const each = typeof file === "number" ? said : await lookedUp(said);
    if (each.role || typeof file !== "number") mayRun ??= mayRunOf(each, platform);
    if (file === "large") large = true;
    if (typeof file !== "number" && execFromProject(each, platform)) unkept = true;
    kept.push({ text: whole, ...(typeof file === "number" ? { file } : {}) });
  }
  const [program, ...rest] = kept;
  return {
    files,
    parts: [program?.file === undefined ? command : { file: program.file }],
    args: rest,
    large,
    unkept,
    ...(mayRun ? { mayRun } : {}),
  };
}

/** A hook's arguments as they run: each kept file by its place, any other as its text. */
export const argParts = (args: readonly HookArg[]): HookPart[] =>
  args.map(({ text, file }) => (file === undefined ? text : { file }));

/**
 * The first text of an exec-form hook that `platform` would read from the
 * working copy, each file it keeps standing at the path `at` gives, or that
 * names a file in the project's folder.
 */
function execWorkingCopyWord(
  parts: readonly HookPart[],
  at: (index: number) => string | undefined,
  platform: NodeJS.Platform,
): string | undefined {
  for (const each of settled(execTexts(parts, at)))
    if (execFromProject(each, platform)) return each.text;
  return undefined;
}

/**
 * Why an organization's hook command cannot run as written, or undefined
 * when it can (docs/hooks.md, "An organization's hooks"): each program the
 * line runs, and each script a shell or interpreter it names runs, must be
 * an absolute path the administrator installed, and no word may name a
 * file from the project's folder, since the crewmate's working copy would
 * decide what runs.
 */
export function organizationCommandProblem(
  command: string,
): "not-absolute" | "working-copy" | undefined {
  const absolute = (word: string) => {
    const text = unquoted(word);
    return posix.isAbsolute(text) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(text);
  };
  let any = false;
  for (const { word, plain } of lineWords(command)) {
    any = true;
    if (fromProject(unquoted(word), plain)) return "working-copy";
    if ((plain === "program" || plain === "script") && !absolute(word)) return "not-absolute";
  }
  return any ? undefined : "not-absolute";
}

/** A kept file's path or name as a hook is read again: a copy runs whole, and no space makes a line of it. */
const inOneWord = (path: string) => path.replace(/\s/g, "_");

/**
 * The first word of a hook's line, or of a hook with `args`, that a Windows
 * computer would read from the crewmate's working copy, its kept copies set
 * aside. A hook has one when it was kept on a Mac or Linux computer, where
 * `\` parts no folders, or by a version that did not read the word as a path.
 */
export function windowsWorkingCopyWord(hook: {
  parts: readonly HookPart[];
  args?: readonly HookPart[] | undefined;
  files: readonly { name: string }[];
  organization?: true | undefined;
}): string | undefined {
  const copy = (index: number) => win32.join("C:\\", inOneWord(hook.files[index]?.name ?? ""));
  if (hook.args) return execWorkingCopyWord([...hook.parts, ...hook.args], copy, "win32");
  for (const each of settled(lineWords(runLine(hook.parts, copy, "win32") ?? "", false))) {
    const { word, text, plain, role } = each;
    const organizations = isCode(role) || role === "module" ? role : plain;
    if (
      hook.organization
        ? fromProject(unquoted(word), organizations, "win32")
        : runsWorkingCopy(each, "win32")
    )
      return text;
  }
  return undefined;
}

/** A path as one shell word, in single quotes. */
export function shellWord(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === "win32") return `"${path.replace(/"/g, '""')}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line that runs, each file part naming what runs in its place
 * (`copy` gives a file index's path: its kept copy, or a program's own
 * path), or undefined when a copy is missing.
 */
export function runLine(
  parts: readonly HookPart[],
  copy: (index: number) => string | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): string | undefined {
  let line = "";
  for (const part of parts) {
    if (typeof part === "string") {
      line += part;
      continue;
    }
    const path = copy(part.file);
    if (!path) return undefined;
    line += shellWord(path, platform);
  }
  return line;
}

/** Where a kept copy sits under a folder of copies: its fingerprint, then its own name. */
export function keptCopyPath(root: string, file: { sha256: string; name: string }): string {
  return join(root, file.sha256, file.name);
}

/**
 * What an approved hook still runs from the working copy, each file it keeps
 * set aside: only one approved while Infinitary did not read that word as
 * what runs.
 */
export function unkeptScript(hook: {
  parts: readonly HookPart[];
  args?: readonly HookArg[] | undefined;
  files: readonly Pick<HookFile, "path">[];
}): string | undefined {
  const at = (index: number) => {
    const path = hook.files[index]?.path;
    return path === undefined ? undefined : inOneWord(path);
  };
  if (hook.args)
    return execWorkingCopyWord([...hook.parts, ...argParts(hook.args)], at, hostPlatform());
  for (const each of settled(lineWords(joinedLines(runLine(hook.parts, at) ?? ""))))
    if (runsWorkingCopy(each)) return each.text;
  return undefined;
}
