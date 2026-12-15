import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { firstmateTools } from "../../../tests/helpers/firstmateTools";
import {
  bashQuote,
  generateForSchema,
  mulberry32,
  pick,
  serializeAppToolCall,
} from "../../../tests/helpers/generatedCalls";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { validateToolArgs } from "../session/toolArgs";
import type { BoundTool } from "../session/tools";
import type { JsonSchema } from "./appToolCommands";
import { SeatCommandRefusal, type SeatCommandStep, seatCommandTool } from "./seatCommands";
import { SEAT_COMMANDS } from "./seatRegistry";

// Intent: INF-10069's approved plan, part `firstmate-commands`: the first mate's tools become a few
// commands behind one tool, "nobody should notice", and "every call still runs the tool's own code,
// argument checks and consent". Its rules, each checked across cases on the real code:
// - every tool the first mate holds has one command, and only read_more stays a tool;
// - a call written as a command line runs the same tool with the same arguments;
// - a line with any part that is no plain, known and well-formed command runs nothing, and no
//   command reads a file.

vi.setConfig({ testTimeout: 60_000 });

type Ran = { tool: string; params: unknown };

/** The command tool over the first mate's real tools, each recording its call in place of its work. */
async function recording(refuses: (tool: string) => boolean = () => false) {
  const ran: Ran[] = [];
  const held = await firstmateTools();
  const tools = held.map(
    (tool): BoundTool => ({
      ...tool,
      run: async (params) => {
        ran.push({ tool: tool.name, params });
        if (refuses(tool.name)) throw new Error(`${tool.name} said no`);
        return { text: `${tool.name} answered` };
      },
    }),
  );
  const command = seatCommandTool(tools);
  return { held, ran, run: (line: string) => command.run({ command: line }) };
}

const VERBS = SEAT_COMMANDS.flatMap((def) =>
  def.verbs.map(({ verb, tool }) => ({ words: `${def.command} ${verb}`, tool: tool as string })),
);

describe("the first mate's commands", () => {
  it("give each tool it holds one verb, and leave only read_more a tool", async () => {
    const held = (await firstmateTools()).map((tool) => tool.name);
    const verbsOf = (name: string) => VERBS.filter(({ tool }) => tool === name).length;
    expect(held.filter((name) => verbsOf(name) !== 1)).toEqual(["read_more"]);
    expect(VERBS.filter(({ tool }) => !held.includes(tool))).toEqual([]);
    expect(new Set(VERBS.map(({ words }) => words)).size).toBe(VERBS.length);
  });

  it("run the call a line was written from, as flags, --input and both", async () => {
    const { held, ran, run } = await recording();
    const rng = mulberry32(0x1009_9001);
    const CASES_PER_TOOL = 12;
    for (const { words, tool: name } of VERBS) {
      const tool = held.find((candidate) => candidate.name === name) as BoundTool;
      const spec = { ...tool, parameters: tool.parameters as unknown as JsonSchema };
      for (let i = 0; i < CASES_PER_TOOL; i++) {
        let call: Record<string, unknown>;
        // A call the tool's own schema refuses is refused either way.
        do call = generateForSchema(spec.parameters, rng) as Record<string, unknown>;
        while (!validateToolArgs(tool, structuredClone(call)).ok);
        const keys = Object.keys(call);
        const split = Math.floor(rng() * (keys.length + 1));
        const part = (from: number, to?: number) =>
          Object.fromEntries(keys.slice(from, to).map((key) => [key, call[key]]));
        const forms = [
          serializeAppToolCall(spec, call, rng),
          ["--input", JSON.stringify(call)],
          [
            "--input",
            JSON.stringify(part(0, split)),
            ...serializeAppToolCall(spec, part(split), rng),
          ],
        ];
        for (const argv of forms) {
          ran.length = 0;
          const line = [words, ...argv.map((arg) => quoted(arg, rng))].join(" ");
          await run(line);
          expect(ran, line).toEqual([{ tool: name, params: call }]);
        }
      }
    }
  });

  /** `arg` in a form the tool's description teaches, or with no quotes where it needs none. */
  function quoted(arg: string, rng: () => number): string {
    const forms = [bashQuote(arg), `"${arg.replace(/["\\$`]/g, "\\$&")}"`];
    if (/^[\w./:=-]+$/.test(arg)) forms.push(arg);
    if (!arg.split("\n").includes("EOF")) forms.push(`"$(cat <<'EOF'\n${arg}\nEOF\n)"`);
    return pick(rng, forms);
  }
});

describe("a line", () => {
  const file = join(scratchDir("infinitary-seat-file-"), "call.json");
  writeFileSync(file, JSON.stringify({ card_id: "from-a-file" }));
  /** A command of each kind, and whether a shell would see it succeed; none is one no line may hold. */
  const KINDS: Record<string, { text: string; ran?: string; ok?: boolean }> = {
    call: { text: "infinitary-card-axi close --card-id c1", ran: "close_card", ok: true },
    refused: { text: "infinitary-crew-axi log", ran: "supervision_log", ok: false },
    help: { text: "infinitary-card-axi close --help", ok: true },
    unknownFlag: { text: "infinitary-card-axi close --card-id c1 --now" },
    missingField: { text: "infinitary-card-axi close" },
    unknownVerb: { text: "infinitary-card-axi open --card-id c1" },
    program: { text: "ls" },
    inputFile: { text: `infinitary-card-axi close --input ${bashQuote(`@${file}`)}` },
    inputPath: { text: `infinitary-card-axi close --input ${bashQuote(file)}` },
    flagFile: { text: `infinitary-card-axi close --card-id-file ${bashQuote(file)}` },
    pipe: { text: "infinitary-card-axi close --card-id c1 | cat" },
    redirect: { text: "infinitary-card-axi close --card-id c1 > out" },
    expansion: { text: 'infinitary-card-axi close --card-id "$HOME"' },
  };

  it("of up to three commands runs as a shell would, or runs nothing when any part is not one", async () => {
    const { ran, run } = await recording((tool) => tool === "supervision_log");
    const kinds = Object.keys(KINDS);
    const lines: { kinds: string[]; joins: string[] }[] = [];
    for (const a of kinds) {
      lines.push({ kinds: [a], joins: [] });
      for (const b of kinds)
        for (const first of [";", "&&"]) {
          lines.push({ kinds: [a, b], joins: [first] });
          for (const c of kinds)
            for (const second of [";", "&&"])
              lines.push({ kinds: [a, b, c], joins: [first, second] });
        }
    }
    expect(lines).toHaveLength(13 + 2 * 13 ** 2 + 4 * 13 ** 3);
    for (const { kinds: held, joins } of lines) {
      const line = held.reduce(
        (text, kind, i) => `${text}${i ? ` ${joins[i - 1]} ` : ""}${KINDS[kind]?.text}`,
        "",
      );
      const plain = held.every((kind) => KINDS[kind]?.ok !== undefined);
      const expected: string[] = [];
      const answered: boolean[] = [];
      let ok = true;
      for (const [i, kind] of (plain ? held : []).entries()) {
        if (joins[i - 1] === "&&" && !ok) continue;
        const { ran: tool, ok: succeeds } = KINDS[kind] as (typeof KINDS)[string];
        if (tool) expected.push(tool);
        ok = succeeds === true;
        answered.push(ok);
      }
      ran.length = 0;
      const outcome = await run(line).then(
        ({ details }) =>
          ((details?.commands ?? []) as SeatCommandStep[]).map(({ refused }) => !refused),
        (error) => error as Error,
      );
      expect(
        ran.map(({ tool }) => tool),
        line,
      ).toEqual(expected);
      // With nothing done the model must read an error, as from a tool that threw.
      if (answered.some(Boolean)) expect(outcome, line).toEqual(answered);
      else expect(outcome, line).toBeInstanceOf(SeatCommandRefusal);
    }
  });
});
