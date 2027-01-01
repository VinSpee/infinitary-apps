import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { Start } from "../../../worker-environments/lib/files.ts";
import { TaskFiles } from "./taskFiles";

/** One past the length a word may have and still be tried as a path. */
const LONGEST = 1_025;

/** An inside that holds nothing and keeps what is written to it. */
function emptyInside() {
  const written = new Map<string, string>();
  const start: Start = async ([, , script = "", , path = ""]) => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    stderr.end();
    const ended = buffer(stdin).then((bytes) => {
      const writes = script.includes('cat >"$copy"');
      if (writes) written.set(path, bytes.toString());
      stdout.end(writes ? `1 ${bytes.length}\n` : "");
      return { code: 0 };
    });
    return { child: { stdin, stdout, stderr }, ended } as unknown as Awaited<ReturnType<Start>>;
  };
  return { start, written };
}

/**
 * The rule (INF-24613): after an app command writes a file into the working
 * copy and names it, the file is inside, however long the sentences in the
 * command's answer or in its own text are.
 */
it.each([
  ["plain words", "", "so it is "],
  ["letters of several bytes", "", "文件"],
  ["a path below a file", "page.html/", "so it is "],
])(
  "gives back a written file beside a quoted sentence of any length: %s",
  async (_, begin, words) => {
    const cwd = join(realpathSync(scratchDir("task-files-")), "copy");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "page.html"), "a page");
    const { start, written } = emptyInside();
    const files = new TaskFiles({
      id: "e1",
      start,
      cwd,
      kept: [],
      lent: [],
      note: join(cwd, "../crossed.json"),
    });
    const log = join(cwd, "log.txt");
    // One that fails ends the whole step, so a command that says them all shows any of them.
    const sentences = Array.from(
      { length: LONGEST },
      (_, at) => `"${(begin + words.repeat(LONGEST)).slice(0, at + 1)}"`,
    ).join("\n");
    for (const place of ["own text", "answer"]) {
      const failed: unknown[] = [];
      await files.around(
        JSON.stringify({ text: place === "own text" ? sentences : "Done." }),
        async () => writeFileSync(log, `from ${place}`),
        () => `${place === "answer" ? sentences : "Done."}\nSaved to ${log}.`,
        (caught) => failed.push(caught),
      );
      expect(failed).toEqual([]);
      expect(written.get(log)).toBe(`from ${place}`);
    }
  },
);
