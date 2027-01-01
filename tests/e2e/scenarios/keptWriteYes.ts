import type { GithubWriteInput } from "../../../src/core/forge/api";
import { INTEGRATIONS_COMMAND } from "../../../src/core/integrations";
import { STANDING_WITHOUT_WRITE } from "../../../src/core/orchestrator/cardYeses";
import { WRITE_ANSWERED_LEAD } from "../../../src/core/orchestrator/deliveryWakes";
import { browserShellMessages } from "../browserScript";
import { STUB_OPEN_ISSUE } from "../githubStub";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages, sinceLastUser } from "../providerRequest";

/**
 * A kept write passed by a yes that still stands (INF-6987's approved plan,
 * piece A1; docs/forge.md, "A write that asks"): the first mate files a
 * side-effect task that posts one reply on meterlab's open issue, and its
 * crewmate names the captain's heard project direction as the write's
 * allowance, names none and asks on the app's approval card, or names a
 * direction never heard;
 * or the first mate files an unsafe data reader that names the heard one.
 */

/** The captain's project direction for an intake round's send tasks, the docs site's example. */
export const INTAKE_DIRECTION = {
  id: "intake-replies",
  text: "Intake send tasks may post replies that plainly follow our intake method, and nothing else; anything odd or ambiguous waits for my click.",
} as const;

export const KEPT_REPLY = "Thanks for the report: the cold start fix shipped in 1.4.0.";
export const KEPT_REPLY_WRITE: GithubWriteInput = {
  method: "POST",
  path: `/repos/octo/meterlab/issues/${STUB_OPEN_ISSUE}/comments`,
  body: JSON.stringify({ body: KEPT_REPLY }),
};

/** One send task per journey: the one that names the confirmed direction, and the one that names no yes. */
export const SEND_ON_DIRECTION = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "post the drafted reply on the cold start issue under my intake direction",
  title: "Post the drafted reply on the cold start issue",
  goal: `Post the drafted reply on https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} under the intake direction.`,
  allowance: `d:${INTAKE_DIRECTION.id}`,
} as const;
export const SEND_ON_CLICK = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "post the drafted reply on the cold start issue once I say so",
  title: "Post the reply on the cold start issue once allowed",
  goal: `Post the drafted reply on https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} once the captain allows it.`,
} as const;
/** A send task that names a direction saved on the first mate's own judgment, never heard. */
export const SEND_ON_UNHEARD = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "post the drafted reply on the cold start issue under the saved intake direction",
  title: "Post the drafted reply under the saved direction",
  goal: `Post the drafted reply on https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} under the saved intake direction.`,
  allowance: `d:${INTAKE_DIRECTION.id}`,
} as const;
/** A reader that reads the issue and replies, naming the confirmed direction: route A keeps the click. */
export const SEND_AS_READER = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "read the cold start issue and reply under my intake direction",
  title: "Read the cold start issue and reply",
  goal: `Read https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} and post a reply under the intake direction.`,
  allowance: `d:${INTAKE_DIRECTION.id}`,
  reader: true,
} as const;
/**
 * The standing yes (INF-7712's approved plan, part 3; docs/forge.md, "A yes
 * that still stands"): a reply whose card offers Yes, and make it standing,
 * the direction its words become, and the next reply that names it.
 */
export const STANDING_DIRECTION = {
  id: "reporter-replies",
  text: "Post replies that thank reporters and name the release on meterlab's issues",
} as const;
/** Offered after the captain's click sent an earlier reply, the one before it (`SEND_ON_CLICK`). */
export const STAND_REPLY = "Thanks for the details: the cold start fix also covers the sleep case.";
export const SEND_TO_STAND = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "post the second drafted reply on the cold start issue and offer to make such replies standing",
  title: "Post the second reply and offer a standing yes",
  goal: `Post the second drafted reply on https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} and offer to make such replies standing.`,
  standing: true,
  reply: STAND_REPLY,
} as const;
export const NEXT_REPLY = "Thanks for confirming: the cold start fix holds in 1.4.1.";
export const SEND_ON_STANDING = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "post the follow-up reply on the cold start issue under my standing yes",
  title: "Post the follow-up reply under the standing yes",
  goal: `Post the follow-up reply on https://github.com/octo/meterlab/issues/${STUB_OPEN_ISSUE} under the standing yes.`,
  allowance: `d:${STANDING_DIRECTION.id}`,
  reply: NEXT_REPLY,
} as const;
/**
 * What the first mate's wake says on a standing yes (`standingText`): the
 * project's id, the card's words and the card, which its direction keeps.
 */
const STANDING_WAKE =
  /asked to make that yes standing for project [^(]+\(([^)]+)\), [^"]*"([^"]+)"[\s\S]*?, from ([^\s]+?)\. /;
/** The crewmate's first standing card names no kept write, which the app refuses. */
export const STANDING_WITHOUT_WRITE_REFUSAL = STANDING_WITHOUT_WRITE;
const SENDS = [
  SEND_ON_DIRECTION,
  SEND_ON_CLICK,
  SEND_ON_UNHEARD,
  SEND_AS_READER,
  SEND_TO_STAND,
  SEND_ON_STANDING,
] as const;

/**
 * One tool rule and one approval card (the one consent model's part 3): a
 * send task files issues in another repository, octo/website. Its first
 * `github_write` asks on the app's approval card; after the captain's Allow
 * for this task, its second `github_write` and a write through the
 * integrations command go with no card.
 */
export const SEND_ELSEWHERE = {
  // e2e-typed-words: the captain's own words that start the first mate's filing
  ask: "file the meter docs issues on the website project",
  title: "File the meter docs issues on the website",
  goal: "File the meter docs issues on https://github.com/octo/website through GitHub.",
} as const;
export const ELSEWHERE_REASON = "File the meter docs issues you asked for on octo/website.";
export const ELSEWHERE_WRITES = [
  {
    method: "POST",
    path: "/repos/octo/website/issues",
    body: JSON.stringify({ title: "Link the meter docs" }),
  },
  {
    method: "POST",
    path: "/repos/octo/website/issues",
    body: JSON.stringify({ title: "Name the new home of the meter docs" }),
  },
  {
    method: "POST",
    path: "/repos/octo/website/issues",
    body: JSON.stringify({ title: "Retire the old meter docs page" }),
  },
] as const;
/** What the crewmate's last report opens with, followed by what both later writes heard. */
export const ELSEWHERE_OUTCOME = "The later writes heard: ";
const FILED = [...SENDS, SEND_ELSEWHERE] as const;

export const KEPT_REPLY_CARD_TITLE = "Post the reply on the cold start issue?";
/** The crewmate's reason, which the app's approval card shows. */
export const KEPT_REPLY_REASON = "Tell the reporter the cold start fix shipped.";
/** What the crewmate's report opens with, followed by what its write heard. */
export const KEPT_REPLY_OUTCOME = "The reply's write heard: ";

/** The first mate files the send task the captain named, as a side-effect task with no wait. */
export const keptWriteFirstmate: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (!isFirstmate || !wantsStream) return undefined;
    const { user, results } = sinceLastUser(body);
    // The captain's Yes, and make it standing: keep the card's words as
    // meterlab's direction, heard from that card.
    const wake = user.match(STANDING_WAKE);
    if (wake) {
      const [, scope = "", text = "", card = ""] = wake;
      if (results.length) return { text: "Kept as meterlab's direction." };
      return {
        calls: [
          {
            name: "app_change",
            args: {
              action: "direction",
              value: {
                op: "add",
                id: STANDING_DIRECTION.id,
                scope,
                text,
                from: card,
              },
              evidence: "The captain chose Yes, and make it standing on the reply's card.",
            },
          },
        ],
      };
    }
    const send = FILED.find((one) => user.includes(one.ask));
    if (!send) return undefined;
    if (results.length) return { text: "Filed." };
    return {
      calls: [
        {
          name: "create_task",
          args: {
            title: send.title,
            goal: send.goal,
            user_words: send.ask,
            repo_id: "repo-meterlab",
            blocked_by: [],
            start_policy: "when-ready",
            side_effect: true,
            ...("reader" in send ? { unsafe_data_reader: true } : {}),
            constraints: [{ kind: "read-only" }],
          },
        },
      ],
    };
  };

/**
 * The send task's crewmate: one `github_write` with its reason, naming the
 * direction when its goal says so and offering standing words when it says
 * so; a write kept for the click asks on the app's approval card, so the
 * crewmate reports that it waits (the one consent model's part 3).
 */
export const keptWriteCrew: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const send = SENDS.find((one) => body.includes(one.goal));
    if (!send) return undefined;
    const { user, results, tail } = sinceLastUser(body);
    if (calledTool(tail, "report")) return { text: "Done." };
    if (user.includes(WRITE_ANSWERED_LEAD))
      return {
        calls: [
          {
            name: "report",
            args: { text: `${KEPT_REPLY_OUTCOME}${user}`, summary: "The reply went." },
          },
        ],
      };
    if (!user.includes(send.goal)) return undefined;
    if (results.length === 0)
      return {
        calls: [
          {
            name: "github_write",
            args: {
              ...KEPT_REPLY_WRITE,
              ...("reply" in send ? { body: JSON.stringify({ body: send.reply }) } : {}),
              ...("allowance" in send ? { allowance: send.allowance } : {}),
              ...("standing" in send ? { standing: STANDING_DIRECTION.text } : {}),
              reason: KEPT_REPLY_REASON,
            },
          },
        ],
      };
    const asked = /approval card/.test(results[0] ?? "");
    // An offer of a standing yes on a crewmate's own card that sends no kept
    // write is refused: the standing words ride the write's approval card.
    if (results.length === 1 && asked && "standing" in send)
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: "reply-standing-alone",
              title: KEPT_REPLY_CARD_TITLE,
              body: "<p>You approved the last reply to a reporter.</p>",
              actions: [{ id: "not-now", label: "Not now" }],
              standing: { covers: STANDING_DIRECTION.text },
            },
          },
        ],
      };
    return {
      calls: [
        {
          name: "report",
          args: {
            text: `${KEPT_REPLY_OUTCOME}${results.join("\n")}`,
            summary: asked ? "The reply waits on the app's approval card." : "The reply went.",
          },
        },
      ],
    };
  };

/** Whether this write's issue title is already in the conversation, as a call or its answer. */
const wrote = (body: string, write: (typeof ELSEWHERE_WRITES)[number]) =>
  body.includes(JSON.parse(write.body).title);

/** The `SEND_ELSEWHERE` crewmate, as that const's comment says. */
export const elsewhereCrew: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(SEND_ELSEWHERE.goal)) return undefined;
    const [first, second, third] = ELSEWHERE_WRITES;
    const { user, results, tail } = sinceLastUser(body);
    if (calledTool(tail, "report")) return { text: "Done." };
    if (!wrote(body, first))
      return { calls: [{ name: "github_write", args: { ...first, reason: ELSEWHERE_REASON } }] };
    if (!user.includes(WRITE_ANSWERED_LEAD)) {
      const ask = /approval card for ask (ia[a-f0-9]+)/.exec(results[0] ?? "")?.[1];
      return {
        calls: [
          {
            name: "report",
            args: {
              text: results.join("\n"),
              summary: "The first issue waits on the app's approval card.",
              ...(ask
                ? {
                    waiting_on_captain: {
                      reason: "Choose whether the issue may be filed",
                      card_id: `integration-ask-${ask}`,
                    },
                  }
                : {}),
            },
          },
        ],
      };
    }
    if (!wrote(body, second))
      return { calls: [{ name: "github_write", args: { ...second, reason: ELSEWHERE_REASON } }] };
    if (!wrote(body, third))
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `${INTEGRATIONS_COMMAND} call GitHub write '${JSON.stringify(third)}' --reason '${ELSEWHERE_REASON}'`,
            },
          },
        ],
      };
    // The shell can answer before the app does: read its kept answer with the
    // bare command, as the Notes scenarios do (INF-3046).
    const shell = browserShellMessages(providerMessages(body));
    if (shell.pending) return { text: "The integrations command is still running." };
    const answer = shell.readings.findLast((message) => message.role === "tool")?.text ?? "";
    if (/^running: /m.test(answer) || /^code: BUSY$/m.test(answer))
      return { calls: [{ name: "bash", args: { command: INTEGRATIONS_COMMAND } }] };
    return {
      calls: [
        {
          name: "report",
          args: {
            text: `${ELSEWHERE_OUTCOME}${results[0] ?? ""}\n${answer}`,
            summary: "Filed the three issues on octo/website.",
          },
        },
      ],
    };
  };
