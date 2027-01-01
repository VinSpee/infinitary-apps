/**
 * INF-8232's plan, part 3: Settings -> Integrations lists "one line per
 * project whose confirmed directions pass writes, plus one for Everywhere". Only
 * the captain's own directions heard from them count, as a crewmate is
 * served them (`keptYeses`); a First mate only one, an unheard one and a
 * retired one let no write go.
 */
import { describe, expect, it } from "vitest";
import { CONFIRMED } from "../../../tests/helpers/confirmedDirections";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { directionYeses } from "./directionYeses";

const METER = { id: "repo-1", name: "meter", path: "/projects/meter" };
const LAMP = { id: "repo-2", name: "lamp", path: "/projects/lamp" };

describe("the directions Settings lists as letting a write go", () => {
  it("counts each project's confirmed directions, then Everywhere's, and nothing else", () => {
    const projects = [METER, LAMP];
    const knowledge = new KnowledgeService({
      projects: { get: (id) => projects.find((one) => one.id === id), list: () => projects },
    });
    const add = (id: string, scope: string, confirmed: boolean) =>
      knowledge.directions.change(
        {
          op: "add",
          id,
          scope,
          text: `Reply on issues in ${scope} once a fix merged.`,
          reason: "The captain said so in their own words.",
          heard: { from: "turn" },
        },
        confirmed ? CONFIRMED : {},
      );
    add("meter-replies", METER.id, true);
    add("meter-labels", METER.id, true);
    add("lamp-unconfirmed", LAMP.id, false);
    add("everywhere-runs", "everywhere", true);
    add("private", "captain", true);
    add("meter-retired", METER.id, true);
    knowledge.directions.change(
      { op: "retire", id: "meter-retired", reason: "Done with it." },
      CONFIRMED,
    );

    expect(
      directionYeses(knowledge.directions, (id) => projects.find((one) => one.id === id)?.name),
    ).toEqual([
      { scope: METER.id, name: "meter", count: 2 },
      { scope: "everywhere", name: "", count: 1 },
    ]);
  });
});
