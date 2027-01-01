import { win32 } from "node:path";

/**
 * What each program a hook starts does with its arguments (docs/hooks.md,
 * "Kept copies"): the script it runs, code it is given inline, or another
 * program it starts, whose own arguments follow. A command line and Claude
 * Code's exec form are both read with it (`hookCommand.ts`).
 */

/**
 * Code a program is given inline: a shell's is a command line of its own, as
 * is cmd.exe's or PowerShell's, whose paths take either slash; another
 * program's is not.
 */
export type InlineCode = "shell" | "windows" | "other";

/** What a program does with one of its arguments; a module is Python's, looked up by its name. */
export type RunsAs = "program" | "script" | "module" | InlineCode;

export const isCode = (role: RunsAs | undefined): role is InlineCode =>
  role === "shell" || role === "windows" || role === "other";

export type Reading = {
  role?: RunsAs | undefined;
  /** Code that a program the tables here do not hold may run, here or somewhere else. */
  maybe?: InlineCode | undefined;
  /** The program is a full path that holds a space, which cmd.exe reads as code of this kind where no such file is. */
  orLine?: InlineCode | undefined;
  /** False once a later argument went on with this code: that argument's reading holds all of it. */
  ends?: (() => boolean) | undefined;
  /** What the role is for, when that is only a part of the argument, as in `-mjson.tool`. */
  text?: string | undefined;
  /** The folder an option has the program run in. */
  folder?: string;
  /** An argument of a program read from standard input, as after `python3 -`: no file it runs. */
  data?: true;
  /**
   * A name that bun looks up as a package's script before it looks for a file:
   * `lint` in `bun lint`. A line's is taken as the script, and a hook with args' as the file.
   */
  packaged?: true;
  /** What has to stand before a quoted path here for the program to read it whole. */
  lead?: "@ ";
  /** The program reads its arguments as a line once more, so a quoted path does not reach it whole. */
  reread?: true;
  /** The program the code is given to, as the hook's row shows it. */
  by?: string;
  /**
   * A program that may run files from the folder it is in, where nothing in
   * the line says which: its name, as the hook's row shows it.
   */
  mayRun?: string;
  /** `mayRun` holds only where this does once the program's arguments are all read. */
  mayRunIf?: () => boolean;
  /** Files that run when that folder holds one of them, by their paths from it. */
  runsIfThere?: string[];
};

export type ArgumentReader = {
  /** What the program does with its next argument; `word` is that argument with its quotes. */
  read: (text: string, word?: string) => Reading;
  /** No argument so far was the program's script or its code. */
  waits: () => boolean;
  /** The program starts another, which no argument so far has named. */
  starts: () => boolean;
};

/** Reads no argument as anything the program runs. */
export const NOTHING: ArgumentReader = {
  read: () => ({}),
  waits: () => false,
  starts: () => false,
};

/** The shells that take an option's name only from the next word; zsh takes `-oerrexit` too. */
const PLAIN_SHELLS = ["sh", "bash", "dash"];
const SHELLS = [...PLAIN_SHELLS, "zsh"];

/**
 * bash's long options that hold an o or a c. It takes each with one dash too,
 * where those letters are not its `-o` and `-c`.
 */
const NOT_BASH_LONG =
  "(?!-(?:login|noediting|noprofile|norc|posix|protected|rcfile|restricted|verbose|version|wordexp)$)";

/** Each program's short options that take no value, which may stand before one that does, as in `-ne`. */
const FLAGS = {
  python: "-[bBdEiIOPqRsStuvx]*",
  ruby: "-[acdlnpsSUvwWy0-9]*",
  perl: "-[acdfglnpsStTuUvwWX0-9]*",
  uv: "-[mnqsUv]*",
  xargs: "-[0oprtx]*",
  sudo: "-[AbBEHiknNPSs]*",
};

// node reads its code from the next word even after `--print=1`.
const NODE_CODE = /^(?:-e|-p|-pe|--print(?:=.*)?|--eval(?:=(.*))?)$/s;
const PYTHON_CODE = new RegExp(`^${FLAGS.python}[cm](.*)$`, "s");

/**
 * Programs whose first argument that is not an option is the script they
 * run, each with its options that give it code inline or a module instead:
 * in the same word, which the group holds, or else in the next. An option
 * with a value attached, such as `ruby -rset`, holds no other option's letter.
 */
const RUNS_SCRIPT = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^${NOT_BASH_LONG}-[A-Za-z]*c[A-Za-z]*$`),
  ]),
  ["zsh", /^-[A-Za-np-z]*c[A-Za-z]*$/],
  // A shell's own words for running a script within itself, which take no code.
  [".", /(?!)/],
  ["source", /(?!)/],
  ["node", NODE_CODE],
  ["tsx", NODE_CODE],
  ["bun", /^(?:-[ep]|--(?:eval|print)(?:=|$))(.*)$/s],
  ["python", PYTHON_CODE],
  ["python3", PYTHON_CODE],
  ["ruby", new RegExp(`^${FLAGS.ruby}e(.*)$`, "s")],
  ["perl", new RegExp(`^${FLAGS.perl}[eE](.*)$`, "s")],
]);

/** The `RUNS_SCRIPT` programs whose arguments an organization's hook is read by (`plainReader`). */
const PLAIN = [...SHELLS, "node", "bun", "python", "python3", "ruby", "perl"];

const PYTHON_MODULE = new RegExp(`^${FLAGS.python}m(.*)$`, "s");
/** Python's options that leave the folder it runs in out of where it looks for a module. */
const PYTHON_ALONE = /^-[bBdEiOqRsStuvx]*[IP]/;

/** The programs that start another, named by an argument, with the rest as that program's own. */
const LAUNCHERS = new Set([
  ...["env", "nohup", "nice", "time", "timeout", "sudo", "xargs", "uv"],
  ...["exec", "command"],
  // cmd.exe's own.
  ...["call", "start"],
]);

/**
 * What stands in a shell's line before a command's program and is no program:
 * a variable it sets, or a shell's own word, which cmd.exe takes in any case,
 * as it does the `@` that hides its echo.
 */
export const SHELL_WORD = /^(?:[A-Za-z_]\w*=.*|[!@]|\{|if|then|elif|else|while|until|do)$/is;

/** Matches one of these alone. */
const oneOf = (words: string) => new RegExp(`^(?:${words.trim().split(/\s+/).join("|")})$`);

/** Programs, and a shell's own words, that read or change the files they are given and never run one. */
// i18n-exempt: names of programs, never shown
const ONLY_READS = oneOf(`
  \\[\\[? awk basename cat cd chdir chmod cmp copy cp curl cut date del diff dir dirname echo egrep exit
  export false fgrep file findstr git grep head jq ls mkdir move mv popd printf pushd pwd read readlink
  realpath rem return rg rm sed set shift sleep sort stat tail tee test touch tr true type uniq
  unset wc where which yq
  case done esac fi for function select \\}
`);

/** The options that have an `ONLY_READS` program run a file, which follows in the same word or the next. */
const RUNS_FILE = new Map<string, RegExp>([
  ["awk", /^(?:-[Efi]|--(?:exec|file|include)(?:=|$))(.*)$/s],
  ["jq", /^(?:-[A-Za-z]*f|--from-file)()$/],
  ["sed", /^(?:-[Enrsuz]*f|--file(?:=|$))(.*)$/s],
]);

/** A name that ends as a script's does. */
const SCRIPT_NAME =
  /^[^\s*?|<>"'{}]+\.(?:bash|bat|cjs|cmd|cts|exs|fish|go|jar|jsx?|ksh|lua|mjs|mts|nu|php|pl|ps1|pyw?|r|rb|scpt|sh|swift|tsx?|vbs|wsf|zsh)$/i;

/** A path from the folder a program runs in, not from a root, the home folder or a variable. */
const fromHere = (text: string) => !/^(?:[~$%/\\]|[A-Za-z]:)/.test(text);

/**
 * A program's name as the tables here hold it: its file name, a Windows
 * path's too, without `.exe` or the `@` that hides cmd.exe's echo. A Mac's and
 * Windows' disks take a name in any case, and on Linux no other program has
 * one of these names in another case.
 */
const programName = (program: string) =>
  win32
    .basename(program)
    .replace(/^@/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();

/** The entry of a program under its other names: a version's (`python3.12`), Debian's `nodejs`, Windows' `py`, Homebrew's `gtimeout` and each awk's own. */
function otherName(name: string): string {
  if (name === "nodejs") return "node";
  if (/^(?:gtimeout|gsed)$/.test(name)) return name.slice(1);
  if (/^[gmn]awk$/.test(name)) return "awk";
  if (name === "%comspec%") return "cmd";
  return name === "py" ? "python" : name.replace(/[\d.]+$/, "");
}

function knownName(program: string): string {
  const called = programName(program);
  return RUNS_SCRIPT.has(called) ? called : otherName(called);
}

/** Whether a program's argument names another one that the tables here hold; `.` and `source` are a shell's own words, and no program's. */
function isKnown(program: string): boolean {
  const name = knownName(program);
  if (name === "." || name === "source") return false;
  return RUNS_SCRIPT.has(name) || LAUNCHERS.has(name) || /^(?:cmd|powershell|pwsh)$/.test(name);
}

const PYTHON_VALUE = new RegExp(`^(?:${FLAGS.python}[WX]|--check-hash-based-pycs)$`);

// i18n-exempt: node's own options, never shown
const NODE_VALUES = `
  -r -C --(?:experimental-)?loader --allow-fs-(?:read|write) --build-snapshot-config
  --conditions --(?:cpu|heap)-prof-(?:dir|interval|name) --debug-port --diagnostic-dir
  --disable-(?:proto|warning) --dns-result-order --env-file(?:-if-exists)?
  --experimental-(?:config-file|sea-config|test-isolation) --heapsnapshot-near-heap-limit
  --(?:heapsnapshot|report|watch-kill)-signal --icu-data-dir --import --input-type
  --inspect-(?:port|publish-uid) --localstorage-file --max-http-header-size
  --max-old-space-size-percentage --network-family-autoselection-attempt-timeout
  --openssl-config --redirect-warnings --report-(?:dir|directory|filename) --require --run
  --secure-heap(?:-min)? --snapshot-blob --test-(?:concurrency|global-setup|isolation)
  --test-coverage-(?:branches|exclude|functions|include|lines) --test-(?:name|skip)-pattern
  --test-reporter(?:-destination)? --test-(?:rerun-failures|shard|timeout) --title
  --tls-(?:cipher-list|keylog) --trace-event-(?:categories|file-pattern)
  --trace-require-module --unhandled-rejections --use-largepages --v8-pool-size --watch-path
`;

/**
 * The options, of `RUNS_SCRIPT`'s programs and of those that start another
 * (`LAUNCHERS`), whose value is the next argument, so that value is not the
 * script, as each program's own help and a run of it say. One missing here
 * makes its value read as the script: the hook is then listed as Not run,
 * unless that value is a full path or a kept file, when the script after it
 * goes unchecked. One missing from a program that starts another makes its
 * value read as that program. bun's `--config` is not one: its value counts
 * only after `=`.
 */
const OPTION_VALUE = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^(?:${NOT_BASH_LONG}[-+][A-Za-z]*[oO][A-Za-z]*|--?rcfile|--?init-file)$`),
  ]),
  ["zsh", /^(?:[-+][A-Za-np-z]*o|--emulate)$/],
  ["node", oneOf(NODE_VALUES)],
  ["tsx", oneOf(`${NODE_VALUES} --tsconfig`)],
  [
    "bun",
    // i18n-exempt: bun's own options, never shown
    oneOf(`
      -r -d -l -F --preload --require --import --conditions --console-depth --cron-(?:period|title)
      --(?:cpu|heap)-prof-(?:dir|interval|name) --cwd --define --dns-result-order --drop
      --elide-lines --env-file --extension-order --feature --fetch-preconnect --filter --install
      --jsx-(?:factory|fragment|import-source|runtime) --loader --main-fields
      --max-http-header-size --port --shell --title --tsconfig-override --unhandled-rejections
      --user-agent
    `),
  ],
  ["python", PYTHON_VALUE],
  ["python3", PYTHON_VALUE],
  [
    "ruby",
    new RegExp(
      `^(?:${FLAGS.ruby}[rICEX]|--(?:(?:external-|internal-)?encoding|enable|disable|dump))$`,
    ),
  ],
  ["perl", new RegExp(`^${FLAGS.perl}I$`)],
  ["env", /^(?:-[A-Za-z0]*[uP]|--unset)$/],
  ["nice", /^(?:-n|--adjustment)$/],
  ["exec", /^-[cl]*a$/],
  ["time", /^(?:-[A-Za-z]*[fo]|--format|--output)$/],
  ["timeout", /^(?:-[fpv]*[ks]|--kill-after|--signal)$/],
  [
    "sudo",
    new RegExp(
      `^(?:${FLAGS.sudo}[CghpRrtTUu]|--(?:chroot|close-from|command-timeout|group|host|other-user|prompt|role|type|user))$`,
    ),
  ],
  // -J, -R and -S are a Mac's, -a and -d Linux's.
  [
    "xargs",
    new RegExp(
      `^(?:${FLAGS.xargs}[adEIJLnPRSs]|--(?:arg-file|delimiter|max-args|max-chars|max-procs|process-slot-var))$`,
    ),
  ],
  [
    "uv",
    // i18n-exempt: uv's own options, never shown
    oneOf(`
      ${FLAGS.uv}[CfiPpw] --allow-insecure-host --cache-dir --color --config-file --config-setting
      --config-settings-package --default-index --env-file --exclude-newer --exclude-newer-package
      --extra --extra-index-url --find-links --fork-strategy --group --index --index-strategy
      --index-url --keyring-provider --link-mode --no-(?:binary|build|build-isolation|sources)-package
      --no-extra --no-group --only-group --package --prerelease --project --python --python-platform
      --refresh-package --reinstall-package --resolution --upgrade-package
      --with(?:-editable|-requirements)?
    `),
  ],
  ["start", /^\/(?:affinity|machine|node)$/i],
]);

/** The options that run a program in another folder, which follows in the same word or the next. */
const OPTION_FOLDER = new Map<string, RegExp>([
  ["bun", /^--cwd(?:=|$)(.*)$/s],
  ["ruby", new RegExp(`^${FLAGS.ruby}[CX](.*)$`, "s")],
  ["env", /^(?:-C|--chdir(?:=|$))(.*)$/s],
  ["sudo", new RegExp(`^(?:${FLAGS.sudo}D|--chdir(?:=|$))(.*)$`, "s")],
  ["uv", /^--directory(?:=|$)(.*)$/s],
  ["start", /^\/d(.*)$/is],
]);

/** The options of `xargs` that name the sign its input takes the place of, in the same word or the next, else `{}`. */
const XARGS_SIGN = new RegExp(`^(?:${FLAGS.xargs}[IJi]|--replace(?:=|$))(.*)$`, "s");

/** The option of `env` that holds a line of arguments, in the same word or the next. */
const ENV_LINE = /^(?:-[0iv]*S|--split-string(?:=|$))(.*)$/s;

/** The option that has a shell read its script from standard input, alone or within a cluster. */
const SHELL_INPUT = new RegExp(`^${NOT_BASH_LONG}-[A-Za-z]*s[A-Za-z]*$`);
const ZSH_INPUT = /^-[A-Za-np-z]*s[A-Za-z]*$/;

/** An option that has `name` read its program from standard input, so a word after it is that program's argument. */
function readsInput(name: string, option: string): boolean {
  if (!SHELLS.includes(name)) return option === "-";
  return (name === "zsh" ? ZSH_INPUT : SHELL_INPUT).test(option);
}

/**
 * What an option of `name` leaves for the word after it: a value, the
 * folder the program runs in, or nothing; `folder` is one it names itself.
 */
function optionTakes(
  name: string,
  option: string,
): { folder?: string; next: "" | "value" | "folder" } {
  const folder = OPTION_FOLDER.get(name)?.exec(option)?.[1];
  if (folder) return { folder, next: "" };
  if (folder === "") return { next: "folder" };
  return { next: OPTION_VALUE.get(name)?.test(option) ? "value" : "" };
}

/** A Python module, which the folder Python runs in comes first for. */
const moduleReading = (module: string, label: string): Reading => ({
  role: "module",
  mayRun: `${label} -m`,
  runsIfThere: [`${module.replaceAll(".", "/")}.py`, `${module.replaceAll(".", "/")}/__main__.py`],
});

/**
 * Reads the arguments of a `RUNS_SCRIPT` program in their order. Only a shell
 * takes more options between `-c` and its code; `node -p` before another
 * option runs a script, and every other program takes the next word as its
 * code even when that starts with a dash.
 */
function interpreterReader(name: string, label: string): ArgumentReader {
  const inline = RUNS_SCRIPT.get(name);
  const shell = SHELLS.includes(name);
  const node = name === "node" || name === "tsx";
  let next: RunsAs | undefined = "script";
  let value: "" | "value" | "folder" = "";
  let input = false;
  let alone = false;
  const take = (role: RunsAs, text: string): Reading => {
    if (role === "module") return alone ? { role: "other" } : moduleReading(text, label);
    if (isCode(role)) return { role, by: label };
    if (input) return { role, data: true };
    const packaged = name === "bun" && win32.extname(text) === "" && !/[\\/]/.test(text);
    return packaged ? { role, packaged } : { role };
  };
  const read = (text: string): Reading => {
    if (value || !next) {
      const folder = value === "folder" ? { folder: text } : {};
      value = "";
      return folder;
    }
    const option =
      text.startsWith("-") ||
      (shell && /^\+[A-Za-z]/.test(text)) ||
      (name === "bun" && text === "run") ||
      (name === "tsx" && text === "watch");
    if (option && (next === "script" || next === "shell" || node)) {
      input ||= next === "script" && readsInput(name, text);
      const python = name.startsWith("python");
      alone ||= python && PYTHON_ALONE.test(text);
      const code = inline?.exec(text);
      if (code) {
        const role = shell ? "shell" : python && PYTHON_MODULE.test(text) ? "module" : "other";
        next = code[1] ? undefined : role;
        if (code[1] && role === "module") return { ...take(role, code[1]), text: code[1] };
      } else if (next === "other") next = "script";
      const takes = optionTakes(name, text);
      value = takes.next;
      return takes.folder === undefined ? {} : { folder: takes.folder };
    }
    const role = next;
    next = undefined;
    return take(role, text);
  };
  return { read, waits: () => next === "script", starts: () => false };
}

/** Reads a program with whatever reader its own arguments then have. */
function chained(first: (text: string, word: string) => Reading | ArgumentReader): {
  reader: ArgumentReader;
  then: (reader: ArgumentReader) => void;
} {
  let inner: ArgumentReader | undefined;
  const then = (reader: ArgumentReader) => {
    inner = reader;
  };
  const reader: ArgumentReader = {
    read(text, word = text) {
      if (inner) return inner.read(text, word);
      const answer = first(text, word);
      if (!("read" in answer)) return answer;
      inner = answer;
      return inner.read(text, word);
    },
    waits: () => inner?.waits() ?? false,
    starts: () => inner?.starts() ?? true,
  };
  return { reader, then };
}

/** What cmd.exe makes of the code after `/c`: it takes off the first and last quote of a line that starts with one. */
function cmdLine(line: string): string {
  if (!line.startsWith('"')) return line;
  const last = line.lastIndexOf('"');
  return last > 0 ? line.slice(1, last) + line.slice(last + 1) : line.slice(1);
}

/**
 * Whether cmd.exe may take a text in quotes that holds a space whole, as a
 * file's path, or as a line where no such file is, which `orLine` leaves open
 * for a full path. A text that ends as no program or script does is a line, as
 * is one that starts with a program named with no folder.
 */
function isSpacedPath(text: string): boolean {
  const [first = ""] = text.split(/\s/);
  const isFile = (word: string) => /\.(?:bat|cmd|com|exe)$/i.test(word);
  if (isFile(first) || !/^(?:[A-Za-z]:)?[^":&<>()@^|]*[\\/][^":&<>()@^|]*$/.test(text))
    return false;
  const program = isFile(text) || isKnown(text);
  if (/[\\/]/.test(first)) return program || SCRIPT_NAME.test(`guard${win32.extname(text)}`);
  const started = isKnown(first) || SHELL_WORD.test(first) || ONLY_READS.test(knownName(first));
  return program && !started;
}

/** A full path as Windows writes it. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** A path from a root or a variable, but for the two variables that name the working copy. */
const LEADS_ELSEWHERE = /^(?:(?:[A-Za-z]:)?[\\/]|%(?!(?:CLAUDE_PROJECT_DIR|CD)%))/i;

/**
 * Reads arguments that together are one more command line: a program with its
 * own, or code once one of them holds more than one word of that line. cmd.exe
 * reads it with its quotes, and `lead` holds for its program alone; `reread`
 * holds for each argument, which the line is made of without its quotes.
 */
function lineReader(
  code: "shell" | "windows",
  by: string,
  { lead, reread }: Pick<Reading, "lead" | "reread">,
): ArgumentReader {
  let line = "";
  let own: ArgumentReader | undefined;
  let inline = false;
  let again: Pick<Reading, "reread"> = reread ? { reread } : {};
  /** The arguments are a hook's `args`, each in quotes on the line when it holds a space. */
  let listed = false;
  /** How often its arguments were read as code. */
  let codes = 0;
  const read = (text: string, word = text): Reading => {
    const spaced = /\s/.test(text);
    const quoted = spaced && word === text;
    listed ||= quoted;
    const goesOn = line !== "";
    const next = !lead ? text : quoted ? `"${text}"` : word;
    line = goesOn ? `${line} ${next}` : next;
    if (own) inline ||= spaced && reread === true;
    else inline ||= lead ? /^""./.test(word) || (spaced && !isSpacedPath(text)) : spaced;
    if (inline) {
      // A copy's path can still take the place of a full path among them.
      if (listed && goesOn && WINDOWS_PATH.test(text)) return {};
      codes += 1;
      const now = codes;
      return { role: code, by, text: lead ? cmdLine(line) : line, ends: () => codes === now };
    }
    if (own) return { ...own.read(text, word), ...again };
    if (SHELL_WORD.test(text)) return {};
    own = argumentReader(text);
    const orLine = spaced && LEADS_ELSEWHERE.test(text) ? { orLine: code, by } : {};
    const program: Reading = { role: "program", ...(lead ? { lead } : {}), ...orLine, ...again };
    // A copy's path with a space too would be more quotes than cmd.exe leaves on.
    if (quoted) again = { reread: true };
    return program;
  };
  return {
    read,
    waits: () => !inline && (own?.waits() ?? false),
    starts: () => !inline && (own?.starts() ?? true),
  };
}

/** cmd.exe's arguments: everything after `/c`, `/k` or `/r` is its line, in the same word too. */
function cmdReader(label: string): ArgumentReader {
  const { reader, then } = chained((text, word) => {
    const line = /^(?:\/[a-z](?::\w+)?)*?\/[ckr](.*)$/is.exec(text)?.[1];
    if (line === undefined) return {};
    // Without the lead, a quote that starts the line goes, and the last one with it (`cmdLine`).
    const own = lineReader("windows", label, { lead: "@ " });
    then(own);
    return line ? { text: line, ...own.read(line, word.slice(text.length - line.length)) } : {};
  });
  return { ...reader, starts: () => false };
}

/** PowerShell's options with a value, by their full names and the short ones it takes beside any clear start. */
const POWERSHELL_VALUE: readonly (readonly string[])[] = [
  ["executionpolicy", "ex", "ep"],
  ["windowstyle", "w"],
  ["inputformat", "if"],
  ["outputformat", "o", "of"],
  ["version", "v"],
  ["psconsolefile", "p"],
  ["configurationname"],
  ["configurationfile"],
  ["custompipename"],
  ["settingsfile"],
  ["encodedarguments", "ea"],
  // It moves what runs once PowerShell has found the script of `-File` from where it was started.
  ["workingdirectory", "wd", "wo"],
];

/**
 * PowerShell's arguments: `-File` names its script, `-Command` its code, and
 * a first argument that is no option is Windows PowerShell's code or
 * PowerShell 7's script. It takes an option by any clear start of its name.
 */
function powershellReader(name: string, label: string): ArgumentReader {
  let next: "script" | "code" = name === "pwsh" ? "script" : "code";
  let value = false;
  const { reader, then } = chained((text) => {
    if (value) {
      value = false;
      return {};
    }
    // Both take a dash, in any of the four kinds a keyboard or a document gives, or a slash;
    // PowerShell 7 takes two dashes too, where Windows PowerShell starts nothing.
    const option = /^(?:[-\u2013-\u2015]{1,2}|\/[-\u2013-\u2015]?)([a-z]+)$/i.exec(text)?.[1];
    if (option === undefined) {
      if (next === "code" && text !== "-") return lineReader("windows", label, { reread: true });
      then(NOTHING);
      return text === "-" ? {} : { role: "script" };
    }
    const given = option.toLowerCase();
    const is = (full: string, ...short: string[]) =>
      short.includes(given) || (given.length > 1 && full.startsWith(given));
    if (is("file", "f")) next = "script";
    else if (is("command", "c") || is("commandwithargs", "cwa")) next = "code";
    else if (is("encodedcommand", "e", "ec")) {
      then(NOTHING);
      return { mayRun: label };
    } else value = POWERSHELL_VALUE.some(([full = "", ...short]) => is(full, ...short));
    return {};
  });
  return { ...reader, starts: () => false };
}

/** Reads the arguments of what `xargs` starts, where its input takes the place of `sign`: what runs there is not told. */
function signReader(own: ArgumentReader, sign: string, label: string): ArgumentReader {
  const read = (text: string, word = text): Reading => {
    const each = own.read(text, word);
    const code = each.text ?? text;
    if ((each.maybe || isCode(each.role)) && code.includes(sign))
      return { ...each, by: label, text: code.replaceAll(sign, () => "$1") };
    const runs = each.role === "program" || (each.role === "script" && !each.data);
    return runs && text.startsWith(sign) ? { mayRun: label } : each;
  };
  return { ...own, read };
}

/** Reads the arguments of a program that starts another, up to that one, and then that one's own. */
function launcherReader(name: string, label: string): ArgumentReader {
  let value: "" | "value" | "folder" | "line" | "sign" = "";
  /** The sign that what `xargs` reads from its input takes the place of; with none it goes last. */
  let sign = "";
  // i18n-exempt: uv's own command
  const uvRun = `${label} run`;
  /** What `uv run` is told its target is, once `run` has been read. */
  let uv: "" | "program" | "script" | "module" = "";
  /** `timeout` takes how long before the program. */
  let skip = name === "timeout" ? 1 : 0;
  let titled = false;
  /** `env -S` splits one text into arguments, which others may follow. */
  const split = (text: string): Reading => {
    for (const each of text.trim().split(/\s+/)) reader.read(each);
    return { role: "shell", text, by: label };
  };
  const { reader, then } = chained((text, word) => {
    if (value) {
      const was = value;
      value = "";
      if (was === "line") return split(text);
      if (was === "sign") sign = text;
      return was === "folder" ? { folder: text } : {};
    }
    if (name === "uv" && !uv && !text.startsWith("-")) {
      if (text !== "run") return unreadReader(label, label);
      uv = "program";
      // It takes its Python and packages from `.venv` in the folder it runs in, whatever it then starts.
      return { mayRun: uvRun };
    }
    if (text.startsWith("-") || (name === "start" && /^\/[a-z]/i.test(text))) {
      if (uv && text === "-") {
        then(NOTHING);
        return {};
      }
      if (uv && (text === "--module" || /^-[nqsUv]*m$/.test(text))) uv = "module";
      if (uv && (/^--(?:gui-)?script$/.test(text) || /^-[nqUv]*s$/.test(text))) uv = "script";
      const line = name === "env" ? ENV_LINE.exec(text)?.[1] : undefined;
      if (line) return split(line);
      const takes = optionTakes(name, text);
      value = line === "" ? "line" : takes.next;
      const signed = name === "xargs" ? XARGS_SIGN.exec(text) : null;
      if (signed) sign = signed[1] || "{}";
      if (signed && value) value = "sign";
      return takes.folder === undefined ? {} : { folder: takes.folder };
    }
    if (skip > 0) {
      skip -= 1;
      return {};
    }
    // `env` takes any name before `=`, and `$(cat .env)` and `$VARS` hold settings for it.
    if (SHELL_WORD.test(text) || (name === "env" && /^\$|=/.test(text))) return {};
    if (uv === "module") {
      then(NOTHING);
      return moduleReading(text, uvRun);
    }
    if (uv === "script" || (uv && /\.pyw?$/i.test(text))) {
      then(NOTHING);
      return { role: "script" };
    }
    if (name !== "start") {
      const own = argumentReader(text);
      then(sign ? signReader(own, sign, label) : own);
      if (sign && text.startsWith(sign)) return { mayRun: label };
      if (name === "xargs")
        return {
          role: "program",
          mayRun: label,
          mayRunIf: () => own.waits() || own.starts(),
        };
      // A folder by that name is a package it runs before any program.
      return { role: "program", ...(uv ? { runsIfThere: [`${text}/__main__.py`] } : {}) };
    }
    // The first quoted word is the new window's title.
    if (!titled && word.startsWith('"') && !SCRIPT_NAME.test(text)) {
      titled = true;
      return {};
    }
    const own = argumentReader(text);
    then({ ...own, read: (...each) => ({ ...own.read(...each), reread: true }) });
    // Windows looks for it in the folder it runs in first, so a script's name is a file there.
    return { role: SCRIPT_NAME.test(text) ? "script" : "program", reread: true };
  });
  // What `xargs` is given with `<` is a list, and no script.
  return name === "xargs" ? { ...reader, waits: () => false } : reader;
}

/**
 * Reads the arguments of a program that is not in the tables here: one that
 * names a script, itself or after an interpreter's name, may be what it runs.
 */
function unreadReader(program: string, label: string): ArgumentReader {
  const name = knownName(program);
  const mayRun = { mayRun: label };
  if (ONLY_READS.test(name)) {
    let next = false;
    const readsOnly = (text: string): Reading => {
      const file = next ? text : RUNS_FILE.get(name)?.exec(text)?.[1];
      next = file === "";
      return file && file !== "-" && fromHere(file) ? mayRun : {};
    };
    return { ...NOTHING, read: readsOnly };
  }
  let inner: ArgumentReader | undefined;
  const read = (text: string, word = text): Reading => {
    if (inner) {
      const each = inner.read(text, word);
      const runs =
        each.role === "script"
          ? !each.data && !each.packaged
          : each.role === "program" && /[\\/]/.test(text);
      if (each.mayRun) return { ...mayRun, ...(each.mayRunIf ? { mayRunIf: each.mayRunIf } : {}) };
      const { orLine, text: line, ends } = each;
      const code = isCode(each.role) ? each.role : (orLine ?? each.maybe);
      if (code) return { maybe: code, by: label, orLine, text: line, ends };
      return runs && fromHere(text) ? mayRun : {};
    }
    if (text.startsWith("-")) return {};
    if (isKnown(text)) {
      inner = argumentReader(text);
      return {};
    }
    return SCRIPT_NAME.test(text) && fromHere(text) ? mayRun : {};
  };
  return { read, waits: () => inner?.waits() ?? false, starts: () => false };
}

/** What `program`, as a line or a hook with args names it, does with each argument given to it in turn. */
export function argumentReader(program: string): ArgumentReader {
  // cmd.exe takes its options with no space before them, as in `cmd/c`.
  const options = /(?:^|[\\/])cmd(?:\.exe)?((?:\/[a-z])+)$/i.exec(program)?.[1];
  const name = options ? "cmd" : knownName(program);
  // What a substitution gives has no file name to go by.
  const called = program.startsWith("$(") ? program : win32.basename(program);
  const label = called.replace(/^@/, "").slice(0, 80);
  if (name === "cmd") {
    const reader = cmdReader("cmd");
    if (options) reader.read(options);
    return reader;
  }
  if (name === "powershell" || name === "pwsh") return powershellReader(name, label);
  if (name === "eval") return lineReader("shell", label, { reread: true });
  if (LAUNCHERS.has(name)) return launcherReader(name, label);
  if (RUNS_SCRIPT.has(name)) return interpreterReader(name, label);
  return unreadReader(program, label);
}

/**
 * `argumentReader` as an organization's hook is read: only the interpreters
 * its rule names, each by exactly its own name. Reading more would stop
 * every call of a hook that runs now.
 */
export function plainReader(program: string): ArgumentReader {
  const name = win32.basename(program).replace(/\.exe$/i, "");
  return PLAIN.includes(name) ? interpreterReader(name, name) : NOTHING;
}
