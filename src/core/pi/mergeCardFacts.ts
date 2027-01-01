import {
  RISK_DIMENSIONS,
  RISK_WHY_MAX,
  type RiskDeclaration,
  riskDeclarationSchema,
} from "@shared/risk";
import { zodRefusal } from "@shared/zodRefusal";
import { CardRefusedError } from "../session/tools";

/**
 * What a merge card states about its change (docs/card-authoring.md, "The
 * risk chart"): the risk its crewmate declares, and the refusal of a
 * saved-story card that repeats facts its story holds.
 */

/** The fields of an emit_card call that a saved-story merge card may not carry, and its actions. */
type SavedStoryCall = Partial<
  Record<
    | "body"
    | "body_file"
    | "browser_button"
    | "browser_handoff"
    | "browser_page"
    | "browser_sign_in"
    | "files"
    | "reads"
    | "sql"
    | "asking"
    | "design_only"
    | "continues",
    unknown
  >
> & { actions?: { effect?: { kind: string } }[] };

/** The refusal for a merge card of the task's own change that declares no risk. */
export const RISK_MISSING_REFUSAL = `a merge card carries risk: give each of ${RISK_DIMENSIONS.join(", ")} a level (low, medium or high) and why, one line of at most ${RISK_WHY_MAX} characters, and emit it again.`;

export const RISK_ELSEWHERE_REFUSAL = "risk rides only on a merge card: drop it from this card.";

/**
 * A crewmate's declared risk, read again whatever its runtime's schema let
 * through: every dimension, a level from the three and a line of words. A
 * line's spaces are folded, so a line the model wrapped reads as one.
 * Refused in words that name what to fix.
 */
export function riskDeclarationOf(raw: unknown): RiskDeclaration {
  const folded =
    raw && typeof raw === "object"
      ? Object.fromEntries(
          Object.entries(raw as Record<string, unknown>).map(([dimension, rating]) => [
            dimension,
            rating && typeof rating === "object"
              ? {
                  ...(rating as Record<string, unknown>),
                  ...(typeof (rating as { why?: unknown }).why === "string"
                    ? { why: (rating as { why: string }).why.replace(/\s+/g, " ").trim() }
                    : {}),
                }
              : rating,
          ]),
        )
      : raw;
  const parsed = riskDeclarationSchema.safeParse(folded);
  if (parsed.success) return parsed.data;
  const text = `${zodRefusal(parsed.error, { input: folded, prefix: "risk" })} ${RISK_MISSING_REFUSAL}`;
  throw new CardRefusedError(`Card refused: ${text}`, "shape", text);
}

/**
 * Why a saved-story merge card is refused: its story is the saved
 * revision's, and a copy of its facts that differs from it competes with it
 * (INF-2744). The tool says it for the call's shape; the home says it for a
 * copy that differs from the story it holds (`CrewmateCards`).
 */
const SAVED_STORY_REFUSAL =
  "A saved-story merge card gives presentation and one merge action for your task's current change, without body, risk, required_actions or browser controls; those facts come from its saved revision.";

/**
 * The saved-story refusal naming each field it refused (INF-3717 piece 1),
 * so a crewmate drops exactly those rather than guessing.
 */
export function savedStoryRefusal(refused: readonly string[]): string {
  return refused.length
    ? `${SAVED_STORY_REFUSAL} Refused: ${refused.join(", ")}.`
    : SAVED_STORY_REFUSAL;
}

export function savedStoryRefusedFields(params: SavedStoryCall, note = false): string[] {
  const actions = params.actions ?? [];
  const merge = actions.find((action) => action.effect?.kind === "merge");
  const effect = merge?.effect as { review?: string } | undefined;
  return [
    ...(note
      ? []
      : actions.length !== 1
        ? [`actions (${actions.length} given; one merge action only)`]
        : !merge
          ? ["actions (the one action must merge)"]
          : []),
    ...(effect?.review ? ["review on the merge effect (it merges your current change)"] : []),
    ...(
      [
        "body",
        "body_file",
        "browser_button",
        "browser_handoff",
        "browser_page",
        "browser_sign_in",
        "files",
        "reads",
        "sql",
        "asking",
        "design_only",
        "continues",
      ] as const
    )
      .filter((field) => {
        const value = params[field];
        if (field === "body" || field === "body_file") return value !== undefined;
        return Array.isArray(value) ? value.length > 0 : Boolean(value);
      })
      // The story's own files ride its merge card (`STORY_FILES_RULE`).
      // i18n-exempt: a refusal served only to the crewmate's model
      .map((field) => (field === "files" ? "files (name them in the story's files)" : field)),
  ];
}
