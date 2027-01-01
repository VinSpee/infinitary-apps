import { type Scenario, SPAWN_PROMPT_MARKER } from "../mockProvider";
import { starterFor } from "../starters";

/** ChatGPT's 401 for a sign-in it no longer accepts: only its status and code say so in a machine's terms. */
const REFUSED = {
  refusal: {
    status: 401,
    error: {
      type: "invalid_request_error",
      code: "token_invalidated",
      message: "Your authentication token has been invalidated. Please try signing in again.",
    },
  },
};

export const FIRST_MATE_WORDS = "sound the channel";
export const CREW_TITLE = "Count the spare rivets";

/**
 * Codex refuses every request about `FIRST_MATE_WORDS`, the reply check on
 * the same sign-in included, and Claude's client is answered as usual.
 */
const refuseFirstMate: Scenario =
  () =>
  ({ body, anthropicMessages }) =>
    !anthropicMessages && body.includes(FIRST_MATE_WORDS) ? REFUSED : undefined;
export const refuseFirstMateSignIn: Scenario = Object.assign(refuseFirstMate, {
  answersReplyCheck: true as const,
});

/** A crewmate's own turn on `CREW_TITLE`, never a check that only quotes the title. */
export const isCrewTurn = (body: string): boolean =>
  body.includes("You are a crewmate") && body.includes(CREW_TITLE);

/**
 * The first mate starts `CREW_TITLE` on a Codex model it names, so routing
 * never picks Claude for it, and Codex refuses every turn of that crewmate.
 */
export const refuseCrewSignIn: Scenario =
  () =>
  ({ body, isFirstmate, anthropicMessages, latestUserTail, hasToolResults }) => {
    if (!isFirstmate) return !anthropicMessages && isCrewTurn(body) ? REFUSED : undefined;
    if (hasToolResults || !latestUserTail.includes(`${SPAWN_PROMPT_MARKER} ${CREW_TITLE}`))
      return undefined;
    return {
      calls: [
        {
          name: "spawn_crewmate",
          args: {
            title: CREW_TITLE,
            goal: "Say how many rivets are left over.",
            user_words: `${SPAWN_PROMPT_MARKER} ${CREW_TITLE}`,
            leave_merging_to_project: true,
            shape: {
              rigor_ask: "quick",
              override_model_id: `openai-codex/${starterFor("openai-codex", "medium")}`,
            },
          },
        },
      ],
    };
  };
