/**
 * A command line read the way a POSIX shell would for the plain forms a model
 * writes, without a shell. The first mate's command tool (seatCommands.ts) and
 * the evaluations' shell stand-in (scripts/evals/commandShell.ts) both read a
 * line here, so neither can start a program, open a file or expand anything.
 */

/** Why a line is not plain commands: nothing on it runs. */
export class NotPlainCommand extends Error {}

const META = new Set(["|", "&", ";", "<", ">", "(", ")", "`"]);

/** How a command follows the one before it on a line: always (`;`) or only when it succeeded (`&&`). */
export type Joiner = ";" | "&&";

export type PlainCommand = { words: string[]; after?: Joiner };

/**
 * The plain commands of a line joined by `;` or `&&`, in order, each with its words and how it
 * follows the one before (the first has none). Single quotes keep everything, double quotes keep
 * all but `\"`, `\\`, `\$` and `` \` ``, a backslash outside quotes escapes the next character, a
 * backslash before a line break outside single quotes joins the lines,
 * and `"$(cat <<'EOF' ... EOF)"` is the heredoc's body without its last newline. A
 * trailing `;` ends the line as a shell lets it. Anything else a shell would expand, redirect or
 * run another way - pipes, `||`, `&`, redirections, variables, other substitutions, a line break
 * that starts a command with no `;` or `&&` before it, an empty command - throws
 * {@link NotPlainCommand}.
 */
export function shellCommands(line: string): PlainCommand[] {
  const commands: PlainCommand[] = [];
  let words: string[] = [];
  let word: string | undefined;
  let joiner: Joiner | undefined;
  let i = 0;
  const add = (text: string) => {
    word = (word ?? "") + text;
  };
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = (next: Joiner) => {
    endWord();
    // i18n-exempt: served to a model in English
    if (words.length === 0) throw new NotPlainCommand("an empty command");
    commands.push({ words, ...(joiner ? { after: joiner } : {}) });
    words = [];
    joiner = next;
  };
  while (i < line.length) {
    const ch = line.charAt(i);
    if (ch === " " || ch === "\t" || ch === "\n") {
      if (ch === "\n" && (word !== undefined || words.length > 0) && line.slice(i + 1).trim())
        // i18n-exempt: served to a model in English
        throw new NotPlainCommand("more than one command");
      endWord();
      i++;
      continue;
    }
    if (ch === ";" && line[i + 1] !== ";") {
      endCommand(";");
      i++;
      continue;
    }
    if (ch === "&" && line[i + 1] === "&") {
      endCommand("&&");
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      // i18n-exempt: served to a model in English
      if (end < 0) throw new NotPlainCommand("an unterminated quote");
      add(line.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      i++;
      let text = "";
      for (;;) {
        // i18n-exempt: served to a model in English
        if (i >= line.length) throw new NotPlainCommand("an unterminated quote");
        const c = line.charAt(i);
        if (c === '"') {
          i++;
          break;
        }
        if (c === "\\" && i + 1 < line.length && '"\\$`'.includes(line.charAt(i + 1))) {
          text += line[i + 1];
          i += 2;
          continue;
        }
        if (c === "\\" && line[i + 1] === "\n") {
          i += 2;
          continue;
        }
        if (c === "$" && line.startsWith("$(cat <<", i)) {
          const heredoc = readHeredoc(line, i);
          text += heredoc.body;
          i = heredoc.end;
          continue;
        }
        // i18n-exempt: served to a model in English
        if (c === "$" || c === "`") throw new NotPlainCommand("a shell expansion");
        text += c;
        i++;
      }
      add(text);
      continue;
    }
    if (ch === "\\") {
      // i18n-exempt: served to a model in English
      if (i + 1 >= line.length) throw new NotPlainCommand("a trailing backslash");
      if (line[i + 1] !== "\n") add(line.charAt(i + 1));
      i += 2;
      continue;
    }
    if (ch === "$" || (ch === "#" && word === undefined) || META.has(ch))
      // i18n-exempt: served to a model in English
      throw new NotPlainCommand(ch === "#" ? "a comment" : "a shell operator or expansion");
    add(ch);
    i++;
  }
  endWord();
  if (words.length > 0) commands.push({ words, ...(joiner ? { after: joiner } : {}) });
  // i18n-exempt: served to a model in English
  else if (joiner === "&&") throw new NotPlainCommand("a line that ends in &&");
  return commands;
}

/** `$(cat <<'TAG'\n...\nTAG\n)` from `at`, the tag quoted so the body is literal. */
export function readHeredoc(line: string, at: number): { body: string; end: number } {
  const head = /^\$\(cat <<-?\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\1\n/.exec(line.slice(at));
  // i18n-exempt: served to a model in English
  if (!head) throw new NotPlainCommand("a heredoc whose tag is not quoted");
  const start = at + head[0].length;
  const tag = head[2] ?? "";
  const close = new RegExp(`\\n${tag}\\n?\\s*\\)`, "g");
  close.lastIndex = start - 1;
  const found = close.exec(line);
  // i18n-exempt: served to a model in English
  if (!found) throw new NotPlainCommand("an unterminated heredoc");
  return { body: line.slice(start, found.index), end: found.index + found[0].length };
}
