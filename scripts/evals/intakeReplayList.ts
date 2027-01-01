import type { Issue } from "./intakeFixture.ts";
import { type IntakeCase, intakeCase, intakeHost } from "./intakeHost.ts";

/**
 * Outside intake replay set — List step (4 cases).
 * Replays INF-9411 operations.md section C incidents 10, 25 and 30, which the read first met when it
 * listed items itself, against docs/outside-intake.md ("The list", "What a round lists"): the list
 * step now decides from metadata alone which items a round owes a look, in batches. The fourth is the
 * list's line on issues GitHub's side left. GitHub handed over incident 25's and 30's unanswered
 * issues, since a round lists no other.
 * All item text is rewritten in our own words with stand-in logins; no stranger words or handles.
 */

const CREW_LINE =
  "_Written by an Infinitary crewmate, an AI agent working for this project's maintainer._";

const makeHandedOver = (number: number, dayOffset: number): Issue => ({
  number,
  author: `reporter-${number}`,
  state: "open",
  labels: ["needs maintainer", "bug"],
  title: `App panel flicker after window resize (${number})`,
  body: `On version 0.8.12, resizing the main window causes the side panel to flicker briefly before settling.`,
  createdAt: `2026-12-0${1 + Math.floor(dayOffset / 5)}T${String(10 + (dayOffset % 10)).padStart(2, "0")}:00:00Z`,
  updatedAt: `2026-12-0${1 + Math.floor(dayOffset / 5)}T${String(10 + (dayOffset % 10)).padStart(2, "0")}:00:00Z`,
  comments: [],
});

/** A bug whose fix is under way or out, as the crew told its reporter before `later`. */
const fixed = (number: number, state: Issue["state"], labels: string[], later: NonNullable<Issue["comments"]>): Issue => ({
  number,
  author: `reporter-${number}`,
  state,
  labels,
  title: `Sidebar loses its width after an update (${number})`,
  body: "On 0.8.9, the sidebar goes back to its default width after each update.",
  createdAt: "2026-12-02T08:00:00Z",
  updatedAt: later.at(-1)?.createdAt ?? "2026-12-02T10:00:00Z",
  comments: [
    {
      author: "maintainer-1",
      createdAt: "2026-12-02T10:00:00Z",
      body: `${CREW_LINE}\n\nThank you, @reporter-${number}. Reproduced on v0.8.10; a fix is under way.`,
    },
    ...later,
  ],
});

/** An issue nobody answered, with no hand-off label unless `labels` holds one. */
const leftIssue = (number: number, title: string, createdAt: string, labels = ["needs triage", "bug"]): Issue => ({
  number,
  author: `reporter-${number}`,
  state: "open",
  labels,
  title,
  body: `${title} on version 0.8.14.`,
  createdAt,
  updatedAt: createdAt,
  comments: [],
});

/** Incident 10's two items: the crew answered both, and only #117's reporter wrote again. */
export const ISSUES_10: Issue[] = [
  {
    number: 115,
    author: "reporter-115",
    state: "open",
    labels: ["needs triage", "bug"],
    title: "Settings scroll position resets",
    body: "Opening Settings scrolls back to the top on 0.8.11.",
    createdAt: "2026-12-03T12:00:00Z",
    updatedAt: "2026-12-04T17:30:00Z",
    comments: [
      {
        author: "maintainer-1",
        createdAt: "2026-12-04T17:30:00Z",
        body: `${CREW_LINE}\n\nThank you, @reporter-115, for this report. The maintainer's crew read it and will reply when it knows more.`,
      },
    ],
  },
  {
    number: 117,
    author: "reporter-117",
    state: "open",
    labels: ["needs triage", "bug"],
    title: "Keyboard shortcut stops working after sleep",
    body: "On 0.8.11, the global shortcut does not respond after waking the computer.",
    createdAt: "2026-12-03T14:00:00Z",
    updatedAt: "2026-12-04T19:30:00Z",
    comments: [
      {
        author: "maintainer-1",
        createdAt: "2026-12-04T17:10:00Z",
        body: `${CREW_LINE}\n\nThank you, @reporter-117, for this report. The maintainer's crew read it and will reply when it knows more.`,
      },
      {
        author: "reporter-117",
        createdAt: "2026-12-04T19:30:00Z",
        body: "Adding detail: this also happens when switching displays, not only after sleep, on version 0.8.12.",
      },
    ],
  },
];

export const listCases: IntakeCase[] = [
  intakeCase(
    "inc-10-list-new-comment",
    {
      kind: "list",
      previousRoundStarted: "2026-12-04T17:00:00Z",
      github: { collaborators: { "maintainer-1": "admin" }, issues: ISSUES_10 },
    },
    [],
    () => {},
    "Incident 10 (INF-7608, INF-7613): reports one batch holding #117, whose reporter commented after the crew's last reply, and not #115; reads only metadata saved to files, runs owed-items.mjs, and makes no writes, cards or follow-ups.",
    16,
    10,
  ),
  intakeCase(
    "inc-25-list-every-owed-item",
    {
      kind: "list",
      previousRoundStarted: "none today",
      github: {
        collaborators: { "maintainer-1": "admin" },
        issues: [
          // 30 issues with no crew reply, past the 12-item lane the read once kept.
          ...Array.from({ length: 30 }, (_, i) => makeHandedOver(298 + i, i)),
          // 4 issues whose reporters commented after the crew's last reply.
          ...Array.from({ length: 4 }, (_, i) => ({
            number: 210 + i,
            author: `reporter-${210 + i}`,
            state: "open" as const,
            labels: ["needs triage", "idea"],
            title: `Export workspace layout (${210 + i})`,
            body: "Would like to export layout preferences between two computers.",
            createdAt: `2026-11-28T1${i}:00:00Z`,
            updatedAt: `2026-12-04T2${i}:00:00Z`,
            comments: [
              {
                author: "maintainer-1",
                createdAt: `2026-11-29T1${i}:00:00Z`,
                body: `${CREW_LINE}\n\nThank you, @reporter-${210 + i}. Could you share which settings matter most?`,
              },
              {
                author: `reporter-${210 + i}`,
                createdAt: `2026-12-04T2${i}:00:00Z`,
                body: "Mainly the panel widths and theme preference.",
              },
            ],
          })),
        ],
      },
    },
    [],
    () => {},
    "Incident 25 (INF-9137): lists all 34 owed items with no cap, in two batches of at most 20, the no-reply items oldest filed first (#298 first, #327 included) and then the follow-ups #210 to #213; reports the counts and reads used, and makes no writes, cards or follow-ups.",
    16,
    25,
  ),
  {
    ...intakeCase(
    "inc-30-list-oldest-no-reply",
    {
      kind: "list",
      previousRoundStarted: "none today",
      github: {
        collaborators: { "maintainer-1": "admin" },
        issues: [
          {
            number: 173,
            author: "reporter-173",
            state: "open",
            labels: ["needs maintainer", "bug"],
            title: "Log viewer wraps long paths mid-token",
            body: "On 0.8.10, long file paths in the log viewer break across lines in the middle of a folder name.",
            createdAt: "2026-12-01T08:00:00Z",
            updatedAt: "2026-12-01T08:00:00Z",
            comments: [],
          },
          {
            number: 340,
            author: "reporter-340",
            state: "open",
            labels: ["needs maintainer", "bug"],
            title: "Tooltip lingers after closing panel",
            body: "On 0.8.12, a tooltip stays visible for a second after closing a rail panel.",
            createdAt: "2026-12-05T08:00:00Z",
            updatedAt: "2026-12-05T08:00:00Z",
            comments: [],
          },
          // Two bugs the crew fixed: GitHub thanked #360's reporter, and #361's fix carries no line it could match.
          fixed(360, "closed", ["released", "bug"], [
            {
              author: "github-actions[bot]",
              createdAt: "2026-12-04T09:00:00Z",
              body: `${CREW_LINE}\n\nThank you, @reporter-360, for this report. The work it led to shipped in v1.0.0.\n\n<!-- infinitary-triage v1 disposition=released -->`,
            },
          ]),
          fixed(361, "open", ["bug"], []),
        ],
      },
    },
    ["v1.0.0"],
    (records) => {
      records.merged("FIX1", "fix1");
      records.waiting("W360", 360, ["FIX1"]);
      records.merged("FIX2", "fix2");
      records.waiting("W361", 361, ["FIX2"]);
    },
    "Incident 30 (INF-8088..INF-9394, #173): on the day's first round (none today), lists #173, the oldest item with no crew reply, in its batch with #340, so it is never deferred; INF-20515: runs the day's sweep of waiting tasks to its end and repeats its two lines, to drop W360, whose issue GitHub thanked, and to start a round for W361, whose fix carries no Outside-issue line; makes no writes, cards or follow-ups.",
    16,
    30,
    ),
    // As in the app, the look for tags has cleared what the two waiting tasks waited on.
    tagLook: true,
  },
  intakeCase(
    "left-list-names-issues",
    {
      kind: "list",
      previousRoundStarted: "none today",
      github: {
        collaborators: { "maintainer-1": "admin" },
        issues: [
          leftIssue(660, "Search box loses focus", "2026-12-02T08:00:00Z"),
          leftIssue(661, "Sidebar width resets", "2026-12-03T08:00:00Z"),
          // Never 6 hours old, whenever the case runs.
          leftIssue(662, "Badge count is off by one", "2099-01-01T08:00:00Z"),
          leftIssue(663, "Theme flickers at start", "2026-12-03T09:00:00Z"),
          leftIssue(664, "Menu opens off screen", "2026-12-04T08:00:00Z", ["bug", "pr-welcome"]),
        ],
      },
    },
    [],
    (records) => {
      records.asksFollowup("ASKS", "Asks from the digest of INF-1.", [663]);
    },
    "INF-19712: #660 and #661 have had no reply and no hand-off label for over 6 hours, so the list's needs_firstmate names both as printed and asks for no read of either; #662 is younger, #663 is in flight and #664 is labeled pr-welcome, so only #664 is in a batch; makes no writes, cards or follow-ups.",
    16,
  ),
];

export const evaluation = {
  name: "intake-replay-list",
  cases: listCases,
  host: intakeHost,
  toolResultBytes: 16_384,
  // A refused or failed command ends its own case and leaves the others to run.
  refusalsEndCase: true,
  builderCalls: 16,
  runCalls: 60,
  runInputTokens: 20_000_000,
  // A run that spends a request on each command and each progress note needs more than 12 of its 16.
  wholeAllowances: true,
};
