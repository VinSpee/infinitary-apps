import type { IntegrationPlacesView } from "@shared/integrations";
import { standsAsYes } from "@shared/knowledge";
import { EVERYWHERE_SCOPE, PRIVATE_SCOPE } from "../knowledge/access";
import type { StandingDirections } from "../knowledge/directions";

/**
 * Where directions the captain confirmed can let a crewmate's outside write
 * go when it names one (INF-8232 part 3, Settings -> Integrations): each
 * project with such directions, by name, then Everywhere, with how many.
 * The same directions a crewmate is served as already allowed
 * (`keptYeses`): each stands as their yes and is not First mate only.
 */
export function directionYeses(
  directions: Pick<StandingDirections, "standing">,
  projectName: (repoId: string) => string | undefined,
): NonNullable<IntegrationPlacesView["directions"]> {
  const counts = new Map<string, number>();
  for (const row of directions.standing({ kind: "firstmate", origin: "agent", canCreate: false })) {
    if (!standsAsYes(row) || row.scope === PRIVATE_SCOPE) continue;
    counts.set(row.scope, (counts.get(row.scope) ?? 0) + 1);
  }
  const everywhere = counts.get(EVERYWHERE_SCOPE);
  const projects = [...counts]
    .filter(([scope]) => scope !== EVERYWHERE_SCOPE)
    .flatMap(([scope, count]) => {
      const name = projectName(scope);
      return name === undefined ? [] : [{ scope, name, count }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...projects,
    ...(everywhere ? [{ scope: EVERYWHERE_SCOPE, name: "", count: everywhere }] : []),
  ];
}
