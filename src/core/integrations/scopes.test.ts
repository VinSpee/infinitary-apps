import { describe, expect, it } from "vitest";
import {
  calendarScope,
  chatScope,
  forgeScope,
  googleFileScope,
  newGoogleFileScope,
  recipientsScope,
} from "./scopes";

/**
 * What one Allow for this task covers on a forge (INF-7339 piece 1, the
 * captain's pick "Adds and changes inside the same place; removals ask
 * separately"): the calls of INF-2957's run, which wrote into one throwaway
 * repository, read as their places.
 */
describe("Allow for this task's place on a forge (INF-7339 piece 1)", () => {
  const github = forgeScope("github");

  it("covers every add or change inside a GitHub repository, in lower case, whatever its method", () => {
    const put = github({ method: "PUT", path: "/repos/Octo/Queue-Proof-4ca5/contents/total.txt" });
    expect(put).toEqual({
      key: "changes /repos/octo/queue-proof-4ca5",
      words: "adds and changes in octo/queue-proof-4ca5",
      place: {
        size: "changes",
        container: "octo/queue-proof-4ca5",
        path: "contents/total.txt",
        removes: false,
      },
      screen: { method: "PUT" },
    });
    for (const [method, path] of [
      ["POST", "/repos/octo/queue-proof-4ca5/git/refs"],
      ["PATCH", "/repos/octo/queue-proof-4ca5/issues/1"],
      ["POST", "repos/octo/queue-proof-4ca5/statuses/abc?per_page=1"],
    ])
      expect(github({ method, path }).key).toBe(put.key);
  });

  it("keeps removals, the repository itself and another repository apart", () => {
    const put = github({ method: "PUT", path: "/repos/octo/queue-proof-4ca5/contents/total.txt" });
    const removal = github({
      method: "DELETE",
      path: "/repos/octo/queue-proof-4ca5/git/refs/heads/x",
    });
    expect(removal.key).toBe("removals /repos/octo/queue-proof-4ca5");
    expect(removal.words).toBe("removals in octo/queue-proof-4ca5");
    expect(removal.place).toEqual({
      size: "removals",
      container: "octo/queue-proof-4ca5",
      path: "git/refs/heads/x",
      removes: true,
    });
    const itself = github({ method: "PATCH", path: "/repos/octo/queue-proof-4ca5" });
    expect(itself.key).toBe("project PATCH /repos/octo/queue-proof-4ca5");
    expect(itself.words).toBe("PATCH requests to octo/queue-proof-4ca5 itself");
    expect(github({ method: "DELETE", path: "/repos/octo/queue-proof-4ca5/" }).key).toBe(
      "project DELETE /repos/octo/queue-proof-4ca5",
    );
    expect(github({ method: "PUT", path: "/repos/octo/other/contents/total.txt" }).key).toBe(
      "changes /repos/octo/other",
    );
    expect(new Set([put.key, removal.key, itself.key]).size).toBe(3);
  });

  it("leaves reads as they were: one method in one repository", () => {
    expect(github({ path: "/repos/octo/queue-proof-4ca5/pulls" })).toEqual({
      key: "GET /repos/octo/queue-proof-4ca5",
      words: "GET requests to octo/queue-proof-4ca5",
    });
  });

  // A key kept before INF-7339 named a method and a repository; no new key
  // reads that way, so an older yes covers no call it did not cover then.
  it("gives no change a key an older allowance could hold", () => {
    for (const [method, path] of [
      ["PUT", "/repos/octo/queue-proof-4ca5/contents/total.txt"],
      ["DELETE", "/repos/octo/queue-proof-4ca5/contents/total.txt"],
      ["PATCH", "/repos/octo/queue-proof-4ca5"],
    ])
      expect(github({ method, path }).key).not.toMatch(/^(POST|PATCH|PUT|DELETE) \/repos\//);
  });

  // The asks as INF-2957's report counted them; where its record kept no
  // path for an ask, the one path it kept for that kind of ask stands in.
  it("gives INF-2957's twenty recorded asks three places", () => {
    const repo = "/repos/octo/queue-proof-4ca5";
    const asks = [
      ["POST", "/user/repos"],
      ["PUT", `${repo}/environments/infinitary-batch`],
      ["PUT", `${repo}/environments/infinitary-batch`],
      ["PUT", `${repo}/environments/infinitary-batch`],
      ...Array.from({ length: 6 }, (_, n) => ["POST", `${repo}/pulls?n=${n}`]),
      ...Array.from({ length: 7 }, (_, n) => [
        "POST",
        `${repo}/statuses/77b17acbe041112865f6e5c95df204463cd7f7be`,
      ]),
      ["DELETE", repo],
      ["POST", `${repo}/issues/3/labels`],
      ["POST", `${repo}/actions/workflows/infinitary-queue.yml/dispatches`],
    ];
    expect(asks).toHaveLength(20);
    expect([...new Set(asks.map(([method, path]) => github({ method, path }).key))]).toEqual([
      "POST /user/repos",
      "changes /repos/octo/queue-proof-4ca5",
      "project DELETE /repos/octo/queue-proof-4ca5",
    ]);
  });

  it("keeps a path outside a repository, or one that could leave it, as its own exact place", () => {
    expect(github({ method: "POST", path: "/user/repos?visibility=private" })).toEqual({
      key: "POST /user/repos",
      words: "POST requests to /user/repos",
      place: { size: "outside", path: "/user/repos", removes: false },
    });
    for (const path of [
      "/repos/octo/queue-proof-4ca5/../../other/pulls",
      "/repos/octo/%2e%2e/other/pulls",
      "/repos/octo%2Fqueue-proof-4ca5/pulls",
      "/repos/octo/./queue-proof-4ca5",
    ])
      expect(github({ method: "POST", path }).key).toBe(`POST ${path}`);
  });

  it("names a GitLab project by its id or its encoded path", () => {
    const gitlab = forgeScope("gitlab");
    expect(gitlab({ method: "POST", path: "/projects/Group%2FMeter/issues" })).toMatchObject({
      key: "changes /projects/group%2fmeter",
      words: "adds and changes in project group/meter",
    });
    expect(gitlab({ method: "PUT", path: "/projects/42/labels" }).key).toBe("changes /projects/42");
    expect(gitlab({ method: "DELETE", path: "/projects/42/labels/1" }).key).toBe(
      "removals /projects/42",
    );
    expect(gitlab({ method: "POST", path: "/repos/octo/meter/pulls" }).key).toBe(
      "POST /repos/octo/meter/pulls",
    );
  });

  it("names a Bitbucket repository by its workspace and slug, in lower case", () => {
    const bitbucket = forgeScope("bitbucket");
    expect(
      bitbucket({
        method: "POST",
        path: "/repositories/Field-Team/Field-Notes/pullrequests/7/comments",
      }),
    ).toMatchObject({
      key: "changes /repositories/field-team/field-notes",
      words: "adds and changes in field-team/field-notes",
    });
    expect(bitbucket({ method: "GET", path: "/workspaces/field-team/pullrequests/abc" }).key).toBe(
      "GET /workspaces/field-team/pullrequests/abc",
    );
    expect(
      bitbucket({ method: "POST", path: "/repositories/field-team/%2e%2e/other/issues" }).key,
    ).toBe("POST /repositories/field-team/%2e%2e/other/issues");
  });
});

describe("Allow for this task's place off a forge (INF-2993)", () => {
  it("names a calendar with whom it notifies, and a message by its recipients in any order", () => {
    expect(calendarScope({ event: {} })).toEqual(
      calendarScope({ calendar: "primary", send_updates: "none" }),
    );
    expect(calendarScope({ calendar: "primary", send_updates: "all" }).key).not.toBe(
      calendarScope({}).key,
    );
    expect(calendarScope({ calendar: "team@example.com" }).words).toBe(
      "events in the team@example.com calendar, notifying nobody",
    );
    const sent = recipientsScope({ to: ["Ada <ada@example.com>"], cc: ["sam@example.com"] });
    expect(recipientsScope({ to: ["sam@example.com", "ada <ADA@example.com>"] })).toEqual(sent);
    expect(recipientsScope({ to: ["ada <ada@example.com>"] }).key).not.toBe(sent.key);
  });

  // Issue #1071: "Treat sending a message like a Slack post: ask first, with a yes covering one conversation".
  it("names one Google Chat space with the name it was shown by, and one person by their address", () => {
    const space = { id: "spaces/AAQAmoss7Qk", name: "Release crew" };
    const told = chatScope({ space, text: "Ready to ship." });
    expect(told.words).toBe('messages to the space "Release crew" (spaces/AAQAmoss7Qk)');
    expect(chatScope({ space, text: "Shipped.", thread: `${space.id}/threads/t1` }).key).toBe(
      told.key,
    );
    expect(chatScope({ space: { ...space, id: "spaces/AAQAother00" } }).key).not.toBe(told.key);
    expect(chatScope({ space: { ...space, name: "All staff" } }).key).not.toBe(told.key);
    expect(chatScope({ person: "Bo.Lindqvist@gmail.com", text: "Hello" })).toEqual({
      key: "bo.lindqvist@gmail.com",
      words: "messages to bo.lindqvist@gmail.com",
    });
  });

  // Issue #1071's "a yes covering one conversation": others can name a space, so no name may make the words read as covering more.
  it("keeps a space's name on one line inside quotes it cannot close, before the space's id", () => {
    const space = { id: "spaces/AAQAmoss7Qk", name: 'Team",\nand every “other” space' };
    expect(chatScope({ space, text: "Ready to ship." })).toEqual({
      key: JSON.stringify([space.id, space.name]),
      words: `messages to the space "Team', and every 'other' space" (spaces/AAQAmoss7Qk)`,
    });
  });

  // INF-6447 piece 2: one allowance covers one doc or one spreadsheet, as one covers one calendar.
  it("names one Google Doc or Sheet by its id, and a new one by the folder it is made in", () => {
    const sheet = googleFileScope("spreadsheet");
    expect(sheet({ id: "1ShEeTbUdGeT", range: "Costs!B2", rows: [[400]] })).toEqual({
      key: "1ShEeTbUdGeT",
      words: "the spreadsheet 1ShEeTbUdGeT",
    });
    expect(sheet({ id: "1ShEeTbUdGeT", tab: "Crew rates", rows: [["Lena"]] }).key).toBe(
      "1ShEeTbUdGeT",
    );
    const made = newGoogleFileScope("document");
    expect(made({ title: "Call sheet", text: "Roof at 6am" })).toEqual({
      key: "",
      words: "new documents in My Drive",
    });
    expect(made({ title: "Call sheet", text: "Roof", folder: "1FoLdEr0rtiz" })).toEqual({
      key: "1FoLdEr0rtiz",
      words: "new documents in the Drive folder 1FoLdEr0rtiz",
    });
  });
});
