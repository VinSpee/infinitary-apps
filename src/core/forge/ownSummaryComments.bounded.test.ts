import { describe, expect, it } from "vitest";
import { BATCH_STORIES_MARKER, presentationRegionMarkers } from "./presentationText";
import { readBitbucketPullComments } from "./providers/bitbucket/comments";
import { readDataCenterPullComments } from "./providers/bitbucket/dataCenterComments";
import { readPullComments } from "./providers/github/comments";

// Bounded check of which conversation comments each host's reader marks as the
// app's own (issue 2931: a batch's summary comment woke every change's
// crewmate; docs/forge.md, "Comments on a pull request", leaves out both a
// change's story comment and a batch's). The rule: a comment is the app's own
// exactly when it holds a story line anywhere or opens with the batch line, so
// a comment that quotes the batch line still reaches the crewmate.
//
// Every body of up to four of these pieces is read by each reader; the
// stand-in is the host's answer listing that one comment.

const STORY = presentationRegionMarkers("task-1").start;
const PIECES = [
  STORY,
  BATCH_STORIES_MARKER,
  "> ",
  " ",
  "\n",
  "Please keep the caption.",
  // The line's name as a person writes it in prose, without the comment around it.
  "infinitary-batch-stories",
];
const LONGEST = 4;

function bodies(): string[][] {
  let longest: string[][] = [[]];
  const all = [...longest];
  for (let length = 1; length <= LONGEST; length++) {
    longest = longest.flatMap((pieces) => PIECES.map((piece) => [...pieces, piece]));
    all.push(...longest);
  }
  return all;
}

type Reader = (body: string) => Promise<{ story?: true }[]>;

const READERS: [string, Reader][] = [
  [
    "GitHub",
    (body) =>
      readPullComments(
        async (path) =>
          path.includes("/issues/")
            ? [{ id: 1, user: { login: "maria-dev" }, author_association: "OWNER", body }]
            : [],
        "/repos/octo/invites",
        12,
        "captain",
      ),
  ],
  [
    "Bitbucket Cloud",
    (body) =>
      readBitbucketPullComments(
        async (path) =>
          path.includes("/comments")
            ? {
                values: [
                  {
                    id: 1,
                    user: { account_id: "a1", nickname: "visitor" },
                    content: { raw: body },
                  },
                ],
              }
            : { permission: "read" },
        "/repositories/field-team/field-notes",
        7,
        async () => "me",
      ),
  ],
  [
    "Bitbucket Data Center",
    (body) =>
      readDataCenterPullComments(
        async (path) =>
          path.includes("/activities")
            ? {
                isLastPage: true,
                values: [
                  {
                    action: "COMMENTED",
                    commentAction: "ADDED",
                    comment: { id: 1, version: 0, text: body, author: { name: "visitor" } },
                  },
                ],
              }
            : { values: [] },
        "/rest/api/latest/projects/PRJ/repos/app",
        "/rest/api/latest/projects/PRJ",
        7,
        async () => "jane.doe",
      ),
  ],
];

describe("the app's own summary comments", () => {
  it.each(READERS)("%s marks exactly those bodies and no other", async (_host, read) => {
    const wrong: string[] = [];
    for (const pieces of bodies()) {
      const body = pieces.join("");
      const own = pieces.includes(STORY) || pieces[0] === BATCH_STORIES_MARKER;
      const comments = await read(body);
      expect(comments).toHaveLength(1);
      if ((comments[0]?.story === true) !== own) wrong.push(body);
    }
    expect(wrong).toEqual([]);
  });
});
