import { CLOUD } from "@shared/runsIn";
import { describe, expect, it, vi } from "vitest";
import { automaticCloudCrew } from "../../../tests/helpers/automaticCloudCrew";
import { BOAT } from "../../../tests/helpers/cloudCrew";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { cloudAskCardId } from "./cloudHold";

/**
 * Automatic with a cloud sandbox as one more place, from the approved plan:
 * work goes there "only where a direction of yours says so"; "If the limit is
 * used up or the yes is missing, Automatic picks a computer"; "Run on a
 * computer ... stops asking about that project until you bring it up"; and a
 * pick never changes the task's model.
 */

fakeCrewTimersEachTest();

/** The direction as a quote holds it, with no full stop. */
const QUOTE = "Code-only work runs in a cloud sandbox";

type Crew = ReturnType<typeof automaticCloudCrew>;
const start = async (h: Crew, id: string) => {
  await h.supervisor.starts.dispatchQueuedTask(id);
  await vi.waitFor(() => expect(h.sessionSpecs.length).toBeGreaterThan(0));
  await tick();
};
const row = (h: Crew, id: string) => {
  const task = h.tasks.get(id);
  return task && h.supervisor.placement.runsOnFact(task);
};

describe("a task on Automatic that a standing direction sends to a cloud sandbox", () => {
  it("starts there with a yes, on the model it had, and its Runs on row quotes the direction", async () => {
    const h = automaticCloudCrew();
    h.accounts().allow([BOAT.id], ["tides"]);
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    expect(h.opened).toEqual(["links"]);
    const task = h.tasks.get("links");
    expect(task).toMatchObject({ runsIn: CLOUD, deviceId: null });
    expect(task?.placement?.snapshot).toMatchObject({
      computerId: CLOUD,
      picked: { direction: QUOTE },
      model: { provider: "openai-codex", id: "gpt-6.1-sol" },
    });
    expect(h.sessionSpecs[0]?.model).toMatchObject({ id: "gpt-6.1-sol" });
    expect(row(h, "links")).toMatchObject({
      label: "Cloud sandbox",
      reason: expect.stringContaining(QUOTE),
    });
    expect(h.ask()).toBeUndefined();
  });

  it("runs on a computer while one card asks, and Allow sends the next one there", async () => {
    const h = automaticCloudCrew();
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    expect(h.opened).toEqual([]);
    expect(h.waits("links")).toBeUndefined();
    expect(h.ask()?.body).toBe(
      `<p>Your standing direction “${QUOTE}” would send “Repair links in the docs” there. Until you say yes, tasks like it run on a computer.</p>` +
        "<p>A yes also covers this project’s later tasks.</p>" +
        "<p>All projects together stop at $10 a month there, which is about 200 tasks.</p>" +
        "<p>Run on a computer also stops Automatic asking about this project, until another of your directions sends work there.</p>",
    );
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "allow");
    await tick();
    expect(h.ask()).toBeUndefined();
    h.queue("typos", "Fix typos");
    await h.supervisor.starts.dispatchQueuedTask("typos");
    await vi.waitFor(() => expect(h.opened).toEqual(["typos"]));
    expect(h.tasks.get("links")?.runsIn).not.toBe(CLOUD);
  });

  it("asks no more about the project after Run on a computer, a restart included, until another direction sends work there", async () => {
    const h = automaticCloudCrew();
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    await tick();
    h.compareAfresh();
    h.queue("typos", "Fix typos");
    await h.supervisor.starts.dispatchQueuedTask("typos");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));
    expect(h.ask()).toBeUndefined();
    expect(h.opened).toEqual([]);

    h.directions[0] = "Every docs task runs in a cloud sandbox.";
    h.queue("title", "Shorten the title");
    await h.supervisor.starts.dispatchQueuedTask("title");
    await vi.waitFor(() => expect(h.ask()?.body).toContain("Every docs task"));
  });

  it("still asks after a restart, and once the task it names closes the card goes", async () => {
    const h = automaticCloudCrew();
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    const next = h.relaunched();
    next.starts.cloud.refresh();
    expect([...next.cards.values()].map(({ id }) => id)).toContain(cloudAskCardId("tides"));
    h.tasks.close("links", { status: "done", reason: "answered", actor: "host" });
    next.starts.cloud.refresh();
    expect([...next.cards.values()].map(({ id }) => id)).not.toContain(cloudAskCardId("tides"));
  });
});

describe("a task on Automatic that no sandbox takes", () => {
  it.each<[string, (h: Crew) => void, boolean]>([
    ["no provider is connected", (h) => h.store.remove(BOAT.id), false],
    [
      "the provider is paused",
      (h) => {
        h.account.paused = true;
      },
      false,
    ],
    [
      "its monthly limit has no room",
      (h) => h.store.setLimits(BOAT.id, { limitUsd: 0.001 }),
      false,
    ],
    [
      "its Use on leaves the project out",
      (h) => {
        h.account.served = false;
      },
      false,
    ],
    ["no direction applies", (h) => h.directions.splice(0), false],
    [
      "the model finds the sandbox lacks what it needs",
      (h) => {
        h.says.can = "no";
      },
      true,
    ],
    [
      "the direction does not cover it",
      (h) => {
        h.says.direction = "none";
      },
      true,
    ],
    [
      "the direction uses the sandbox last and this computer has room",
      (h) => {
        h.says.direction = "last";
      },
      true,
    ],
  ])("starts on a computer at once and asks nothing where %s", async (_, stop, offered) => {
    const h = automaticCloudCrew();
    h.accounts().allow([BOAT.id], ["tides"]);
    stop(h);
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    expect(h.opened).toEqual([]);
    expect(h.tasks.get("links")?.runsIn).not.toBe(CLOUD);
    expect(h.waits("links")).toBeUndefined();
    expect(h.ask()).toBeUndefined();
    expect(h.asked.some(({ sandbox }) => sandbox)).toBe(offered);
  });

  it("goes to a computer when the sandbox it was picked for refuses it before it began", async () => {
    const h = automaticCloudCrew();
    h.accounts().allow([BOAT.id], ["tides"]);
    let answer = () => {};
    h.slow.answer = new Promise((resolve) => {
      answer = resolve;
    });
    h.queue("links", "Repair links in the docs");
    const starting = h.supervisor.starts.dispatchQueuedTask("links");
    await vi.waitFor(() =>
      expect(h.tasks.get("links")?.placement?.snapshot.computerId).toBe(CLOUD),
    );
    h.account.paused = true;
    answer();
    await starting;
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    expect(h.opened).toEqual([]);
    expect(h.tasks.get("links")?.placement?.snapshot.computerId).toBeNull();
  });
});
