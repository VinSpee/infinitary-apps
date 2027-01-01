import type { Launcher } from "../../../worker-environments/lib/client.ts";

/** What crosses into a command's variables, when the caller has it. Never a key, a sign-in or a path. */
const CROSSES = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_EDITOR",
  "GIT_TERMINAL_PROMPT",
  "GIT_CONFIG_PARAMETERS",
  "CARGO_NET_GIT_FETCH_WITH_CLI",
] as const;

const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

// i18n-exempt: a shell script
const opening = (shell: string, parameters: readonly string[]) => `#!${shell}
# Written by Infinitary: runs a command in this task's environment, as bash -c
# would on the computer. enter -c <command>
if [ "$1" != -c ] || [ $# -ne 2 ]; then
  echo "enter -c <command>" >&2
  exit 64
fi
command=$2
GIT_TERMINAL_PROMPT=0
GIT_CONFIG_PARAMETERS=${quoted(parameters.join(" "))}
export GIT_TERMINAL_PROMPT GIT_CONFIG_PARAMETERS
`;

/** Goes on inside with the folder in $1 and the command in $2. */
// i18n-exempt: a shell script run inside
const INSIDE = [
  // A folder that is not there inside leaves the command to start in the clone.
  'cd -- "$1" 2>/dev/null',
  'if command -v bash >/dev/null 2>&1; then exec bash -c "$2"; fi',
  'exec sh -c "$2"',
].join("\n");

/** The file that stands in for `bash` where an engine's exec face is a script. */
export function enterScript(of: {
  face: readonly string[];
  id: string;
  parameters: readonly string[];
}): string {
  // i18n-exempt: a shell script
  return `${opening("/bin/sh", of.parameters)}set --
for name in ${CROSSES.join(" ")}; do
  eval "[ -z \\"\\\${$name+set}\\" ]" || set -- "$@" --env "$name"
done
exec /bin/sh ${of.face.map(quoted).join(" ")} exec "$@" ${quoted(of.id)} -- \\
  /bin/sh -c ${quoted(INSIDE)} workenv "$PWD" "$command"
`;
}

const FOLDER = "INFINITARY_ENTER_FOLDER";
const COMMAND = "INFINITARY_ENTER_COMMAND";

/**
 * The same file for a Windows runtime, for Git Bash. The program that goes
 * inside is one of Windows, whose command line has marks and a length limit
 * of its own, so the folder and the command cross as values too.
 */
export function windowsEnterScript(launcher: Launcher, parameters: readonly string[]): string {
  const names: string[] = [...CROSSES, FOLDER, COMMAND];
  // i18n-exempt: a shell script run inside
  const inside = [
    // Every name crosses, and one the caller has not arrives empty.
    `for name in ${CROSSES.join(" ")}; do`,
    `  eval "[ -n \\"\\\${$name}\\" ]" || unset "$name"`,
    "done",
    `set -- "$${FOLDER}" "$${COMMAND}"`,
    `unset name ${FOLDER} ${COMMAND}`,
    INSIDE,
  ].join("\n");
  const launch = launcher(
    ["/bin/sh", "-c", inside, "workenv"],
    Object.fromEntries(names.map((name) => [name, name])),
  );
  const variables = Object.entries(launch.env).map(([variable, value]) =>
    names.includes(value) ? `${variable}="$${value}"` : `${variable}=${quoted(value)}`,
  );
  // i18n-exempt: a shell script
  return `${opening("/usr/bin/bash", parameters)}${COMMAND}=$command
# Windows' own name for the folder, since Git Bash has names only it knows, such as /tmp.
folder=$(pwd -W)
case $folder in
  [A-Za-z]:/*) drive=\${folder%%:*} folder=/\${drive,}\${folder#?:} ;;
esac
${FOLDER}=$folder
export ${variables.join(" ")}
# Git Bash rewrites what looks like one of its own paths in a Windows program's words and variables.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' MSYS2_ENV_CONV_EXCL='WORKENV_;WSLENV'
exec ${[launch.command, ...launch.args].map(quoted).join(" ")}
`;
}
