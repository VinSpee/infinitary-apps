/**
 * How the system shell is given a hook's line on macOS and Linux
 * (docs/hooks.md, "Where it runs"): one fixed line reads it from the shell's
 * environment, and what the hook starts does not inherit that variable.
 *
 * The line has to end as it would had `-c` named it whole, since a hook's
 * answer is its exit. `eval` alone changes two ends. A shell becomes the last
 * program of a `-c` text, so a program that ends on a signal ends the shell
 * on it too; after `eval` the shell stays and exits 128 plus the signal,
 * which a program can exit with itself, as git does with 129. And the Mac's
 * `sh` exits 1, not 2, for a line it cannot read. So the line is the value of
 * an alias the fixed line ends with: a shell puts an alias's text in place as
 * it reads, and runs it as the end of its own `-c` text.
 */

const HOOK_LINE_ENV = "INFINITARY_HOOK_LINE";

/**
 * bash loses what follows the first command of an alias over several lines,
 * so there only the line's last command goes through the alias, after `eval`
 * ran the ones before it. The last command starts after the last line break
 * before which the text reads as whole commands, which bash itself says by
 * reading them as the body of a function that never runs. Of one trailing
 * line break bash takes no notice. A last command bash cannot read over
 * several lines from an alias goes through `eval` too, where status 1 for
 * text that is no whole command becomes the 2 that `-c` gives.
 *
 * zsh reads all of a `-c` text before it runs any, so it has no alias yet.
 *
 * All but the alias stands on the first line: a shell names the number of a
 * line in its own errors.
 */
// i18n-exempt: a shell line the app runs, never shown to a person.
const FIXED_LINE = `${[
  `infinitary_last=$${HOOK_LINE_ENV} infinitary_first= infinitary_eval=;`,
  `unset ${HOOK_LINE_ENV};`,
  `if [ "\${ZSH_VERSION-}" ]; then eval "$infinitary_last"; exit;`,
  `elif [ "\${BASH_VERSION-}" ]; then`,
  `infinitary_break=$'\\n';`,
  `infinitary_whole() { command eval "infinitary_body() { (:$infinitary_break$1$infinitary_break) }" 2>/dev/null; };`,
  `case $infinitary_last in`,
  `*"\\\\$infinitary_break") ;;`,
  `*"$infinitary_break") infinitary_last=\${infinitary_last%?} ;;`,
  `esac;`,
  `infinitary_first=$infinitary_last;`,
  `while case $infinitary_first in *"$infinitary_break"*) ;; *) infinitary_first=; false ;; esac; do`,
  `infinitary_first=\${infinitary_first%"$infinitary_break"*};`,
  `case $infinitary_first in *\\\\ | *"\\\\$infinitary_break") false ;; *) infinitary_whole "$infinitary_first" ;; esac && break;`,
  `done;`,
  `infinitary_last=\${infinitary_last#"$infinitary_first"};`,
  `infinitary_last=\${infinitary_last#"$infinitary_break"};`,
  `case $infinitary_last in`,
  `*'<<'*"$infinitary_break"* | *'$('*"$infinitary_break"* | *'\`'*"$infinitary_break"* | *"\\\\$infinitary_break"* | *\\\\)`,
  `infinitary_eval=$infinitary_first$infinitary_break$infinitary_last ;;`,
  `esac;`,
  `if [ "$infinitary_eval" ]; then`,
  `command eval "$infinitary_eval"; infinitary_status=$?;`,
  `[ "$infinitary_status" != 1 ] || infinitary_whole "$infinitary_eval" || infinitary_status=2;`,
  `exit "$infinitary_status";`,
  `fi;`,
  `fi;`,
  `alias infinitary_hook="$infinitary_last";`,
  `eval "$infinitary_first"`,
].join(" ")}\ninfinitary_hook`;

// A comment, text in single quotes, text in $'', text in double quotes, an escape.
const QUOTED = /(?<![^\s;&|()])#[^\n]*|'[^']*'|\$'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\\./gs;

/**
 * A line broken after a backslash, as the one line a shell reads it as. In
 * single quotes or a comment the backslash is text, so it stays. A line with
 * a here-document, or with a command substitution beside single quotes, has
 * quotes of its own inside and is left as it is.
 */
const unbroken = (line: string) =>
  line.includes("<<") || (line.includes("'") && /`|\$\(/.test(line))
    ? line
    : line.replace(QUOTED, (part) =>
        /^[#'$]/.test(part)
          ? part
          : part.replace(/\\(.)/gs, (all, next) => (next === "\n" ? "" : all)),
      );

/** The arguments that have `/bin/sh` run a hook's line, and what its environment adds for it. */
export function shellForLine(line: string): { args: string[]; given: Record<string, string> } {
  return { args: ["-c", FIXED_LINE], given: { [HOOK_LINE_ENV]: unbroken(line) } };
}
