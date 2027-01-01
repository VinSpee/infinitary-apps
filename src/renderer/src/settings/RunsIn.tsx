import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { type RepoView, runsHereOnly } from "@shared/repos";
import {
  CLOUD,
  CONTAINER_RUNTIMES,
  type ContainerRuntime,
  isGuest,
  isWindowsRuntime,
  type RunsIn,
  type RuntimeFact,
  runsInSchema,
  WINDOWS_RUNTIMES,
} from "@shared/runsIn";
import { containerAppMark, runsInLabel } from "@shared/runsInWords";
import type { DeviceSignIns } from "@shared/signIns";
import { useEffect, useState } from "react";

const GUESTS = CONTAINER_RUNTIMES.filter(isGuest);
const CONTAINERS = CONTAINER_RUNTIMES.filter(
  (runtime) => !isGuest(runtime) && !isWindowsRuntime(runtime),
);

/**
 * The one computer whose container apps a project's Runs in marks: null is
 * the first mate's, and undefined is none, where the computer is chosen at
 * each start or is not in reach to say.
 */
export function markedComputer(
  repo: RepoView,
  computers: readonly DeviceSignIns[] | null,
): string | null | undefined {
  if (runsHereOnly(repo) || !repo.runsOn) return null;
  if (repo.runsOn === AUTOMATIC_COMPUTER) return undefined;
  const computer = computers?.find((each) => each.deviceId === repo.runsOn);
  return computer?.reach === "in-reach" ? computer.deviceId : undefined;
}

/** How that computer's container apps were when the page opened on it, or null until it says. */
export function useContainerApps(computer: string | null | undefined): RuntimeFact[] | null {
  const [said, setSaid] = useState<{ computer: string | null; apps: RuntimeFact[] | null }>();
  useEffect(() => {
    if (computer === undefined) return;
    let live = true;
    window.infinitary.devices.containerApps(computer, { guests: true, windows: true }).then(
      (apps) => live && setSaid({ computer, apps }),
      // A home from before this read refuses it, and can hold no choice of a Windows runtime.
      () => live && setSaid({ computer, apps: [] }),
    );
    return () => {
      live = false;
    };
  }, [computer]);
  // What another computer said marks nothing while this one is still asked.
  return said && said.computer === computer ? said.apps : null;
}

/** A project's Runs in with its chosen computer's container apps marked. */
export function ProjectRunsIn({
  repo,
  computers,
  onChoose,
}: {
  repo: RepoView;
  computers: readonly DeviceSignIns[] | null;
  onChoose: (runsIn: RunsIn) => void;
}) {
  const apps = useContainerApps(markedComputer(repo, computers));
  return <RunsInControl repo={repo} apps={apps} onChoose={onChoose} />;
}

/**
 * A project's Runs in (design skill `components/devices/RunsIn`;
 * docs/worker-environments.md, "In the app"): whether its next task's
 * commands run in a working copy on the computer, in a local container, in a
 * virtual machine on a Mac, or on a Windows PC in a Linux of its own. A cloud
 * sandbox is a place Runs on names instead. A value this build does not know
 * stays shown, as an option of its own.
 */
export function RunsInControl({
  repo,
  apps,
  onChoose,
}: {
  repo: Pick<RepoView, "runsIn">;
  apps: readonly RuntimeFact[] | null;
  onChoose: (runsIn: RunsIn) => void;
}) {
  const chosen = repo.runsIn ?? null;
  // A first mate from before Runs on named a cloud sandbox still sends one here, shown and not offered.
  const unknown = chosen !== null && (chosen === CLOUD || !runsInSchema.safeParse(chosen).success);
  const factOf = (runtime: ContainerRuntime) => apps?.find((each) => each.runtime === runtime);
  const options = (runtimes: readonly ContainerRuntime[]) =>
    runtimes.map((runtime) => {
      const fact = factOf(runtime);
      const mark = fact ? containerAppMark(fact) : "";
      return (
        <option key={runtime} value={runtime}>
          {`${runsInLabel(runtime)}${mark && FACT_GAP + mark}`}
        </option>
      );
    });
  // A Mac or a Linux computer can never have these, so its list leaves them out.
  const onWindows = WINDOWS_RUNTIMES.filter(
    (runtime) =>
      runtime === chosen || !apps || (factOf(runtime)?.state ?? "unsupported") !== "unsupported",
  );
  return (
    <select
      aria-label={m.settingsProjectsRunsIn()}
      className="fm-runs-on"
      data-runs-in=""
      value={chosen ?? ""}
      onChange={(event) => onChoose(runsInSchema.parse(event.target.value || null))}
    >
      <option value="">{runsInLabel(null)}</option>
      <optgroup label={m.settingsProjectsRunsInContainer()}>{options(CONTAINERS)}</optgroup>
      <optgroup label={m.settingsProjectsRunsInGuest()}>{options(GUESTS)}</optgroup>
      {onWindows.length > 0 && (
        <optgroup label={m.settingsProjectsRunsInWindows()}>{options(onWindows)}</optgroup>
      )}
      {unknown && (
        <option value={chosen} disabled>
          {runsInLabel(chosen)}
        </option>
      )}
    </select>
  );
}
