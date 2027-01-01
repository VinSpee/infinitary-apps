import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import { removeOverflowFiles } from "../overflow";

type RetentionHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | "inf:retention:purge"
    | "inf:retention:scope"
    | "inf:retention:delete-outside"
    | `inf:retention:kept-files:${string}`
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * What stays saved and what the person removes (docs/task-retention.md). The core dispatcher
 * validates requests and authority before these calls.
 */
export function retentionHandlers(services: CoreServices): RetentionHandlers {
  return {
    "inf:retention:purge": async () => {
      // D-13 + Q4: the purge clears every task, the Firstmate agent's rolling
      // session (its Pi files, its Claude copies and sidecars, and a retired
      // supervision transcripts dir if one remains), the persisted activity
      // feed, and the personal extensions' store and compiled cache alike
      // (the workspace's files stay, like a repo's). Where knowledge is on
      // it clears that collection too, after every crewmate that could write
      // to it has stopped; a stable build has none and leaves its folder
      // alone (docs/knowledge.md). Pending reply checks and their cases go
      // too, with the captain's words they hold (docs/decision-models.md).
      // The Claude client's own copies stay. A folder or file of any part
      // that refused removal fails the purge only after every other part has
      // gone.
      const { purged: purgedTasks, refusal } = await services.supervisor.purgeAllTasks();
      const refusals: unknown[] = refusal === undefined ? [] : [refusal];
      services.corrections?.cases.purge();
      refusals.push(...(await services.firstmate.reset()));
      // Right after the reset, which drops every message sent until then: one
      // sent from here on is kept, and so is the file its long text went to.
      refusals.push(...(await removeOverflowFiles()));
      services.activity.clear();
      refusals.push(...((await services.knowledge?.purge()) ?? []));
      refusals.push(...(await services.personal.purge()));
      // The links of the cards the purge removed end; the fingerprint stays (docs/card-links.md).
      // Before the waits below, which can be long: a quit during one would leave them open.
      await services.cardLinks
        .endWhereCardGone()
        .catch((refused: unknown) => refusals.push(refused));
      // The captain's purge answer on INF-8658: kept working files go with the tasks.
      await services.keptFiles.removeAll().catch((refused: unknown) => refusals.push(refused));
      // The tasks' working copies went to the trash, where an earlier
      // delete's leftovers may stand too.
      refusals.push(...(await services.workspace.emptyTrash()));
      if (refusals.length > 0) throw refusals[0];
      return { purgedTasks };
    },

    "inf:retention:scope": () => ({
      knowledge: services.knowledge !== undefined,
      kept: services.integrations.keptShown(),
    }),

    // INF-952: only the words from outside go, from every saved conversation
    // on this computer, and every other word stays (docs/task-retention.md,
    // "Words from outside").
    "inf:retention:delete-outside": (label) => services.savedOutsideData.deleteNow(label),

    // Keep a closed task's working files (docs/task-retention.md, "Keeping
    // working files longer"): the row's view, its length and Remove.
    "inf:retention:kept-files:get": () => services.keptFiles.view(),
    "inf:retention:kept-files:set": (length) => services.keptFiles.setLength(length),
    "inf:retention:kept-files:remove": () => services.keptFiles.removeAll(),
    "inf:retention:kept-files:computers": () => services.keptFiles.computers(),
  };
}
