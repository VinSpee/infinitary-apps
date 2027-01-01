import { pick } from "./generatedCalls";

/** What the shells, ssh, git and Windows programs between two computers each read as a mark of their own. */
const PARTS = [
  ...["plain", "", " two  words ", "it's", '"quoted"', "$HOME", "`id`", "$(id)"],
  ...["a\\b\\", "\\\\", '\\"', "C:\\Users\\a;D:\\b", "/c/Users/a", "/usr/bin:/bin", "//x"],
  ...["%PATH%", "%s", "!", "*", "?", "[a]", "{a,b}", "~", "~/x", "@file", "#", "-n", "--"],
  ...["line\nbreak", "\n", "\r\n", "\t", "日本 é", "😀", "a;b|c&d>e"],
];

/** A command's word made of up to three of them, or an empty one. */
export const awkwardWord = (rng: () => number) =>
  Array.from({ length: Math.floor(rng() * 4) }, () => pick(rng, PARTS)).join("");
