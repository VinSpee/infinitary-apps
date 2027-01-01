import type { ActionActor } from "@shared/actions";
import type { KnowledgeDirectionChange } from "@shared/knowledge";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { fakeHost, quotaFixture } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { type Core, startCore } from "./index";
import { seedTask } from "./tasks/seedTask";

/**
 * INF-22659's approved plan: a standing direction is the person's yes only
 * once they clicked a card showing its exact words and reach, a change to one
 * they confirmed waits for a click showing old and new words, and the app
 * builds that card and saves the clicked words itself, or nothing when the
 * direction moved. Driven through the home's own dispatcher, card stack and
 * knowledge collection (docs/knowledge.md, "Confirmed by a click").
 */

// This file is not about the utility-QoS clamp, so what the product spawns
// runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const ASK = "Ask me before a harbor release goes out.";
const PATCHES = "Harbor patch releases go out once their checks pass.";
const PATCHES_AND_DOCS = "Harbor patch and docs releases go out once their checks pass.";

let core: Core;
const userData = scratchDir("direction-cards-");
beforeAll(async () => {
  quotaFixture("direction-cards-quota-");
  core = await startCore(fakeHost(userData).host);
  core.services.ticker.stop();
}, 60_000);
afterAll(async () => {
  await core.dispose();
  delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
});

const said = { heard: { from: "turn" as const } };
/** A change the first mate asks through its own catalog line. */
const firstmate = (
  change: KnowledgeDirectionChange,
  more: Partial<Extract<ActionActor, { kind: "firstmate" }>> = {},
) =>
  core.dispatch("inf:knowledge:direction:set", [change], {
    kind: "firstmate",
    wake: "captain",
    action: "direction",
    evidence: "reason" in change ? change.reason : "The first mate's own reason.",
    ...more,
  });
const reason = "They asked for it in this turn.";
const direction = async (id: string) => {
  const read = await core.dispatch("inf:knowledge:direction", [{ id }]);
  if (read.state !== "ready") throw new Error(`No direction ${id}.`);
  return read.direction;
};
const card = (id: string) =>
  core.services.supervisor.cards.snapshot().find((each) => each.id === id);
const cardUp = async (id: string) => {
  await expect.poll(() => card(id)).toBeDefined();
  const up = card(id);
  const yes = up?.actions.find((action) => action.default);
  const no = up?.actions.find((action) => action.declines);
  if (!up || !yes || !no) throw new Error(`The card ${id} lacks its two choices.`);
  return { card: up, yes, no };
};
const press = (cardId: string, actionId: string, ticks?: string[]) =>
  core.services.supervisor.cardActions.act(
    cardId,
    actionId,
    "chrome",
    ticks && { answers: [{ name: "directions", values: ticks, changed: true }] },
  );
const activity = async () => (await core.dispatch("inf:feed:recent", [])).map((line) => line.text);

/** A direction the person confirmed on the app's own card. */
async function confirmed(id: string, text = ASK) {
  await firstmate({ op: "add", id, text, reason }, { ...said, asksOn: `app-directions-${id}` });
  const { yes } = await cardUp(`app-directions-${id}`);
  press(`app-directions-${id}`, yes.id);
  await expect.poll(async () => (await direction(id)).confirmed?.card).toBe(`app-directions-${id}`);
}

it("saves cited rules as guidance, asks about a turn's rules on one card and confirms only the ticked one", async () => {
  const asksOn = "app-directions-one-turn";
  await firstmate({ op: "add", id: "ask-first", text: ASK, reason }, { ...said, asksOn });
  await firstmate({ op: "add", id: "patches", text: PATCHES, reason }, { ...said, asksOn });
  expect((await direction("ask-first")).confirmed).toBeUndefined();
  const { card: up, yes } = await cardUp(asksOn);
  await expect.poll(() => card(asksOn)?.body).toContain(PATCHES);
  expect(up.author).toBe("host");
  expect(card(asksOn)?.body).toContain(ASK);
  expect(card(asksOn)?.body).not.toContain("checked");

  const now = (await cardUp(asksOn)).yes;
  // The card drawn before the second rule joined it no longer stands.
  if (yes.id !== now.id) expect(() => press(asksOn, yes.id, ["d:ask-first"])).toThrow();
  expect(() => press(asksOn, now.id, [])).toThrow("Tick at least one direction");
  press(asksOn, now.id, ["d:ask-first"]);
  await expect
    .poll(async () => (await direction("ask-first")).confirmed)
    .toMatchObject({ from: "card", card: asksOn, title: "Which of these rules are your yes?" });
  expect((await direction("patches")).confirmed).toBeUndefined();
  expect(await activity()).toContain(`Captain\u2003Confirmed on your click: “${ASK}”`);

  // The rule left as guidance is not asked about again in the same words, and is in new ones.
  const again = { ...said, asksOn: "app-directions-later" };
  await firstmate({ op: "revise", id: "patches", text: PATCHES, reason }, again);
  expect((await direction("patches")).waiting).toBeUndefined();
  expect(card("app-directions-later")).toBeUndefined();
  const unmoved = (await activity()).filter((line) => line.includes("Changed where or how long"));
  expect(unmoved).toEqual([]);
  await firstmate({ op: "revise", id: "patches", text: PATCHES_AND_DOCS, reason }, again);
  const { no } = await cardUp("app-directions-later");
  press("app-directions-later", no.id);
  await expect.poll(async () => (await direction("patches")).waiting).toBeUndefined();
  expect((await direction("patches")).confirmed).toBeUndefined();
});

// "A rule the first mate says came from the person is saved as guidance and gets that
// card at once": only words they left as guidance are not asked about again.
it("asks again for words the person kept out or left paused, once the direction is retired", async () => {
  await confirmed("kept-out");
  await firstmate({ op: "revise", id: "kept-out", text: PATCHES, reason });
  press("app-direction-kept-out", (await cardUp("app-direction-kept-out")).no.id);
  await expect.poll(async () => (await direction("kept-out")).waiting).toBeUndefined();

  await confirmed("left-paused");
  await firstmate({ op: "pause", id: "left-paused", reason });
  await firstmate({ op: "resume", id: "left-paused", reason });
  press("app-direction-left-paused", (await cardUp("app-direction-left-paused")).no.id);
  await expect.poll(async () => (await direction("left-paused")).waiting).toBeUndefined();

  for (const [id, text] of [
    ["kept-out", PATCHES],
    ["left-paused", ASK],
  ] as const) {
    await firstmate({ op: "retire", id, reason });
    press(`app-direction-${id}`, (await cardUp(`app-direction-${id}`)).yes.id);
    await expect.poll(async () => (await direction(id)).retired).toBe(true);
    const asksOn = `app-directions-${id}-again`;
    await firstmate({ op: "revise", id, text, reason }, { ...said, asksOn });
    expect((await direction(id)).waiting).toMatchObject({ kind: "confirm", card: asksOn });
    await cardUp(asksOn);
  }
});

it("raises no card for a rule no words were cited for", async () => {
  await firstmate({ op: "add", id: "own-idea", text: "Name harbor releases by month.", reason });
  const saved = await direction("own-idea");
  expect(saved.confirmed).toBeUndefined();
  expect(saved.waiting).toBeUndefined();
});

it("holds a change to a confirmed direction for a click on its old and new words, and shows the newest proposal", async () => {
  await confirmed("release");
  await firstmate({ op: "revise", id: "release", text: PATCHES, reason });
  const first = await cardUp("app-direction-release");
  await firstmate({ op: "revise", id: "release", text: PATCHES_AND_DOCS, reason });
  await expect.poll(() => card("app-direction-release")?.body).toContain(PATCHES_AND_DOCS);
  const second = await cardUp("app-direction-release");
  expect(second.card.body).toContain(
    `<blockquote data-inf-before>${ASK}</blockquote><blockquote data-inf-after>${PATCHES_AND_DOCS}</blockquote>`,
  );
  expect(await direction("release")).toMatchObject({ revision: 1, text: ASK });

  // The first proposal's button is gone, and neither a script nor a call presses the new one.
  expect(() => press("app-direction-release", first.yes.id)).toThrow();
  for (const source of ["frame", "voice"] as const)
    expect(() =>
      core.services.supervisor.cardActions.act("app-direction-release", second.yes.id, source),
    ).toThrow();
  expect(await direction("release")).toMatchObject({ revision: 1, text: ASK });

  press("app-direction-release", second.yes.id);
  await expect
    .poll(() => direction("release"))
    .toMatchObject({
      revision: 2,
      text: PATCHES_AND_DOCS,
      confirmed: { from: "card", card: "app-direction-release" },
    });
  expect((await direction("release")).history[0]).toMatchObject({
    was: ASK,
    text: PATCHES_AND_DOCS,
  });
  expect(await activity()).toContain(
    `Captain\u2003Changed a standing direction as you confirmed, from “${ASK}” to “${PATCHES_AND_DOCS}”`,
  );
});

it("keeps a confirmed direction when the person turns its retirement down, and names what a click retired", async () => {
  await confirmed("weekly");
  await firstmate({ op: "retire", id: "weekly", reason });
  const asked = await cardUp("app-direction-weekly");
  expect(asked.card.title).toBe("Retire this standing direction?");
  press("app-direction-weekly", asked.no.id);
  await expect.poll(async () => (await direction("weekly")).waiting).toBeUndefined();
  expect(await direction("weekly")).toMatchObject({ revision: 1, retired: false });

  await firstmate({ op: "retire", id: "weekly", reason });
  press("app-direction-weekly", (await cardUp("app-direction-weekly")).yes.id);
  await expect.poll(async () => (await direction("weekly")).retired).toBe(true);
  expect(await activity()).toContain(
    `Captain\u2003Retired a standing direction you had confirmed: “${ASK}”`,
  );
});

it("pauses a confirmed yes at once and resumes it only by the person's click, a card open across a restart included", async () => {
  await confirmed("paused-rule");
  const stands = () => core.services.knowledge?.directions.revisions();
  const standing = () => {
    const read = stands();
    return read instanceof Map && read.get("paused-rule")?.stands;
  };
  expect(standing()).toBe(true);
  // The same words sent with a pause are that pause, and say so.
  expect(
    await firstmate({ op: "revise", id: "paused-rule", text: ASK, pause: true, reason }),
  ).toMatchObject({ op: "pause", direction: { revision: 1, paused: expect.any(Number) } });
  expect(standing()).toBe(false);
  expect((await activity()).join("\n")).toContain(
    `Paused a standing direction, so it approves nothing until you resume it: “${ASK}”`,
  );
  await firstmate({ op: "resume", id: "paused-rule", reason });
  await cardUp("app-direction-paused-rule");
  expect(standing()).toBe(false);

  await core.dispose();
  core = await startCore(fakeHost(userData).host);
  core.services.ticker.stop();
  expect(standing()).toBe(false);
  press("app-direction-paused-rule", (await cardUp("app-direction-paused-rule")).yes.id);
  await expect.poll(standing).toBe(true);
}, 60_000);

it("still retires a confirmed direction on its own when the task it names is done", async () => {
  const { tasks } = core.services;
  const build = seedTask(tasks, { id: "build-harbor", title: "Ship it", status: "running" });
  const asksOn = "app-directions-until";
  await firstmate(
    { op: "add", id: "until-ship", text: PATCHES, until: { task: build.key }, reason },
    { ...said, asksOn },
  );
  const { card: up, yes } = await cardUp(asksOn);
  expect(up.body).toContain(`Ends on its own when ${build.key} is done`);
  press(asksOn, yes.id);
  await expect.poll(async () => (await direction("until-ship")).confirmed).toBeDefined();
  tasks.close(build.id, { status: "done", reason: "merged", actor: "host" });
  await expect.poll(async () => (await direction("until-ship")).retired).toBe(true);
});
