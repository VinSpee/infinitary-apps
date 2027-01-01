/**
 * What a trial of GitHub's review reads of a past version (docs/outside-intake.md, "A trial"). The
 * intent is INF-20364's approved plan, a review "scored on versions the crew already answered":
 * nothing said, labeled, closed, renamed, pushed or merged after a version's moment reaches a
 * reader, since that would show it the answer.
 */

import { describe, expect, it } from "vitest";
import type { Objects } from "../scripts/intake/basics";
import { MOST_RELATED, relatedText, relatedTo } from "../scripts/intake/review/related";
import {
  asItStood,
  beforeReplaced,
  openAt,
  othersAt,
  owedThen,
  readVersions,
} from "../scripts/intake/review/trial";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import { HEAD } from "./helpers/outsideReview";
import { AUTHOR, CREWMATE_LINE, MAINTAINER } from "./helpers/turnWorld";

const MOMENT = Date.parse("2026-12-20T15:00:00Z");
/** GitHub's time `minutes` after the moment, before it when negative. */
const at = (minutes: number) => new Date(MOMENT + minutes * 60_000).toISOString();

type Text = { node_id: string; body: string; updated_at?: string };
type Event = {
  event: string;
  created_at: string;
  label?: object;
  rename?: object;
  dismissed_review?: object;
};

/** Pull request 50 and issue 40, which it closes, with GitHub's own fields and dates. */
function world() {
  const comment = (id: number, minutes: number, user: object, body: string) => ({
    id,
    node_id: `C${id}`,
    user,
    body,
    author_association: user === MAINTAINER ? "OWNER" : "NONE",
    created_at: at(minutes),
    updated_at: at(minutes),
    html_url: `https://github.com/infinitary-labs/infinitary-apps/pull/50#issuecomment-${id}`,
  });
  const state = {
    pull: {
      number: 50,
      node_id: "P50",
      user: AUTHOR,
      title: "fix: close an idle reader sooner",
      body: "Closes #40",
      state: "open",
      merged_at: null as string | null,
      created_at: at(-90),
      closed_at: null as string | null,
      head: { sha: HEAD },
    },
    issues: {
      40: {
        number: 40,
        node_id: "I40",
        title: "An idle reader stays open",
        body: "It stays for a minute.",
        state: "open",
        labels: [{ name: "bug" }],
        created_at: at(-100),
      },
    } as Record<number, Text & { created_at: string; [field: string]: unknown }>,
    comments: [comment(1, -60, AUTHOR, "Ready for a look.")],
    // GitHub's answer for a review holds no time of an edit.
    reviews: [
      {
        id: 5,
        node_id: "R5",
        user: MAINTAINER,
        author_association: "OWNER",
        body: "Please clear the timer first.",
        state: "CHANGES_REQUESTED",
        submitted_at: at(-70),
      },
    ] as (Text & { state: string; [field: string]: unknown })[],
    inline: [] as object[],
    events: {
      50: [{ event: "labeled", created_at: at(-80), label: { name: "waiting on author" } }],
      40: [{ event: "labeled", created_at: at(-95), label: { name: "bug" } }],
    } as Record<number, Event[]>,
    edits: {} as Record<string, { at: number; text: string }[]>,
    comment,
  };
  const paths = (): Record<string, unknown> => ({
    "/{repo}/pulls/50": state.pull,
    "/{repo}/issues/50/comments?per_page=100": state.comments,
    "/{repo}/pulls/50/reviews?per_page=100": state.reviews,
    "/{repo}/pulls/50/comments?per_page=100": state.inline,
    "/{repo}/issues/50/timeline?per_page=100": state.events[50],
    "/{repo}/issues/40/timeline?per_page=100": state.events[40],
    "/{repo}/issues/70/timeline?per_page=100": [],
    "/{repo}/issues/40": state.issues[40],
    "/{repo}/issues/70": state.issues[70],
    "/{repo}/pulls?state=all&per_page=100": [state.pull],
    [`/{repo}/commits/${HEAD}`]: { author: AUTHOR },
  });
  const read = async (path: string) => {
    const found = paths()[path];
    if (found) return structuredClone(found) as never;
    throw Object.assign(new Error(path), { status: 404 });
  };
  return {
    state,
    gh: { calls: 0, read, readAll: read } as GitHubReader,
    edits: async (id: string) => state.edits[id] ?? [],
  };
}
type State = ReturnType<typeof world>["state"];

/** GitHub's edit history dates a text's first words by when it was written. */
const edit = (state: State, text: Text & { created_at: string }, body: string) => {
  state.edits[text.node_id] = [
    { at: MOMENT + 5 * 60_000, text: body },
    { at: Date.parse(text.created_at), text: text.body },
  ];
  Object.assign(text, { body, updated_at: at(5) });
};

/** Everything that can happen to them after the moment, and what would give the answer away. */
const LATER: Record<string, (state: State) => void> = {
  "the crew's answer": (state) =>
    state.comments.push(state.comment(2, 1, MAINTAINER, "Accepted, thank you.")),
  "a comment's edit": (state) => edit(state, state.comments[0]!, "Ready, all asked is done."),
  "the description's edit": (state) => edit(state, state.pull, "Closes #40 and #70"),
  "a new title": (state) => {
    state.events[50]!.push({
      event: "renamed",
      created_at: at(6),
      rename: { from: state.pull.title, to: "fix: as the review asked" },
    });
    state.pull.title = "fix: as the review asked";
  },
  "a yes on the pull request": (state) =>
    state.events[50]!.push(
      { event: "unlabeled", created_at: at(7), label: { name: "waiting on author" } },
      { event: "labeled", created_at: at(7), label: { name: "accepted" } },
    ),
  "a push": (state) => {
    state.pull.head.sha = "c".repeat(40);
  },
  "its merge": (state) => {
    Object.assign(state.pull, { state: "closed", merged_at: at(20), closed_at: at(20) });
    state.events[50]!.push({ event: "closed", created_at: at(20) });
  },
  "an earlier review's edit": (state) => {
    const review = state.reviews[0]!;
    state.edits[review.node_id] = [
      { at: MOMENT + 5 * 60_000, text: "Withdrawn: the timer is cleared already." },
      { at: MOMENT - 70 * 60_000, text: review.body },
    ];
    review.body = "Withdrawn: the timer is cleared already.";
  },
  "an earlier review's dismissal": (state) => {
    state.reviews[0]!.state = "DISMISSED";
    state.events[50]!.push({
      event: "review_dismissed",
      created_at: at(9),
      dismissed_review: { review_id: 5, state: "changes_requested" },
    });
  },
  "a review": (state) =>
    state.reviews.push({
      id: 3,
      node_id: "R3",
      user: MAINTAINER,
      author_association: "OWNER",
      body: "One change, please.",
      state: "CHANGES_REQUESTED",
      submitted_at: at(8),
    }),
  // GitHub dates a line by its draft, which was private until its review was submitted.
  "a review's lines": (state) => {
    const line = { ...state.comment(4, -2, MAINTAINER, "Drafted."), pull_request_review_id: 6 };
    state.inline.push(line, state.comment(7, 8, MAINTAINER, "Clear the timer first."));
    state.reviews.push({
      id: 6,
      node_id: "R6",
      user: MAINTAINER,
      author_association: "OWNER",
      body: "",
      state: "COMMENTED",
      submitted_at: at(8),
    });
  },
  "a yes on its issue": (state) => {
    (state.issues[40]!.labels as object[]).push({ name: "accepted" });
    state.events[40]!.push({
      event: "labeled",
      created_at: at(3),
      label: { name: "accepted" },
    });
  },
  "its issue closed": (state) => {
    state.issues[40]!.state = "closed";
    state.events[40]!.push({ event: "closed", created_at: at(20) });
  },
  "its issue's edit": (state) => edit(state, state.issues[40]!, "Fixed by #50."),
  "a new issue": (state) => {
    state.issues[70] = { number: 70, node_id: "I70", title: "New", body: "", created_at: at(4) };
  },
};

const version = readVersions(`50@${HEAD}@first@${at(0).replace(".000", "")}`)[0]!;

/** All a trial's list step reads of GitHub for one version. */
async function seen({ gh, edits }: ReturnType<typeof world>) {
  const then = asItStood(gh, edits, version);
  const path = "?per_page=100";
  return {
    pull: await then.read("/{repo}/pulls/50"),
    comments: await then.readAll(`/{repo}/issues/50/comments${path}`),
    reviews: await then.readAll(`/{repo}/pulls/50/reviews${path}`),
    inline: await then.readAll(`/{repo}/pulls/50/comments${path}`),
    issue: await then.read("/{repo}/issues/40"),
    unfiled: await then.read("/{repo}/issues/70").catch(({ status }) => status),
    owed: await owedThen(gh, version),
    open: openAt((await gh.readAll("/{repo}/pulls?state=all&per_page=100")) as never, MOMENT),
  };
}

describe("a trial over past versions", () => {
  it("reads the same whatever happened after the version's moment, in every combination", async () => {
    const acts = Object.entries(LATER);
    const untouched = await seen(world());
    expect(untouched).toMatchObject({
      pull: { title: "fix: close an idle reader sooner", body: "Closes #40", head: { sha: HEAD } },
      comments: [{ body: "Ready for a look." }],
      reviews: [{ body: "Please clear the timer first.", state: "CHANGES_REQUESTED" }],
      inline: [],
      issue: { state: "open", labels: [{ name: "bug" }], body: "It stays for a minute." },
      unfiled: 404,
      owed: { item: { labels: ["waiting on author"] }, owed: { accepted: false, kind: "first" } },
      open: [{ number: 50 }],
    });
    for (let chosen = 1; chosen < 2 ** acts.length; chosen++) {
      const now = world();
      const happened = acts.filter((_, index) => chosen & (1 << index));
      for (const [, act] of happened) act(now.state);
      const got = await seen(now);
      // The other pull requests' titles are GitHub's newest, the one word a trial cannot date cheaply,
      // and `othersAt` takes each one's version then from its version now, as the next test shows.
      const { title, head } = untouched.open[0]!;
      got.open = got.open.map((each) => ({ ...each, title, head }));
      if (JSON.stringify(got) !== JSON.stringify(untouched))
        expect(got, happened.map(([name]) => name).join(", ")).toEqual(untouched);
    }
  }, 60_000);

  // Another pull request for the same issue, whose words, answers and code a reader may open.
  it("shows another pull request as it stood, whatever happened to it since, in every combination", async () => {
    const [BASE, THEN, OF_MAIN] = ["a", "d", "9"].map((letter) => letter.repeat(40)) as [
      string,
      string,
      string,
    ];
    /** Git's commits by when each was made: one of `main`'s was made before the moment and merged since. */
    const history = () => {
      const commits = new Map([
        [BASE, { minutes: -100, parents: [] as string[] }],
        [THEN, { minutes: -50, parents: [BASE] }],
        [OF_MAIN, { minutes: -5, parents: [BASE] }],
      ]);
      const commit = (minutes: number, ...parents: string[]) => {
        const sha = String(commits.size).padStart(40, "e");
        commits.set(sha, { minutes, parents });
        return sha;
      };
      /** What a commit holds: itself and all before it, or its own line alone. */
      const held = (sha: string, along = Number.POSITIVE_INFINITY): string[] => [
        sha,
        ...commits
          .get(sha)!
          .parents.slice(0, along)
          .flatMap((each) => held(each, along)),
      ];
      return { commits, commit, held, main: OF_MAIN };
    };
    /** Git's answers over those commits. */
    const objectsOf = (git: ReturnType<typeof history>) =>
      ({
        read: async (command: string, ...args: string[]) => {
          if (command === "rev-list" && args[0] === "-1") {
            const before = Date.parse(args[1]!.replace("--before=", ""));
            const along = args.includes("--first-parent") ? 1 : undefined;
            const without = new Set(args.includes("^HEAD") ? git.held(git.main) : []);
            const made = (sha: string) => MOMENT + git.commits.get(sha)!.minutes * 60_000;
            return (
              git
                .held(args.find((arg) => git.commits.has(arg))!, along)
                .filter((sha) => !without.has(sha) && made(sha) <= before)
                .toSorted((one, two) => made(two) - made(one))[0] ?? ""
            );
          }
          if (command === "rev-list") return "3";
          if (command === "merge-base") return BASE;
          if (args.includes("diff"))
            return `@@ -1 +1 @@\n-export const WAIT = 60;\n+export const WAIT = ${args.find((arg) => arg !== BASE && git.commits.has(arg))};\n`;
          return "";
        },
        // A commit on main's own line changes nothing beside main.
        changes: async (_: string, head: string) =>
          git.held(git.main, 1).includes(head)
            ? []
            : [
                {
                  path: "src/core/reader.ts",
                  mode: "100644",
                  oid: `1${head.slice(1)}`,
                  status: "M",
                },
              ],
        files: async () => [{ path: "src/core/reader.ts", mode: "100644", oid: "2".repeat(40) }],
        fetch: async () => undefined,
        blobs: async (oids: string[]) => new Map(oids.map((oid) => [oid, Buffer.from("text\n")])),
      }) as unknown as Objects;
    /** GitHub's event on an issue that a pull request names. */
    const naming = (number: number, minutes: number) => {
      const repository = { full_name: "infinitary-labs/infinitary-apps" };
      const source = { issue: { number, pull_request: {}, repository } };
      return { event: "cross-referenced", created_at: at(minutes), source } as Event;
    };
    /** One closed before the moment, which shares no code: the first to go when newer ones crowd in. */
    const closed = { state: "closed", created_at: at(-80), closed_at: at(-70) };
    const start = () => {
      const { state } = world();
      const other = {
        pull: {
          number: 60,
          node_id: "P60",
          user: AUTHOR,
          title: "fix: end an idle reader",
          body: "Closes #40 too",
          state: "open",
          merged_at: null as string | null,
          created_at: at(-60),
          closed_at: null as string | null,
          head: { sha: THEN },
        },
        comments: [
          state.comment(
            601,
            -30,
            MAINTAINER,
            `${CREWMATE_LINE}\n\nThe order of lines stays as it is.`,
          ),
        ],
        events: [] as Event[],
        /** What names issue 40. */
        named: [naming(60, -60), naming(55, -80)],
        listed: [60],
        git: history(),
        /** The pushes that replaced its commits. */
        replaced: [] as { at: number; before: string }[],
      };
      return { state, other };
    };
    type Other = ReturnType<typeof start>;
    const MAIN_FIRST = "main merged into it, as the first of the two";
    const SINCE_THEN: Record<string, (now: Other) => void> = {
      "a push": ({ other: { git, pull } }) => {
        pull.head.sha = git.commit(2, pull.head.sha);
      },
      "a rebase": ({ other: { git, pull, replaced } }) => {
        replaced.push({ at: MOMENT + 9 * 60_000, before: pull.head.sha });
        pull.head.sha = git.commit(9, git.main);
      },
      "main merged into it": ({ other: { git, pull } }) => {
        pull.head.sha = git.commit(10, pull.head.sha, git.main);
      },
      [MAIN_FIRST]: ({ other: { git, pull } }) => {
        pull.head.sha = git.commit(11, git.main, pull.head.sha);
      },
      "a later rebase": ({ other: { git, pull, replaced } }) => {
        replaced.push({ at: MOMENT + 12 * 60_000, before: pull.head.sha });
        pull.head.sha = git.commit(12, git.main);
      },
      "the crew's answer": ({ state, other }) =>
        void other.comments.push(
          state.comment(602, 3, MAINTAINER, `${CREWMATE_LINE}\n\nMerged, thank you.`),
        ),
      "an answer's edit": ({ state, other }) =>
        edit(state, other.comments[0]!, `${CREWMATE_LINE}\n\nTake the new order.`),
      "its description's edit": ({ state, other }) => edit(state, other.pull, "Replaced by #50"),
      "a new title": ({ other }) => {
        other.events.push({
          event: "renamed",
          created_at: at(6),
          rename: { from: other.pull.title, to: "fix: done in #50" },
        });
        other.pull.title = "fix: done in #50";
      },
      "its merge": ({ other }) => {
        other.git.main = other.git.commit(20, other.git.main, other.pull.head.sha);
        Object.assign(other.pull, { state: "closed", merged_at: at(20), closed_at: at(20) });
        other.events.push({ event: "closed", created_at: at(20) });
      },
      // As many as a reading gets, so that one alone would push the older one out.
      "new pull requests for the same issue": ({ other }) => {
        for (let number = 70; number < 70 + MOST_RELATED; number++) {
          other.listed.push(number);
          other.named.push(naming(number, 4));
        }
      },
    };
    const files = async ({ state, other }: Other) => {
      const paths: Record<string, unknown> = {
        "/{repo}/pulls/60": other.pull,
        "/{repo}/issues/60/comments?per_page=100": other.comments,
        "/{repo}/issues/60/timeline?per_page=100": other.events,
        "/{repo}/issues/40/timeline?per_page=100": other.named,
        [`/{repo}/collaborators/${MAINTAINER.login}/permission`]: { permission: "admin" },
      };
      const since = { state: "open", created_at: at(4), closed_at: null, head: { sha: THEN } };
      for (const number of [55, ...other.listed.filter((each) => each !== 60)]) {
        const dates = number === 55 ? { ...closed, head: { sha: THEN } } : since;
        const text = { number, node_id: `P${number}`, title: `fix: ${number}`, body: "" };
        paths[`/{repo}/pulls/${number}`] = { ...other.pull, merged_at: null, ...text, ...dates };
        paths[`/{repo}/issues/${number}/comments?per_page=100`] = [];
        paths[`/{repo}/issues/${number}/timeline?per_page=100`] =
          number === 55 ? [{ event: "closed", created_at: closed.closed_at }] : [];
      }
      const read = async (path: string) => {
        if (paths[path]) return structuredClone(paths[path]) as never;
        throw Object.assign(new Error(path), { status: 404 });
      };
      const gh = { calls: 0, read, readAll: read } as GitHubReader;
      const edits = async (id: string) => state.edits[id] ?? [];
      const replaced = async () => new Map([[60, other.replaced]]);
      const listed = other.listed.map((number) =>
        number === 60 ? other.pull : { ...other.pull, number, created_at: at(4) },
      );
      const open = await beforeReplaced(replaced, openAt(listed, MOMENT), MOMENT);
      const related = await relatedTo({
        gh: asItStood(gh, edits, version),
        objects: objectsOf(other.git),
        main: BASE,
        project: "infinitary-labs/infinitary-apps",
        number: 50,
        // A reply can hold a number that no pull request had yet.
        named: [70],
        issues: [40],
        paths: ["src/core/reader.ts"],
        others: othersAt({ gh, edits, replaced, objects: objectsOf(other.git), open, at: MOMENT }),
        crewmateLine: CREWMATE_LINE,
      });
      return related.map((each) => relatedText(each, "f00d")).join("\n");
    };
    const untouched = await files(start());
    for (const held of [
      "Pull request #60, open.",
      "Pull request #55, closed.",
      "it names #40 too",
      "it changes 1 of the same code files",
      "fix: end an idle reader",
      "Closes #40 too",
      "The order of lines stays as it is.",
      `+1| export const WAIT = ${THEN};`,
    ])
      expect(untouched).toContain(held);
    /** The same words and answers, with none of its code: what a reader gets when git lost its line. */
    const codeless = untouched
      .replace(", and it changes 1 of the same code files", "")
      .replace(/--- f00d files both change\n.*?--- f00d end\n\n/s, "")
      .replace(/--- f00d change\n.*?--- f00d end/s, "Not shown: it changes nothing.");
    const acts = Object.entries(SINCE_THEN);
    for (let chosen = 1; chosen < 2 ** acts.length; chosen++) {
      const now = start();
      const happened = acts.filter((_, index) => chosen & (1 << index));
      for (const [, act] of happened) act(now);
      // Once main holds such a branch whole, git no longer tells its line from main's.
      const names = happened.map(([name]) => name);
      const lost =
        names.includes(MAIN_FIRST) && names.includes("its merge") && !now.other.replaced.length;
      expect(await files(now), names.join(", ")).toBe(lost ? codeless : untouched);
    }
  }, 60_000);

  it("refuses a path nobody said how to date, and words GitHub no longer keeps", async () => {
    const { gh, state } = world();
    edit(state, state.pull, "Later words");
    const then = asItStood(gh, async () => [{ at: MOMENT - 1, text: null as never }], version);
    // GitHub never dates which account a commit is linked to; a branch's name would read today's main.
    expect(await then.read(`/{repo}/commits/${HEAD}`)).toEqual({ author: AUTHOR });
    await expect(then.read("/{repo}/commits/main")).rejects.toThrow("does not read");
    await expect(then.readAll("/{repo}/issues/50/events?per_page=100")).rejects.toThrow(
      "does not read",
    );
    await expect(then.read("/{repo}/pulls/50")).rejects.toThrow("does not say what a text held");
    for (const odd of [
      "50",
      `50@${HEAD}@first`,
      `50@abc@first@${at(0)}`,
      `50@${HEAD}@pass@${at(0)}`,
    ])
      expect(() => readVersions(odd)).toThrow("Not a past version");
  });
});
