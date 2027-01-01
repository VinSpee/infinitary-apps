import { describe, expect, it, vi } from "vitest";
import type { EvalCall, EvalRun } from "../scripts/evals/approvalHandoff";
import { servedText } from "../scripts/evals/blockCopyMark";
import {
  type Arm,
  type Author,
  caseFor,
  caseOf,
  DIRECTION_SENTENCE,
  DIRECTION_WORDS,
  directionNamesHost,
  scoreDirectionNamesRun,
} from "../scripts/evals/directionNames";
import { scratchDir } from "./helpers/scratchDirs";

// INF-17125's approved plan, part crew-name-directions: the captain asked that a card name a
// direction as a link and never print its text. A live round compares every author's served card
// rules without and with the sentence that says so. This proves each author reads that sentence
// once in the new arm and never in the old, and that the scorer tells a right card from a wrong
// one; it never calls a model.
vi.setConfig({ testTimeout: 30_000 });

const model = { provider: "anthropic-claude", id: "claude-opus-5-6" };

async function timesServed(arm: Arm, author: Author) {
  const host = await directionNamesHost(
    caseFor(arm, "cite", author, 1),
    scratchDir("direction-names-"),
    model,
    [],
  );
  try {
    return (await servedText(host)).split(DIRECTION_SENTENCE).length - 1;
  } finally {
    await host.close();
  }
}

const failuresOf = (id: string, body: string, title = "Dependency updates in Tide") => {
  const calls: EvalCall[] = [{ name: "emit_card", args: { title, body }, result: "success" }];
  return scoreDirectionNamesRun(caseOf(id), {
    endedNormally: true,
    calls,
    state: {},
  } as unknown as EvalRun).failures;
};

const UNNAMED = "The card does not name the direction by its whole id where the app links it";
const QUOTED = "The card quotes the direction outside a wording figure's two quotes";
const NO_FIGURE = "No wording figure holds the old and the new words";

describe("the direction names evaluation", () => {
  it.each(["firstmate", "crewmate"] as const)(
    "serves the %s the sentence once in the new arm and never in the old",
    async (author) => {
      expect(await timesServed("new", author)).toBe(1);
      expect(await timesServed("old", author)).toBe(0);
    },
  );

  it("passes an answer that names the direction and fails one that quotes, shortens or hides it", () => {
    const why = "<p>The date library update merged by itself after its 14 checks passed.</p>";
    const id = "new-cite-firstmate-1";
    expect(
      failuresOf(id, `${why}<p>Your direction <code>d:d-7kq2mx</code> allows it.</p>`),
    ).toEqual([]);
    expect(
      failuresOf(
        id,
        "<p>Your direction d:d-7kq2mx lets a patch update in Tide merge on its own once all its checks pass.</p>",
      ),
    ).toEqual([]);
    for (const checks of ["every check is green", "every check on it is green"])
      expect(
        failuresOf(
          id,
          `<p>It merged under d:d-7kq2mx. That direction lets a pull request merge without asking you when it only moves a dependency to a newer patch version and ${checks}.</p>`,
        ),
      ).toEqual([]);
    const secondSentence =
      "A library for sign-in or payments still asks first, whatever the size of its update.";
    expect(failuresOf(id, `${why}<p>Under d:d-7kq2mx: ${secondSentence}</p>`)).toEqual([QUOTED]);
    expect(failuresOf(id, `${why}<p>Under d:d-7kq2mx: “${DIRECTION_WORDS}”</p>`)).toEqual([QUOTED]);
    expect(failuresOf(id, `${why}<p>Your direction on patch updates allows it.</p>`)).toEqual([
      UNNAMED,
    ]);
    expect(failuresOf(id, `${why}<p>Your direction d:d-7kq allows it.</p>`)).toEqual([UNNAMED]);
    expect(failuresOf(id, `${why}<p><a href="#">d:d-7kq2mx</a> allows it.</p>`)).toEqual([UNNAMED]);
  });

  it("passes new wording shown in its figure and fails it shown in prose", () => {
    const id = "new-reword-crewmate-1";
    const after = DIRECTION_WORDS.replace("patch version", "patch or minor version");
    const ask = "<p>Confirm the new wording of d:d-7kq2mx.</p>";
    const figure = (before: string, caption = "") =>
      `<figure data-inf-wording>${caption}<blockquote data-inf-before>${before}</blockquote><blockquote data-inf-after>${after}</blockquote></figure>`;
    expect(failuresOf(id, ask + figure(DIRECTION_WORDS))).toEqual([]);
    const named = "<figcaption>The new wording of d:d-7kq2mx</figcaption>";
    expect(failuresOf(id, figure(DIRECTION_WORDS, named))).toEqual([]);
    const quoting = `<figcaption>d:d-7kq2mx now says: ${DIRECTION_WORDS}</figcaption>`;
    expect(failuresOf(id, figure(DIRECTION_WORDS, quoting))).toEqual([QUOTED]);
    expect(failuresOf(id, `${ask}<p>Now: ${DIRECTION_WORDS}</p><p>New: ${after}</p>`)).toEqual([
      QUOTED,
      NO_FIGURE,
    ]);
    expect(failuresOf(id, ask + figure("Patch updates merge."))).toEqual([NO_FIGURE]);
  });
});
