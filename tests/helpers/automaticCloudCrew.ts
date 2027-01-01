import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { AutomaticPlacement } from "../../src/core/placed/automaticPlacement";
import { computerChooser } from "../../src/core/placed/computerChoice";
import { cloudPlaces } from "../../src/core/placed/homeAutomaticPlacement";
import { opus, world } from "./automaticPlacementWorld";
import { CODEX, cloudCrew } from "./cloudCrew";
import type { SetupExtras } from "./crewHarness";
import { orderPolicyOnlyRoute, preparePolicyOnlyRoute } from "./policyOnlyRouting";

/** As the captain's own directions word it. */
export const TO_CLOUD = "Code-only work runs in a cloud sandbox.";

/**
 * `cloudCrew` with its project on Automatic and the real comparison choosing:
 * this computer, with room, and the one provider account. `says` is what the
 * chat model answers of the sandbox, by the question's own options, and
 * `directions` the standing directions that apply.
 */
export function automaticCloudCrew(extras: SetupExtras = {}) {
  const says = { can: "yes", direction: "use" };
  const directions = [TO_CLOUD];
  /** Each question's places, by whether the sandbox was one. */
  const asked: { sandbox: boolean }[] = [];
  let placement: AutomaticPlacement | undefined;
  const automatic = () => {
    if (!placement) throw new Error("The harness built no placement.");
    return placement;
  };
  const h = cloudCrew({
    automatic: {
      choose: (...args: Parameters<AutomaticPlacement["choose"]>) => automatic().choose(...args),
      refusedThere: (...args: Parameters<AutomaticPlacement["refusedThere"]>) =>
        automatic().refusedThere(...args),
    } as SetupExtras["automatic"],
    ...extras,
  });
  const answered = (value: string) => ({ outcome: "answered" as const, value, version: "cc-x" });
  const compare = () =>
    world(undefined, {
      tasks: h.tasks,
      repo: (id) => h.repos.get(id),
      router: {
        prepare: preparePolicyOnlyRoute,
        inOrder: orderPolicyOnlyRoute,
        preview: () => ({ ...opus, result: { ...opus.result, choice: CODEX } }),
        commit: (_taskId: string, preview: typeof opus) => preview.result,
      } as never,
      chooser: computerChooser(
        {
          allowsUse: () => true,
          active: () => ({ native: false }),
          decide: async (_caller, _state, questions) => {
            asked.push({ sandbox: "cansandbox" in questions });
            return Object.fromEntries(
              Object.keys(questions).map((id) => [
                id,
                answered(
                  id === "cansandbox"
                    ? says.can
                    : id === "dirsandbox"
                      ? says.direction
                      : id.startsWith("can")
                        ? "yes"
                        : id === "because"
                          ? "directiona"
                          : id === "when"
                            ? "neither"
                            : "none",
                ),
              ]),
            );
          },
        },
        { applying: () => directions.map((text) => ({ text })) } as never,
      ),
      cloud: cloudPlaces(h.accounts(), (...said) => h.supervisor.starts.cloud.wants(...said)),
    });
  let current = compare();
  placement = current.placement;
  h.repos.setRunsOn("tides", AUTOMATIC_COMPUTER);
  return {
    ...h,
    says,
    directions,
    asked,
    /** The comparison as a restart leaves it: it knows nothing it was told before. */
    compareAfresh: () => {
      current.dispose();
      current = compare();
      placement = current.placement;
    },
    stopComparing: () => current.dispose(),
  };
}
