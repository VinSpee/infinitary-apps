import {
  ASSIGNMENT,
  assigned,
  bareCharacter,
  type Command,
  type Expansion,
  LEADING,
  type Reading,
  short,
  singleQuote,
  type Word,
} from "./shellLine.ts";

/** Commands that set the names after them from what they are handed. */
const READS = /^(?:read|mapfile|readarray|getopts|vared)$/;

class PosixReader {
  readonly commands: Command[] = [];
  readonly set = new Map<string, Word[]>();
  private arguments: Word[] | undefined;
  private readonly functions = new Set<string>();
  /** The names `read` and its like take, and the text the line hands such commands. */
  private readonly taken: string[] = [];
  private readonly handed: Word[] = [];
  private i = 0;
  /** How many double quotes the reading stands in, a substitution's own commands starting afresh. */
  private quotes = 0;
  private readonly line: string;

  constructor(line: string) {
    this.line = line;
  }

  read(): Reading {
    while (this.i < this.line.length) {
      this.list(undefined, false);
      this.i++; // a closer with no opener
    }
    for (const name of this.taken) this.keep(name, this.handed);
    return {
      commands: this.commands,
      set: this.set,
      args: this.arguments,
      functions: this.functions,
      parameters: new Set(),
    };
  }

  /** Commands up to `end`, which is left unread, or to the line's end. */
  private list(end: ")" | "`" | undefined, inFunction: boolean): void {
    const outer = this.quotes;
    this.quotes = 0;
    this.commandsTo(end, inFunction);
    this.quotes = outer;
  }

  private commandsTo(end: ")" | "`" | undefined, inFunction: boolean): void {
    const { line } = this;
    const braces: boolean[] = [];
    let words: Word[] = [];
    let word: Word | undefined;
    let cases = 0;
    let defines = false;
    let redirects: "file" | "text" | undefined;
    let tags: { tag: string; tabs: boolean; judged: boolean }[] = [];
    // A loop's `read` takes what its `done` is handed.
    const takes = () => words.some(({ text }) => READS.test(text) || text === "done");
    const inside = () => inFunction || braces.includes(true);
    const open = () => {
      word ??= { text: "", expansions: [], bare: true };
      return word;
    };
    const endWord = () => {
      if (!word) return;
      const done = word;
      word = undefined;
      if (redirects) {
        if (redirects === "text" && takes()) this.handed.push(done);
        redirects = undefined;
        return;
      }
      if (words.length === 0 && done.bare) {
        if (done.text === "{") {
          braces.push(defines);
          defines = false;
          return;
        }
        if (done.text === "}") {
          braces.pop();
          return;
        }
        if (done.text === "case") cases++;
        if (done.text === "esac") cases = Math.max(0, cases - 1);
      }
      words.push(done);
      if (words.length === 2 && words[0]?.text === "function") {
        defines = true;
        this.functions.add(words[1]?.text ?? "");
        words = [];
      }
    };
    const endCommand = () => {
      endWord();
      redirects = undefined;
      if (words.length === 0) return;
      this.commands.push({ words, inFunction: inside() });
      this.sets(words);
      words = [];
    };
    for (;;) {
      const ch = line[this.i];
      if (ch === undefined || (ch === end && !(ch === ")" && cases > 0))) {
        endCommand();
        return;
      }
      if (ch === "\n") {
        endCommand();
        this.i++;
        for (const { tag, tabs, judged } of tags) {
          const body = this.heredoc(tag, tabs);
          if (judged) this.handed.push(expanded(body));
        }
        tags = [];
      } else if (ch === " " || ch === "\t" || ch === "\r") {
        endWord();
        this.i++;
      } else if (ch === "\\" && line[this.i + 1] === "\n") {
        this.i += 2; // the line goes on, and no word starts here
      } else if (ch === "#" && !word) {
        while (this.i < line.length && line[this.i] !== "\n") this.i++;
      } else if (ch === "(") {
        if (
          /^\(\s*\)/.test(line.slice(this.i)) &&
          word &&
          (words.length === 0 || words[0]?.text === "function")
        ) {
          this.functions.add(word.text);
          word = undefined;
          words = [];
          defines = true;
          this.i = line.indexOf(")", this.i) + 1;
          continue;
        }
        const array = word?.text.endsWith("=");
        if (!array) endCommand();
        this.i++;
        if (array) {
          this.array(open());
          continue;
        }
        if (line[this.i] === "(") this.arithmeticSets();
        this.list(")", inside() || defines);
        defines = false;
        this.i++;
      } else if (ch === ";" || ch === "&" || ch === "|" || ch === ")") {
        if (ch === "&" && (line[this.i - 1] === ">" || line[this.i + 1] === ">")) {
          this.i++;
          continue;
        }
        endCommand();
        this.i++;
      } else if (ch === "<" || ch === ">") {
        const doc = /^<<(-?)[ \t]*(?:(['"])(.+?)\2|\\?([^\s;&|<>()'"]+))/.exec(line.slice(this.i));
        if (doc && !line.startsWith("<<<", this.i)) {
          endWord();
          const literal = !!doc[2] || doc[0].includes("\\");
          tags.push({
            tag: doc[3] ?? doc[4] ?? "",
            tabs: doc[1] === "-",
            judged: !literal && takes(),
          });
          this.i += doc[0].length;
          continue;
        }
        if (word && /^\d$/.test(word.text)) word = undefined;
        endWord();
        const into = line.startsWith("<<<", this.i) ? "text" : "file";
        while ("<>&|".includes(line[this.i] ?? " ")) this.i++;
        if (line[this.i] === "(") {
          this.i++;
          this.list(")", inside());
          this.i++;
        } else redirects = into;
      } else this.part(open(), inside());
    }
  }

  /** One quoted or bare piece of a word. */
  private part(word: Word, inFunction: boolean): void {
    const { line } = this;
    const ch = line.charAt(this.i);
    if (ch === "'") {
      const close = line.indexOf("'", this.i + 1);
      const to = close < 0 ? line.length : close;
      singleQuote(word, "opens");
      word.text += line.slice(this.i + 1, to);
      singleQuote(word, "closes");
      this.i = to + 1;
    } else if (ch === '"') {
      word.bare = false;
      this.i++;
      this.quotes++;
      this.quoted(word, '"', inFunction);
      this.quotes--;
    } else if (ch === "\\") {
      if (line[this.i + 1] !== "\n") word.text += line[this.i + 1] ?? "";
      this.i += 2;
    } else if (ch === "$" && line[this.i + 1] === "'") {
      word.bare = false;
      this.i += 2;
      while (this.i < line.length && line[this.i] !== "'") {
        if (line[this.i] === "\\") word.text += line[this.i++];
        word.text += line[this.i++] ?? "";
      }
      this.i++;
    } else if (ch === "$" && line[this.i + 1] === '"') this.i++;
    else if (ch === "$") this.dollar(word, inFunction);
    else if (ch === "`") this.backtick(word, inFunction);
    else {
      bareCharacter(word, ch);
      this.i++;
      return;
    }
    if (ch !== "'") delete word.last;
  }

  /** Double-quoted text, or a brace expansion's own words, through its closing character. */
  private quoted(word: Word, close: '"' | "}" | undefined, inFunction: boolean): void {
    const { line } = this;
    while (this.i < line.length) {
      const ch = line.charAt(this.i);
      if (ch === close) {
        this.i++;
        return;
      }
      if (ch === "\\") {
        const next = line[this.i + 1] ?? "";
        if (next !== "\n") word.text += '$`"\\'.includes(next) ? next : `\\${next}`;
        this.i += 2;
      } else if (ch === "$") this.dollar(word, inFunction);
      else if (ch === "`") this.backtick(word, inFunction);
      else if (close === "}" && (ch === '"' || ch === "'")) this.part(word, inFunction);
      else {
        word.text += ch;
        this.i++;
      }
    }
  }

  private dollar(word: Word, inFunction: boolean): void {
    const { line } = this;
    const from = this.i;
    const rest = line.slice(from, from + 200);
    const next = line[from + 1] ?? "";
    const add = (kind: Expansion["kind"], written: string, name?: string) =>
      word.expansions.push({ kind, written, quoted: this.quotes > 0, ...(name ? { name } : {}) });
    if (next === "(") {
      const literal = literalHeredoc(line, from);
      if (literal) {
        word.text += literal.body;
        this.i = literal.end;
        return;
      }
      const open = openHeredoc(line, from);
      if (open) {
        // An unquoted tag leaves the text as double quotes would, so it is judged as they are.
        expanded(open.body, word, inFunction);
        this.i = open.end;
        return;
      }
      const sum = /^\$\(\(([\w\s+*/%()<>=!?:&|-]+)\)\)/.exec(rest);
      const names = sum?.[1]?.match(/[A-Za-z_]\w*/g);
      if (sum && names) {
        this.i += sum[0].length;
        for (const name of names) add("name", short(sum[0]), name);
        return;
      }
      this.i += 2;
      const before = this.commands.length;
      this.list(")", inFunction);
      this.i++;
      const [only, ...more] = this.commands.slice(before);
      const [program, path, ...others] = only?.words ?? [];
      add("command", short(line.slice(from, this.i)));
      const added = word.expansions.at(-1);
      if (
        added &&
        program?.text === "cat" &&
        path &&
        others.length === 0 &&
        more.length === 0 &&
        !path.text.startsWith("~")
      )
        added.file = path.expansions;
    } else if (next === "[") {
      const close = line.indexOf("]", from);
      this.i = close < 0 ? line.length : close + 1;
      add("command", short(line.slice(from, this.i)));
    } else if (next === "{") {
      // zsh takes flags in brackets and one-character modifiers before the name.
      const name = /^\$\{(?:\([^)]*\))?[#!=~^+]*(\w+|[@*?!$#-])/.exec(rest)?.[1];
      this.i += 2;
      const inner: Word = { text: "", expansions: [], bare: false };
      this.quoted(inner, "}", inFunction);
      if (/^[A-Za-z_]/.test(name ?? "")) {
        add("name", short(line.slice(from, this.i)), name);
      } else if (/^[\d@*#]/.test(name ?? "")) add("args", short(line.slice(from, this.i)));
      else if (/^[$-]/.test(name ?? "")) add("other", short(line.slice(from, this.i)));
      // Any other form runs something, such as bash's "${ command; }", or is a shell's own.
      else if (!name) add("command", short(line.slice(from, this.i)));
      word.expansions.push(...inner.expansions);
    } else {
      // zsh takes the same marks here; any other shell leaves them as text.
      const marks = /^[=~^+]*/.exec(rest.slice(1))?.[0] ?? "";
      const after = rest.slice(1 + marks.length);
      const name = /^[A-Za-z_]\w*/.exec(after)?.[0];
      const amount = /^\d(?:[\d.,]*\d)?/.exec(after)?.[0];
      const one = (marks ? /^[@*#$?!-]/ : /^[@*#$-]/).exec(after)?.[0];
      const written = `$${marks}${name ?? amount ?? one ?? ""}`;
      this.i += 1;
      if (!name && !amount && !one) {
        word.text += "$";
        return;
      }
      this.i += marks.length + (name?.length ?? 1);
      if (name) add("name", short(written), name);
      else if (amount) add("digit", written);
      else add(/[@*#]/.test(one ?? "") ? "args" : "other", written);
    }
  }

  private backtick(word: Word, inFunction: boolean): void {
    const from = this.i++;
    this.list("`", inFunction);
    this.i++;
    word.expansions.push({
      kind: "command",
      written: short(this.line.slice(from, this.i)),
      quoted: this.quotes > 0,
    });
  }

  private array(word: Word): void {
    while (this.i < this.line.length && this.line[this.i] !== ")") {
      if (/\s/.test(this.line.charAt(this.i))) this.i++;
      else this.part(word, false);
    }
    this.i++;
  }

  /** Text the shell fills in as it does double-quoted text, up to its end. */
  text(word: Word, inFunction: boolean): Word {
    this.quotes = 1;
    this.quoted(word, undefined, inFunction);
    return word;
  }

  /** A heredoc's text, read through its closing tag. */
  private heredoc(tag: string, tabs: boolean): string {
    const from = this.i;
    while (this.i < this.line.length) {
      const newline = this.line.indexOf("\n", this.i);
      const end = newline < 0 ? this.line.length : newline;
      const start = this.i;
      const row = this.line.slice(start, end);
      this.i = end + 1;
      if ((tabs ? row.replace(/^\t+/, "") : row) === tag) return this.line.slice(from, start);
    }
    return this.line.slice(from);
  }

  private arithmeticSets(): void {
    const close = this.line.indexOf("))", this.i);
    for (const [name] of this.line
      .slice(this.i, close < 0 ? undefined : close)
      .matchAll(/[A-Za-z_]\w*/g))
      this.keep(name);
  }

  private keep(name: string | undefined, values: readonly Word[] = []): void {
    if (name) this.set.set(name, [...(this.set.get(name) ?? []), ...values]);
  }

  /** Keep the names a command leaves set for the ones after it. */
  private sets(words: readonly Word[]): void {
    let at = 0;
    while (at < words.length && LEADING.has(words[at]?.text ?? "")) at++;
    if (words.slice(at).some(({ text }) => !ASSIGNMENT.test(text)))
      while (ASSIGNMENT.test(words[at]?.text ?? "")) at++;
    const rest = words.slice(at);
    const first = rest[0]?.text ?? "";
    const assign = () => {
      for (const each of rest) {
        const one = assigned(each);
        if (one) this.keep(one.name, [one.value]);
      }
    };
    const named = (from: number) => {
      for (const { text } of rest.slice(from))
        if (/^[A-Za-z_]\w*$/.test(text)) this.taken.push(text);
    };
    if (rest.every(({ text }) => ASSIGNMENT.test(text))) assign();
    else if (/^(?:export|local|declare|typeset|readonly|integer)$/.test(first)) assign();
    else if (first === "for" || first === "select") this.keep(rest[1]?.text, rest.slice(3));
    else if (READS.test(first)) named(1);
    else if (first === "printf" && rest[1]?.text === "-v") this.keep(rest[2]?.text, rest.slice(3));
    else if (first === "set" && (rest[1]?.text === "--" || /^[^-+]|^$/.test(rest[1]?.text ?? "-")))
      this.arguments = [...(this.arguments ?? []), ...rest.slice(1)];
  }
}

function expanded(
  body: string,
  word: Word = { text: "", expansions: [], bare: false },
  inFunction = false,
): Word {
  return new PosixReader(body).text(word, inFunction);
}

/** A line as zsh, bash and dash read it. */
export function readPosix(line: string): Reading {
  return new PosixReader(line).read();
}

type Heredoc = { body: string; end: number };

/** `$(cat <<'TAG' ... TAG)` from `at`: text the shell hands on as written, or undefined. */
function literalHeredoc(line: string, at: number): Heredoc | undefined {
  return catHeredoc(line, at, /^\$\(\s*cat\s*<<(-?)\s*(?:(['"])(\w+)\2|\\(\w+))[ \t]*\n/);
}

/** The same with a bare tag, whose text the shell expands as it does double-quoted text. */
function openHeredoc(line: string, at: number): Heredoc | undefined {
  return catHeredoc(line, at, /^\$\(\s*cat\s*<<(-?)\s*(\w+)()()[ \t]*\n/);
}

function catHeredoc(line: string, at: number, opening: RegExp): Heredoc | undefined {
  const head = opening.exec(line.slice(at, at + 200));
  if (!head) return undefined;
  const start = at + head[0].length;
  const tag = head[3] || head[4] || head[2] || "";
  // The first line that is the tag alone ends the text, whatever follows it.
  const close = new RegExp(`^${head[1] ? "\\t*" : ""}${tag}(\\)|$)`, "gm");
  close.lastIndex = start;
  const found = close.exec(line);
  if (!found) return undefined;
  const after = found.index + found[0].length;
  const end = found[1] ? "" : /^\s*\)/.exec(line.slice(after))?.[0];
  return end === undefined
    ? undefined
    : { body: line.slice(start, found.index), end: after + end.length };
}
