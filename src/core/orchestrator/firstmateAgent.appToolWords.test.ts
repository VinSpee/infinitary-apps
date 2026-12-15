import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import { setupWithFlagship } from "../../../tests/helpers/firstmateFlagship";
import { fakeClockEachTest, setup, tick } from "../../../tests/helpers/firstmateHarness";
import { appToolCommandsOn } from "../axi/appToolSwitch";
import { withAppToolWords } from "../axi/appToolWords";
import type { SessionSpec } from "../session/session";

// Intent: INF-9584's approved plan, part 6 (`switch`): the first mate keeps
// its tools. A wake reaching it from a call chain that began in a crewmate's
// command words, such as a crewmate's command answer, still names its tools.

fakeClockEachTest();

describe("the first mate's words", () => {
  it("name its tools in a wake sent from a crewmate's command words", async () => {
    const { agent, session } = setup();
    withAppToolWords("commands", () =>
      agent.notifyOp(
        {
          facts: {
            kind: "checks-settled",
            outcome: "first-failure",
            change: "PR #23",
            checks: [{ name: "unit", state: "failure" }],
          },
        },
        "agent",
      ),
    );
    await tick();
    const woke = session.prompts.join("\n");
    expect(woke).toContain("The first failed check on PR #23");
    expect(woke).toContain("check_change");
    expect(woke).not.toContain("infinitary-change-axi");
  });
});

// Intent: INF-10069's approved plan, part `firstmate-commands`: the first mate's tools become
// commands behind "the same per-runtime switch as crewmates", with what it is served "unchanged
// with it off", and "served words name commands". Its first rule, checked over every runtime, build
// and setting below: it is served commands exactly when its runtime's switch is on.
describe("a first mate whose runtime's switch is on", () => {
  /** What the first mate on `backend` is served by an app whose switch reads `build`. */
  async function served(
    backend: "claude" | "pi",
    build?: { version: string; env: Record<string, string> },
  ): Promise<SessionSpec> {
    const provider = backend === "claude" ? CLAUDE_PROVIDER_ID : "openai-codex";
    const model = backend === "claude" ? "claude-opus" : "gpt-5.5";
    const { agent, settings, specs } = setupWithFlagship({
      accounts: [{ id: "acct", providerId: provider, label: "One", enabled: true }],
      availableModels: [{ provider, id: model }],
      claudeSeat: true,
      ...(build ? { appToolCommands: (runtime) => appToolCommandsOn(runtime, build) } : {}),
    });
    settings.setFirstmateModel({ provider, id: model });
    await agent.converse("hello");
    expect(specs[0]?.binding.backend).toBe(backend);
    return specs[0] as SessionSpec;
  }

  const words = (spec: SessionSpec) => ({
    tools: spec.tools.map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
    base: spec.instructions.base,
    guides: spec.instructions.served?.text,
  });

  it("is served commands exactly then, and the same words as before the switch otherwise", async () => {
    const VERSIONS = { "0.8.19": false, "0.8.19-alpha.193": true, "0.8.19-beta.1": false };
    const SETTINGS: Record<string, string[]> = {
      "": [],
      all: ["claude", "pi"],
      claude: ["claude"],
      pi: ["pi"],
    };
    for (const backend of ["claude", "pi"] as const) {
      const before = words(await served(backend));
      for (const [version, alpha] of Object.entries(VERSIONS))
        for (const [setting, names] of Object.entries(SETTINGS)) {
          const env: Record<string, string> = setting
            ? { INFINITARY_APP_TOOL_COMMANDS: setting }
            : {};
          const now = words(await served(backend, { version, env }));
          const at = `${backend} ${version} ${setting}`;
          if (alpha || names.includes(backend)) {
            expect(
              now.tools.map((tool) => tool.name),
              at,
            ).toEqual(["app_command", "read_more"]);
            expect(now.base, at).toContain("infinitary-card-axi emit");
          } else expect(now, at).toEqual(before);
        }
    }
  });

  it("reads its wakes and its turn's state in commands", async () => {
    const { agent, session } = setup({ appToolCommands: () => true });
    await agent.notifyOp(
      {
        facts: {
          kind: "checks-settled",
          outcome: "first-failure",
          change: "PR #23",
          checks: [{ name: "unit", state: "failure" }],
        },
      },
      "agent",
    );
    await agent.converse("what is open?");
    await tick();
    expect(session.prompts.join("\n")).not.toMatch(
      /\b(?:emit_card|close_card|update_task|create_task|steer_crewmate|open_work|app_state|app_change)\b/,
    );
  });

  it("reads no bare tool name in its instructions, a verb's help or a refusal", async () => {
    const { agent, specs } = setup({ appToolCommands: () => true });
    await agent.converse("what is open?");
    const spec = specs[0] as SessionSpec;
    const run = async (command: string) => {
      const tool = spec.tools.find((entry) => entry.name === "app_command");
      try {
        return (await tool?.run({ command }))?.text ?? "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const refused = {
      "infinitary-crew-axi steer --task-id INF-9 --message 'go on'": "infinitary-crew-axi status",
      "infinitary-task-axi update --task INF-9 --title 'New name'": "infinitary-task-axi tasks",
      "infinitary-card-axi emit --title 'Done' --body '<p>Done.</p>' --task-id INF-9":
        "infinitary-task-axi tasks",
      "infinitary-crew-axi spawn --title 'A page' --goal 'Add it' --user-words 'what is open?' --shape '{\"runs_on_ask\":\"nowhere\"}'":
        "infinitary-app-axi state",
    };
    const refusals: string[] = [];
    for (const [line, way] of Object.entries(refused)) {
      const refusal = await run(line);
      expect(refusal, line).toContain(way);
      refusals.push(refusal);
    }
    const help = await run("infinitary-task-axi update --help");
    expect(help).toContain("infinitary-task-axi tasks with projects");
    // The instructions' list gives each command beside its tool's name, as "tool: `command`".
    for (const text of [spec.instructions.base, help, ...refusals])
      expect(text).not.toMatch(
        /(?<!-axi )\b(?:(?:tasks|knowledge|integrations) (?:tool|query)|tasks (?:by key|with projects)|(?:one|never|[Uu]se) personalize|crew_status|app_state|update_task)\b(?!: `)/,
      );
  });

  it("starts a crewmate on the brief it would have had", async () => {
    const start = async (commands: boolean) => {
      const { agent, specs, crewSpecs, tasks } = setup({ appToolCommands: () => commands });
      await agent.converse("start the color work");
      const call = {
        title: "Color audit",
        goal: "Audit the colors with emit_card",
        user_words: "start the color work",
      };
      const [name, args] = commands
        ? [
            "app_command",
            {
              command: `infinitary-crew-axi spawn --title "Color audit" --goal "${call.goal}" --user-words '${call.user_words}'`,
            },
          ]
        : ["spawn_crewmate", call];
      await specs[0]?.tools.find((tool) => tool.name === name)?.run(args);
      await vi.waitFor(() => expect(crewSpecs).toHaveLength(1));
      const task = tasks.list().find((entry) => entry.title === call.title);
      return JSON.stringify([words(crewSpecs[0] as SessionSpec), task?.goal])
        .replaceAll(task?.id ?? "", "<task>")
        .replaceAll(/infinitary-agent-\w+/g, "<home>");
    };
    expect(await start(true)).toBe(await start(false));
  });
});
