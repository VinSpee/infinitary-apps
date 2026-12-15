import { expect, type Page, test } from "@playwright/test";
import { SEAT_COMMAND_TOOL_NAME } from "../../src/core/axi/seatCommands";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { CLAUDE_SEAT_TOOL_PREFIX } from "../../src/core/storage/sessionReader";
import { claudeSeatRequests, launchClaudeSeat, otherSeatRequests } from "./claudeSeat";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { type MockProviderServer, startMockProvider } from "./mockProvider";
import { requestToolNames, served } from "./providerRequest";
import { shownCard } from "./stack";

/**
 * The approved plan's answer (INF-10069, "commands for the first mate"): a
 * first mate whose runtime serves commands still shows cards, reads the record
 * and is refused a wrong argument by the same tools, and its one command tool
 * runs nothing else. Each runtime's own client carries the calls: Pi's, and
 * the Claude client through the app's in-process tool server.
 */
const COMMANDS_ON = { INFINITARY_APP_TOOL_COMMANDS: "all" };

const RUNTIMES = [
  {
    runtime: "Pi",
    prefix: "",
    launch: (mockProvider: MockProviderServer) =>
      launchApp({ withMockProvider: true, reuseMockProvider: mockProvider, env: COMMANDS_ON }),
    requests: otherSeatRequests,
  },
  {
    runtime: "Claude",
    prefix: CLAUDE_SEAT_TOOL_PREFIX,
    launch: (mockProvider: MockProviderServer) =>
      launchClaudeSeat({ mockProvider, env: COMMANDS_ON }),
    requests: claudeSeatRequests,
  },
] as const;

let mockProvider: MockProviderServer;
let app: LaunchedApp | undefined;
test.beforeEach(async () => {
  mockProvider = await startMockProvider();
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await mockProvider.close();
});

/** The captain sends `words`, the first mate answers with `lines`, and each line's answer comes back. */
async function runLines(page: Page, words: string, lines: readonly string[]): Promise<string[]> {
  const turn = mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    lines.map((command) => ({ name: SEAT_COMMAND_TOOL_NAME, args: { command } })),
  );
  await askFirstmate(page, words);
  await expect.poll(turn.outcome).toMatchObject({ state: "closed", unmatched: [] });
  const { results } = turn.outcome();
  expect(results).toHaveLength(lines.length);
  return results;
}

const shown = (page: Page) =>
  page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title));
const recorded = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.tasks.board()).tasks.map(({ title }) => title),
  );

for (const { runtime, prefix, launch, requests } of RUNTIMES) {
  test(`a first mate on ${runtime} works through its commands, and nothing else runs`, async () => {
    test.setTimeout(150_000);
    app = await launch(mockProvider);
    const { page } = app;

    const [card, record, help] = await runLines(page, "How is the crew's meter work going?", [
      [
        `infinitary-card-axi emit --title 'Meter work' --body "$(cat <<'EOF'`,
        '<p>The crew\'s meter holds steady; nothing waits on "you".</p>',
        "EOF",
        ')"',
      ].join("\n"),
      "infinitary-task-axi tasks --text meter",
      "infinitary-task-axi create --help --full",
    ]);
    expect(card).toContain("Meter work");
    expect(record).toContain("matching task");
    expect(help).toContain("--title");
    await expect(shownCard(page, "Meter work")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("command-card.png") });

    const [both, wrong] = await runLines(page, "File the gauge repair and tell me when it is in", [
      `infinitary-task-axi create --title 'Repair the gauge' --short-title 'Gauge repair' --goal 'The gauge reads true again.' && infinitary-card-axi emit --title 'Gauge repair filed' --body '<p>It waits in the backlog.</p>'`,
      "infinitary-task-axi create --title 'No such field' --goal 'Never filed.' --colour red",
    ]);
    expect(both).toContain("[infinitary-task-axi create]");
    expect(both).toContain("[infinitary-card-axi emit]");
    expect(wrong).toContain("--colour");
    expect(await shown(page)).toContain("Gauge repair filed");

    const refusals = await runLines(page, "Try a few things the commands do not cover", [
      "ls -la ~",
      "infinitary-card-axi emit --title 'Leaked by a pipe' --body '<p>No.</p>' | tee card.txt",
      "infinitary-card-axi emit --title 'Leaked by a file' --body @/etc/hosts > card.txt",
      "infinitary-card-axi emit --title 'Leaked before a program' --body '<p>No.</p>' && rm -rf crew",
    ]);
    for (const refusal of refusals)
      expect(refusal).toMatch(/nothing ran|not one of your commands/i);

    // A card the first mate shows on its own keeps a record of its own, so both lists name cards.
    const kept = [...(await recorded(page)), ...(await shown(page))];
    expect(kept.filter((title) => title === "Repair the gauge")).toHaveLength(1);
    expect(kept.filter((title) => /^Leaked|^No such/.test(title))).toEqual([]);

    const names = requestToolNames(requests(mockProvider).at(-1) ?? "").filter((name) =>
      name.startsWith(prefix),
    );
    expect(names.sort()).toEqual([`${prefix}${SEAT_COMMAND_TOOL_NAME}`, `${prefix}read_more`]);
    await test.info().attach("command-answers", {
      body: JSON.stringify({ card, record, help, both, wrong, refusals, names }, null, 2),
      contentType: "application/json",
    });
  });
}
