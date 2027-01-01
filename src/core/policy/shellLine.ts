/**
 * A shell line as its reader hands it on (docs/action-gate.md, "Text the shell would change"): its
 * commands, each word with what the shell would fill in, and the variables the line sets itself.
 */

/** One expansion a shell makes inside a word. */
export type Expansion = {
  /**
   * `command` runs something, `digit` is `$` before a number, `args` a function's or script's own
   * arguments, `name` a variable, and `other` one of the shell's own one-character values.
   */
  kind: "command" | "digit" | "args" | "name" | "other";
  name?: string;
  /** As the line has it. */
  written: string;
  /** Inside double quotes, where a crewmate writes text, rather than bare. */
  quoted: boolean;
  /** For `$(cat file)`, what the file's path itself expands; absent for any other command. */
  file?: readonly Expansion[];
};

export type Word = {
  text: string;
  expansions: Expansion[];
  bare: boolean;
  /** Holds single-quoted text. */
  single?: boolean;
  /** A single quote touches a bare letter: the apostrophe of a word the writer meant as text. */
  apostrophe?: boolean;
  /** What the word's newest piece was, while it is read. */
  last?: "letter" | "single";
};
export type Command = { words: Word[]; inFunction: boolean };

/** A line's commands, those inside substitutions included, and the variables it sets itself. */
export type Reading = {
  commands: Command[];
  /** Each name with the values the line gives it; one it only names, such as `read`'s, has none. */
  set: Map<string, Word[]>;
  /** What `set --` gives the line's own arguments, or undefined without one. */
  args: Word[] | undefined;
  /** The functions the line defines. */
  functions: ReadonlySet<string>;
  /** The names a function's own brackets take, whose values its callers give. */
  parameters: ReadonlySet<string>;
};

/** Words that may stand before a command's name and leave it the program that runs. */
// i18n-exempt: shell words, never shown
export const LEADING: ReadonlySet<string> = new Set(
  "if then elif else while until do time return ! { exec command builtin env nohup timeout nice noglob".split(
    " ",
  ),
);

export const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=/;

/** Adds a bare character to a word, and sees an apostrophe a single quote closed on. */
export function bareCharacter(word: Word, ch: string): void {
  if (word.last === "single" && /[A-Za-z,.!?]/.test(ch)) word.apostrophe = true;
  word.text += ch;
  if (/[A-Za-z]/.test(ch)) word.last = "letter";
  else delete word.last;
}

/** Marks single-quoted text as it opens or, with its closing quote read, ends. */
export function singleQuote(word: Word, at: "opens" | "closes"): void {
  word.bare = false;
  word.single = true;
  if (at === "closes") word.last = "single";
  else if (word.last === "letter") word.apostrophe = true;
}

/** An assignment's value, or undefined when the word is none. */
export function assigned(word: Word): { name: string; value: Word } | undefined {
  const head = ASSIGNMENT.exec(word.text);
  return head?.[1]
    ? { name: head[1], value: { ...word, text: word.text.slice(head[0].length) } }
    : undefined;
}

/** An expansion as a refusal quotes it. */
export function short(written: string): string {
  return written.length > 60 ? `${written.slice(0, 57)}...` : written;
}
