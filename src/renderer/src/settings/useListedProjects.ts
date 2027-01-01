import { useCallback, useEffect, useRef } from "react";
import type { ListedProjects } from "./projectPresses";
import type { SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

/** Every repository and project as Settings lists them, read again at each change of one, with the presses on them. */
export function useListedProjects() {
  const projectsRead = useRef<ListedProjects["projects"]>([]);
  // Arrivals open against both lists together. A repository-only result can
  // open a provisional page whose key changes when its project arrives.
  const read = useCallback(async (): Promise<ListedProjects> => {
    const [repos, projects] = await Promise.all([
      window.infinitary.repos.list(),
      window.infinitary.projects.list().catch(() => projectsRead.current),
    ]);
    projectsRead.current = projects;
    return { repos, projects };
  }, []);
  const listing = useSettingSave(read);
  const { refresh, send, save } = listing;
  useEffect(() => {
    void refresh();
    return window.infinitary.events.on((event) => {
      if (
        event.type === "repo_setup" ||
        event.type === "repo_unregistered" ||
        event.type === "repo_configured" ||
        event.type === "repo_runs_on" ||
        event.type === "repo_batch"
      )
        void refresh();
    });
  }, [refresh]);

  /** Without a `draw` the press waits, marked, until the lists as it left them are in. */
  const press = (
    write: () => Promise<unknown>,
    draw: SettingDraw<ListedProjects> | undefined,
    at: string,
  ): Promise<boolean> =>
    draw
      ? send(write, draw, at)
      : save(
          async () => {
            await write();
            return read();
          },
          undefined,
          at,
        );

  return { listing, read, press };
}
