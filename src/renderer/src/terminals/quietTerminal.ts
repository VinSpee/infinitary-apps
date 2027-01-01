import type { Terminal } from "@xterm/xterm";

/**
 * Keeps a window's terminal from answering what a program asks a terminal,
 * such as its kind or where its cursor is: the kept screen on the shell's
 * own computer answers each once (docs/terminals.md, "What a window draws"),
 * and every window's answer would reach the program as typing.
 */
export function answerNothing(terminal: Terminal): void {
  const quiet = () => true;
  const { parser } = terminal;
  for (const prefix of ["", ">", "="])
    parser.registerCsiHandler({ ...(prefix ? { prefix } : {}), final: "c" }, quiet);
  parser.registerCsiHandler({ final: "n" }, quiet);
  parser.registerCsiHandler({ prefix: "?", final: "n" }, quiet);
  parser.registerCsiHandler({ intermediates: "$", final: "p" }, quiet);
  parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, quiet);
  parser.registerCsiHandler({ prefix: ">", final: "q" }, quiet);
  parser.registerCsiHandler({ final: "t" }, quiet);
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, quiet);
  // Colors a program sets are drawn; the colors it asks for are not told.
  for (const code of [4, 10, 11, 12])
    parser.registerOscHandler(code, (data) => data.split(";").includes("?"));
}
