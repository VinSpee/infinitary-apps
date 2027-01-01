import { escapeHtml } from "@shared/cardBodyMarkup";
import type { Card } from "@shared/cards";
import { formatUsd } from "@shared/costLimit";
import { ALLOW_CLOUD_OP, CLOUD_TO_COMPUTER_OP } from "@shared/hostOps";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  AUTOMATIC_COMPUTER,
  directionQuote,
  type PlacementWait,
  placementCloudModelWait,
  placementCloudWait,
} from "@shared/placement";
import { providerEnters } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import type { RouteResult } from "../routing/router";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import type { CrewCore } from "./crewCore";
import { namedModelWaitWake } from "./startWakes";

/** What a task in a cloud sandbox costs on average, which turns a monthly limit into a number of tasks. */
const TASK_USD = 0.05;

export const cloudAskCardId = (repoId: string) => `cloud-ask-${repoId}`;

/** A cloud sandbox a person must allow for a project before its waiting tasks start there. */
type CloudAsk = {
  repoId: string;
  at: { id: string; name: string; limitUsd: number };
  /** The task Automatic would have sent there, by which direction. It runs on a computer meanwhile. */
  automatic?: { task: string; direction: string };
};

/**
 * A task whose Runs on names a cloud sandbox that cannot take it now waits
 * and says why, and never starts on a computer instead (docs/helper.md, "Runs
 * on"). Where a person's yes to its project at that account is all it lacks,
 * one card for the project asks for it. The same card asks for a project a
 * standing direction would have Automatic send there, whose tasks start on a
 * computer until it is answered.
 *
 * Every waiting task is read from its record, so a restart asks again for
 * what still waits. The ready sweep tries each one again, as it does any wait.
 */
export class CloudHolds {
  /** What each card up now was drawn from, so one that says the same is not raised again after it was closed. */
  private readonly drawn = new Map<string, string>();

  constructor(private readonly core: CrewCore) {}

  /** Whether the start waits, or `freed` where Automatic had picked the sandbox and compares the computers now. */
  async held(before: TaskRecord, ignoreAsk: boolean): Promise<boolean | "freed"> {
    const refused = await this.core.options.environments?.refusal(CLOUD, before.id);
    if (!refused) return false;
    const now = this.core.options.tasks.get(before.id);
    // Moved off the cloud, closed or started meanwhile: the start reads it afresh.
    if (now?.status !== "open" || !this.core.placement.inCloud(now)) return false;
    if (this.freed(now)) return "freed";
    this.wait(before, placementCloudWait(refused), ignoreAsk);
    this.refresh();
    return true;
  }

  /**
   * Takes a task that has begun nothing off a sandbox Automatic picked for
   * it: nobody named that place, so it never waits for it. One whose machine
   * was made may have files there and keeps it.
   */
  private freed(record: TaskRecord): boolean {
    const { cloud, tasks, automaticPlacement } = this.core.options;
    const { placement } = record;
    if (
      !automaticPlacement ||
      placement?.snapshot.computerId !== CLOUD ||
      record.branch ||
      record.sessionFile ||
      cloud?.spent(record.id)
    )
      return false;
    automaticPlacement.refusedThere(record.id, CLOUD);
    tasks.placement.clearPlacement(record.id, placement.snapshot.orderId);
    return true;
  }

  /**
   * The model routing gave a cloud task does not work there, or none that does is served. `before` is
   * the record from before this attempt cleared its wait, which says whether the wait was already said.
   */
  heldForModel(
    before: TaskRecord,
    routed: RouteResult,
    named: string | undefined,
    ignoreAsk: boolean,
  ): boolean | "freed" {
    if (this.core.tasks.has(before.id)) return false;
    const { choice } = routed;
    // A spent allowance keeps its own card and reset.
    const stopped = choice
      ? !providerEnters(servedProviderOf(choice.provider), CLOUD)
      : !routed.spent &&
        !routed.levelsWait &&
        (routed.ownLevels || this.core.options.accountlessServes?.() === false);
    if (!stopped) return false;
    const now = this.core.options.tasks.get(before.id);
    if (now && this.freed(now)) return "freed";
    this.wait(before, placementCloudModelWait(named), ignoreAsk);
    if (named)
      this.core
        .hooks()
        .notifyOp(
          namedModelWaitWake(
            { id: before.id, key: before.key || before.id, title: before.title },
            named,
            true,
          ),
          "agent",
          before.id,
        );
    return true;
  }

  private wait(before: TaskRecord, wait: PlacementWait, ignoreAsk: boolean): void {
    this.core.options.tasks.placement.waitForPlacement(before.id, ignoreAsk, wait);
    if (before.shape?.placement_wait?.words === wait.words)
      this.core.options.tasks.placement.setPlacementWait(before.id, wait);
    else this.core.placement.sayAutomaticWait(before, wait);
    this.core.facts.broadcastCrewCounts();
  }

  private waiting(): TaskRecord[] {
    return this.core.options.tasks
      .listOpen()
      .filter(
        (record) =>
          record.status === "open" &&
          record.kind === "work" &&
          record.startPolicy === "when-ready" &&
          record.shape?.placement_wait !== undefined &&
          this.core.placement.inCloud(record),
      );
  }

  /** The newest comparison's word on one task (`CloudPlaces.wants`). */
  wants(taskId: string, direction: string | undefined): void {
    const { cloud, tasks } = this.core.options;
    const repoId = tasks.get(taskId)?.repoId;
    if (!cloud || !repoId) return;
    const { asking, stopped } = cloud.automatic.asks();
    const others = asking.filter((each) => each.taskId !== taskId);
    const quote = direction && directionQuote(direction);
    const about = (each: { repoId: string }) => each.repoId === repoId;
    // The task that asked first stays the card's, so a project's next tasks never raise it again.
    const asks =
      quote &&
      !others.some(about) &&
      !stopped.some((each) => about(each) && each.direction === quote);
    const next = asks ? [...others, { repoId, taskId, direction: quote }] : others;
    if (JSON.stringify(next) === JSON.stringify(asking)) return;
    cloud.automatic.keep({ asking: next, stopped });
    this.refresh();
  }

  /** What Automatic still asks for: one whose task closed asks no more. */
  private automatic(): { repoId: string; taskId: string; direction: string; title: string }[] {
    const { cloud, tasks } = this.core.options;
    if (!cloud) return [];
    const { asking, stopped } = cloud.automatic.asks();
    const open = asking.flatMap((each) => {
      const task = tasks.get(each.taskId);
      return task && !TaskService.isClosed(task) ? [{ ...each, title: task.title }] : [];
    });
    if (open.length < asking.length)
      cloud.automatic.keep({
        asking: open.map(({ title: _title, ...each }) => each),
        stopped,
      });
    return open;
  }

  /** One card for each project that lacks only a yes, for the tasks that wait on it and those Automatic would send there; a card nothing waits on any more goes. */
  refresh(): void {
    const { cloud } = this.core.options;
    if (!cloud || this.core.disposed()) return;
    const asks = new Map<string, { ask: CloudAsk; tasks: TaskRecord[] }>();
    for (const task of this.waiting()) {
      const at = task.repoId ? cloud.asks(task.id) : undefined;
      if (!at || !task.repoId) continue;
      const id = cloudAskCardId(task.repoId);
      const entry = asks.get(id) ?? { ask: { repoId: task.repoId, at }, tasks: [] };
      entry.tasks.push(task);
      asks.set(id, entry);
    }
    for (const { repoId, taskId, direction, title } of this.automatic()) {
      const at = cloud.asks(taskId);
      if (!at) continue;
      const id = cloudAskCardId(repoId);
      const entry = asks.get(id) ?? { ask: { repoId, at }, tasks: [] };
      entry.ask.automatic = { task: title, direction };
      asks.set(id, entry);
    }
    for (const card of [...this.core.cards.values()])
      if (card.author === "host" && card.id.startsWith(cloudAskCardId("")) && !asks.has(card.id))
        this.core.cards.hostCards.withdrawHostCard(card.id, m.cardCloudAskOver());
    for (const id of [...this.drawn.keys()]) if (!asks.has(id)) this.drawn.delete(id);
    for (const [id, { ask, tasks }] of asks) {
      const card = this.card(ask, tasks);
      const drawn = JSON.stringify(card);
      if (this.drawn.get(id) === drawn) continue;
      this.drawn.set(id, drawn);
      this.core.cards.hostCards.raiseHostCard(card);
    }
  }

  /** An account, a yes, a pause, a key or a limit changed: what waits on one is tried again now. */
  recheck(): void {
    if (this.core.disposed()) return;
    if (this.waiting().length === 0 && this.automatic().length === 0) return;
    void this.core.watch.sweepGates(this.core.now());
  }

  /** The person's Allow: every later task of the project may go there too. */
  allow(arg: string): void {
    const [repoId, connection] = arg.split("|");
    if (!repoId || !connection || !this.core.options.repos.get(repoId)) return;
    this.drawn.delete(cloudAskCardId(repoId));
    try {
      this.core.options.cloud?.allow([connection], [repoId]);
    } catch (caught) {
      // The account was removed while the card was up; the tasks wait and say so.
      console.warn("[crew] a yes to a cloud account was not kept:", caught);
    }
    this.recheck();
  }

  /**
   * The card's other choice: the tasks it listed run on a computer, and the
   * project's next task named for a sandbox asks again. Automatic asks about
   * the project no more by the direction the card quoted.
   */
  runOnComputer(arg: string): void {
    const [repoId = "", ...tasks] = arg.split("|");
    this.drawn.delete(cloudAskCardId(repoId));
    const { cloud } = this.core.options;
    const kept = cloud?.automatic.asks();
    const asked = kept?.asking.find((each) => each.repoId === repoId);
    if (cloud && kept && asked)
      cloud.automatic.keep({
        asking: kept.asking.filter((each) => each !== asked),
        stopped: [...kept.stopped, { repoId, direction: asked.direction }],
      });
    for (const id of tasks) {
      const record = this.core.options.tasks.get(id);
      if (record?.status !== "open" || TaskService.isClosed(record)) continue;
      if (!this.core.placement.inCloud(record)) continue;
      const { placement } = this.core;
      const ask = placement.inCloud(placement.withRunsOn(record, null))
        ? this.computerFor(record)
        : null;
      this.core.options.tasks.updateFields(
        id,
        {
          runsOn: {
            ask,
            words: placement.runsOnWords(id, ask),
            said: placement.runsOnChangeSaid(id, ask),
          },
        },
        "captain",
      );
      placement.runsOnChanged(id);
    }
    void this.core.watch.sweepGates(this.core.now());
  }

  /** Where a task taken off the cloud runs: as its project says, or as if the cloud were not on the list. */
  private computerFor(record: TaskRecord): string {
    // The work of a review's builder comes home to this computer alone.
    if (record.shape?.kind === "review") return RUNS_ON_THIS_MAC;
    const { machines, automaticPlacement, repos } = this.core.options;
    const project = repos.get(record.repoId ?? "")?.runsOn ?? RUNS_ON_THIS_MAC;
    if (project !== CLOUD) return project;
    return automaticPlacement && (machines?.computers().length ?? 0) > 0
      ? AUTOMATIC_COMPUTER
      : RUNS_ON_THIS_MAC;
  }

  private card(
    { repoId, at, automatic }: CloudAsk,
    tasks: readonly TaskRecord[],
  ): Omit<Card, "author" | "priority" | "status" | "createdAt" | "replies"> {
    const project = this.core.options.repos.get(repoId)?.name ?? "";
    const { name: provider } = at;
    const [first] = tasks;
    const limit = {
      limit: formatUsd(at.limitUsd),
      tasks: formatNumber(Math.floor(at.limitUsd / TASK_USD)),
    };
    const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;
    return {
      id: cloudAskCardId(repoId),
      title: m.cardCloudAskTitle({ project, provider }),
      meta: m.cardSpentStartMeta(),
      body: [
        ...(tasks.length === 1 && first
          ? [paragraph(m.cardCloudAskTask({ task: first.title }))]
          : tasks.length
            ? [
                paragraph(m.cardCloudAskTasks()),
                `<ul>${tasks.map((task) => `<li>${escapeHtml(`${task.key || task.id} ${task.title}`)}</li>`).join("")}</ul>`,
              ]
            : []),
        ...(automatic ? [paragraph(m.cardCloudAskAutomatic(automatic))] : []),
        paragraph(m.cardCloudAskCovers()),
        paragraph(m.cardCloudAskLimit(limit)),
        ...(automatic ? [paragraph(m.cardCloudAskStops())] : []),
      ].join(""),
      actions: [
        {
          id: "allow",
          label: m.cardCloudAskAllow(),
          variant: "primary",
          default: true,
          effect: { kind: "host", op: ALLOW_CLOUD_OP, arg: `${repoId}|${at.id}` },
        },
        {
          id: "computer",
          label: m.cardCloudAskComputer(),
          variant: "secondary",
          effect: {
            kind: "host",
            op: CLOUD_TO_COMPUTER_OP,
            arg: [repoId, ...tasks.map(({ id }) => id)].join("|"),
          },
        },
      ],
    };
  }
}
