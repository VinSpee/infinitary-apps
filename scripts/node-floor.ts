import { readFileSync } from "node:fs";

/**
 * Why a run cannot go ahead under Node `version`, or undefined when it can.
 * The project's code needs the Node that `package.json` names in
 * `engines.node`, and pnpm runs a command under an older one all the same,
 * where a journey that imports the core fails to load with only a missing
 * export to say why. The field reads `>=` and a version of one to three
 * numbers, compared number by number as far as the floor goes; another form
 * throws, so a floor this cannot read never passes it.
 */
export function nodeFloorRefusal(
  version: string = process.versions.node,
  manifest: string | URL = new URL("../package.json", import.meta.url),
): string | undefined {
  const { engines } = JSON.parse(readFileSync(manifest, "utf8")) as {
    engines?: { node?: string };
  };
  const floor = /^>=(\d+(?:\.\d+){0,2})$/.exec(engines?.node ?? "")?.[1];
  if (floor === undefined) {
    throw new Error(
      `engines.node in package.json reads "${engines?.node}"; the Node check reads only >= and a version of up to three numbers.`,
    );
  }
  if (!olderThan(version, floor)) return undefined;
  return `This project needs Node ${floor} or newer (engines.node in package.json); this run has Node ${version}.`;
}

/** Whether `version` comes before `floor`, the first number that differs deciding. */
function olderThan(version: string, floor: string): boolean {
  const have = version.split(".").map(Number);
  const need = floor.split(".").map(Number);
  for (const [i, needed] of need.entries()) {
    const had = have[i] ?? 0;
    if (had !== needed) return had < needed;
  }
  return false;
}
