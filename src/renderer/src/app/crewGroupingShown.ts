import { type DeviceView, deviceRunsWork } from "@shared/devices";
import { useEffect, useState } from "react";
import { cloudGroupOf } from "../character/crew/crewGroups";
import { useBoardTasks } from "../character/crew/useCrewBoard";
import { useProjectFocus } from "./projectFocus";
import { useShellStore } from "./store";

/**
 * Whether Settings, Appearance draws Group crew animation, and so whether
 * command search lists it (INF-14053's plan): grouping matters to someone
 * with two projects of their own (the project pill shows), a second
 * computer that runs work, or crew in cloud sandboxes, so the row shows
 * then, or once its choice is other than By computer, so a choice can
 * always be undone.
 */
export function useCrewGroupingShown(): boolean {
  const projectsShown = useProjectFocus().shown;
  const grouped = useShellStore((s) => s.crewGrouping !== "computer");
  const inCloud = useBoardTasks().some((task) => cloudGroupOf(task.sandbox?.provider));
  const [otherWorker, setOtherWorker] = useState(false);
  useEffect(() => {
    // The push can arrive before the first read answers, and is newer.
    let heard = false;
    const read = (devices: readonly DeviceView[]) =>
      setOtherWorker(devices.some((device) => deviceRunsWork(device.kind) && !device.onThisMac));
    const off = window.infinitary.devices.onDevices((devices) => {
      heard = true;
      read(devices);
    });
    void window.infinitary.devices.list().then(
      (devices) => {
        if (!heard) read(devices);
      },
      () => undefined,
    );
    return off;
  }, []);
  return projectsShown || otherWorker || inCloud || grouped;
}
