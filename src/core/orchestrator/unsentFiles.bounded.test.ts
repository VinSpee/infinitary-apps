import { createHash, randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { keepFiles } from "../attachments";
import type { MessageFile } from "../overflow";
import { LOCAL_MACHINE_ID } from "../session/session";
import { unsentFileLines } from "./unsentFiles";

// Intent: spawn_crewmate and create_task start or file work whose words name
// an attached file only when its brief carries an intact copy; five planning
// starts in a row once began told of a file their briefs never delivered.
// This checks the reading both tools refuse on. A bounded check of every case
// for two files at once: each is kept or stays on its computer, is or is not
// among the files the start carries, has its copy intact, gone or changed,
// and is or is not named in the words = 24 cases a file, 576 pairs, run on
// the real reading with real copies on disk. Each words also hold a pasted
// text file's line, which carries its own full-text pointer and is never one.

type Kind = "file" | "reference";
type State = "intact" | "gone" | "changed";
type Config = { kind: Kind; sent: boolean; state: State; named: boolean };

const CONFIGS: Config[] = (["file", "reference"] as const).flatMap((kind) =>
  [true, false].flatMap((sent) =>
    (["intact", "gone", "changed"] as const).flatMap((state) =>
      [true, false].map((named) => ({ kind, sent, state, named })),
    ),
  ),
);

/** A file as the composer keeps it, and its line as the first mate reads it, typed from its facts. */
function attached(name: string, body: string, kind: Kind): { file: MessageFile; line: string } {
  const bytes = Buffer.byteLength(body);
  if (kind === "file") {
    const [file] = keepFiles(randomUUID(), [{ name, data: Buffer.from(body).toString("base64") }]);
    if (!file) throw new Error("no kept copy");
    return { file, line: `[attached file: ${name}, ${bytes} B]` };
  }
  const path = join(scratchDir("infinitary-unsent-ref-"), name);
  writeFileSync(path, body);
  const file: MessageFile = {
    kind: "reference",
    name,
    path,
    bytes,
    sha256: createHash("sha256").update(body).digest("hex"),
    computer: "home",
    computerId: LOCAL_MACHINE_ID,
  };
  return { file, line: `[attached file: ${name}, ${bytes} B, stays on home: ${path}]` };
}

function damage(file: MessageFile, state: State): void {
  if (state === "gone") rmSync(file.path);
  if (state === "changed") writeFileSync(file.path, "edited after it was sent\n");
}

it("names exactly the named files no intact sent copy carries, for every pair of 24 cases", async () => {
  let cases = 0;
  for (const first of CONFIGS) {
    for (const second of CONFIGS) {
      const files = [
        {
          config: first,
          ...attached("survey results.csv", "region,count\nnorth,12\n", first.kind),
        },
        { config: second, ...attached("floor plan.pdf", "%PDF-1.7\n1 0 obj\n", second.kind) },
      ];
      for (const { file, config } of files) damage(file, config.state);
      const words = [
        "Plan the new office layout from these.",
        ...files.filter(({ config }) => config.named).map(({ line }) => line),
        "[attached file: notes.txt]",
        "Desks by the windows.",
      ].join("\n");
      // A referenced file's crewmate fetches and checks it itself; a kept copy arrives only intact.
      const expected = files
        .filter(
          ({ config }) =>
            config.named &&
            !(config.sent && (config.kind === "reference" || config.state === "intact")),
        )
        .map(({ line }) => line);
      const sent = files.filter(({ config }) => config.sent).map(({ file }) => file);
      expect(await unsentFileLines(words, sent), JSON.stringify([first, second])).toEqual(expected);
      cases += 1;
    }
  }
  expect(cases).toBe(576);
});
