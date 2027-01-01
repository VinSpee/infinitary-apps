import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { ACTIONS, type ActionActor, type ActionName } from "@shared/actions";
import { APP_FOLLOW_ONLY } from "@shared/appFollow";
import type { Card } from "@shared/cards";
import { computerPresenceOf } from "@shared/devices";
import { isFeedbackRequest } from "@shared/feedback";
import {
  type CoreInvokeChannel,
  HOME_CAPABILITIES,
  type InvokeRequest,
  type InvokeResponse,
  invokeContract,
  isWorkInvokeChannel,
  PROTOCOL_VERSION,
  parseInvokeRequest,
  type WorkInvokeChannel,
} from "@shared/ipc";
import { refusalUnless, refuseUnless } from "@shared/managedPolicy";
import { panelSettingsNow } from "@shared/panelSettings";
import { type PanelRead, panelNamed } from "@shared/panelSignIns";
import { releaseNoteToShow } from "@shared/releaseTracking";
import type { RemoteLoginRefusedAnswer } from "@shared/remoteLogin";
import { resolveTakingWork } from "@shared/workComputer";
import { WORK_SETUP_ONLY } from "@shared/workSetup";
import {
  asAView,
  askedFromAView,
  askingView,
  askingViewActor,
  askingViewLists,
} from "./askedFromAView";
import { seatTool } from "./axi/appToolWords";
import { browserPolicyResult, withoutBrowserAttachment } from "./browser/browserPolicy";
import { type BrowserViewer, BrowserViews } from "./browser/browserViews";
import { prepareComposerTurn } from "./composerTurn";
import { CONTRACT_CHANGES, contractChange } from "./connection/contractChanges";
import type { CoreServices } from "./coreServices";
import { isCaptainInput } from "./devices/captainPlaces";
import { RemoteLoginRefusedError } from "./devices/remoteLogin";
import { accountHandlers } from "./dispatcher/accountHandlers";
import { createActionTrail } from "./dispatcher/actionTrail";
import { appearanceHandlers } from "./dispatcher/appearanceHandlers";
import { automationHandlers } from "./dispatcher/automationHandlers";
import { browserHandlers, NO_TASK_BROWSERS } from "./dispatcher/browserHandlers";
import { buildMenuHandlers } from "./dispatcher/buildMenuHandlers";
import { answerCall, CALL_CHANNELS, isCallChannel } from "./dispatcher/callHandlers";
import { cardMediaHandlers } from "./dispatcher/cardMedia";
import { cardPressHandlers } from "./dispatcher/cardPressHandlers";
import {
  type CoreHandlers,
  catalogLines,
  createCatalogDispatch,
} from "./dispatcher/catalogDispatch";
import { ChangeLines } from "./dispatcher/changeLines";
import { crewGroupingHandlers } from "./dispatcher/crewGroupingHandlers";
import { deviceReachHandlers } from "./dispatcher/deviceReachHandlers";
import { deviceSignInHandlers } from "./dispatcher/deviceSignInHandlers";
import { deviceSwitchHandlers } from "./dispatcher/deviceSwitchHandlers";
import { dictationHandlers } from "./dispatcher/dictationHandlers";
import { integrationHandlers } from "./dispatcher/integrationHandlers";
import { knowledgeHandlers } from "./dispatcher/knowledgeHandlers";
import { localYesHandlers } from "./dispatcher/localYesHandlers";
import { modelHandlers } from "./dispatcher/modelHandlers";
import {
  answerBrowserFrames,
  answerBrowserPush,
  pairedBrowserHandlers,
} from "./dispatcher/pairedBrowserHandlers";
import { pluginHandlers } from "./dispatcher/pluginHandlers";
import { createStartAtLogin, presenceHandlers } from "./dispatcher/presenceHandlers";
import { projectHandlers } from "./dispatcher/projectHandlers";
import { repoHandlers } from "./dispatcher/repoHandlers";
import { resetHandlers } from "./dispatcher/resetHandlers";
import { retentionHandlers } from "./dispatcher/retentionHandlers";
import { signInActionHandlers } from "./dispatcher/signInActions";
import { createSignInPrompts } from "./dispatcher/signInPrompts";
import { starHandlers } from "./dispatcher/starHandlers";
import {
  answerTerminal,
  isTerminalChannel,
  TERMINAL_CHANNELS,
  terminalRefusals,
} from "./dispatcher/terminalHandlers";
import type { CoreEventSink } from "./events";
import { homeMoveHandlers } from "./homeMove/handlers";
import type { OutgoingHomeMove } from "./homeMove/outgoing";
import { setAsideHandlers } from "./homeMove/setAsideHome";
import type { HostCapabilities } from "./host";
import { withPlaceQuestion } from "./orchestrator/placeQuestion";
import { projectFilterOf } from "./orchestrator/projectFilter";
import type { OwnWindow } from "./ownWindow";
import { answerPhoneAsk, isPhoneAsk, phoneOnly } from "./phoneAsks";
import type { CustomApiFileSource } from "./pi/customApiFileSource";
import { releaseNotesView } from "./releaseNotes/shown";
import { secretsHandlers } from "./secrets/handlers";
import { plainSettingsChannels } from "./settingsChannels";
import type { SignInReturns } from "./signInReturns";
import { SilencesHeard } from "./silence/heard";
import { standbyHandlers } from "./standby/handlers";
import type { Standbys } from "./standby/wiring";
import { recordStartAtLogin } from "./storage/startAtLoginRecord";
import { DeviceTailscaleHub } from "./tailscale/deviceTailscale";
import { recentFeed } from "./tasks/taskFeed";
import { taskRowChannels } from "./tasks/taskRowChannels";
import { dispatcherHomeUpdates } from "./update/homeUpdateWiring";
import { createUpdateHold } from "./update/updateHold";
import { homeViewWindows, pickerAt, type ViewWindows } from "./viewWindows";
import { projectPageFile } from "./workspace/projectPage";

/**
 * Who asks the core: the captain or Firstmate (`ActionActor`), or a paired
 * computer that runs work, about a conversation it holds for this home
 * (src/shared/work.ts). Only the connection stamps a device, from the
 * pairing its socket proved.
 */
export type CoreActor = ActionActor | { kind: "device"; deviceId: string };

/** A Crewmate tab read answered with the lines from the first one that moved (`crewmate-transcript-tails.md`). */
const CREWMATE_TRANSCRIPT_TAILS = contractChange("crewmate-transcript-tails");

/**
 * Remote Login refusals always carry their typed kind and lines; other failures reject.
 * `uncertain` goes only to a caller that sent a field of the same contract change
 * (`joined-ubuntu-update`), since an older view's strict reader refuses it.
 */
async function refusalAsAnswer<T>(
  run: () => Promise<T>,
  readsUncertain = false,
): Promise<T | RemoteLoginRefusedAnswer> {
  try {
    return await run();
  } catch (caught) {
    if (caught instanceof RemoteLoginRefusedError)
      return {
        refused: caught.refusal,
        lines: [...caught.lines],
        ...(readsUncertain && caught.uncertain ? { uncertain: true as const } : {}),
      };
    throw caught;
  }
}

/**
 * The core's inbound side (daemon study D1): one transport-agnostic entry
 * point for every `surface: "core"` channel in the contract.
 *
 * `dispatch(channel, rawArgs, actor)` takes UNVALIDATED args and zod-parses them
 * itself, so validation belongs to the protocol rather than to whichever
 * adapter happens to carry it. The desktop adapter (src/main/ipc/index.ts)
 * stamps captain; Firstmate's app tools supply its code-stamped wake and
 * named action; the connection stamps the device that asks a work request.
 * Older core clients default to captain. A work request (`reach: "work"`)
 * is answered only for a device, and a device is answered nothing else.
 */
export type CoreDispatch = <C extends CoreInvokeChannel>(
  channel: C,
  rawArgs: unknown,
  actor?: CoreActor,
  /**
   * Who asked, when pictures can go back to it: the window or the
   * connection that asks to watch a task's browser (`BrowserViews`).
   */
  viewer?: BrowserViewer,
) => Promise<InvokeResponse<C>>;

/**
 * The requests that need to know who watches: the pictures go to it alone.
 * Only a window asks them, so `infinitary-axi` reaches none (`commandReaches`).
 */
export const VIEWER_CHANNELS: ReadonlySet<CoreInvokeChannel> = new Set<CoreInvokeChannel>([
  "inf:browser:watch",
  "inf:browser:unwatch",
  "inf:browser:size",
  // This computer's window, named by its own connection: it says it is
  // open, and holds the crew's saved work while it installs an update.
  "inf:own-window:here",
  "inf:update:hold",
  // It says whether it holds words not yet sent, on that same connection.
  "inf:own-window:unsent-words",
  // A Copy value's value goes to the window that was asked to write it, alone.
  "inf:own-window:secret-copy",
  // A window in a program of its own, named by its connection, says whether it is in front
  // and whether someone is at its computer.
  "inf:window:front",
  "inf:window:someone-here",
  // A call is the window's that started it: its voice and state go back there alone.
  ...CALL_CHANNELS,
  ...TERMINAL_CHANNELS,
  // A paired browser's frames are its own: its key, and the mounts it made (docs/browser-door.md, "Frames").
  "inf:browsers:frame-mount",
  "inf:browsers:frame-unmount",
  // Its notifications too: the subscription is the asking browser's (docs/browser-door.md, "Notifications").
  "inf:browsers:push-key",
  "inf:browsers:push",
]);

/** A request that names the window asking it, asked by something that is not a window. */
const OWN_WINDOW_ONLY = "Only this computer's own window asks this of its first mate.";

/** Whether a window is in front or someone is at its computer, said by something that is not a window. */
// i18n-exempt: an error for a caller that is not a window, never shown
const WINDOW_ONLY = "Only a window says whether it is in front or someone is at its computer.";
// i18n-exempt: a refusal only a hand-made call meets; a window's own connection names it
const CALL_WINDOW_ONLY = "Only a window holds a call: it plays the voice and hears the microphone.";

function refuse(words: string): () => never {
  return () => {
    throw new Error(words);
  };
}

export type CoreDispatcherOptions = {
  services: CoreServices;
  host: HostCapabilities;
  emit: CoreEventSink;
  /** The first mate's change recorded: its operation, its catalog line, and what it says. */
  onActionRecorded?: (id: string, action: ActionName, value: Record<string, unknown>) => void;
  /** The waiting sign-ins another computer may hand a browser's return to (`startCore`). */
  signInReturns?: SignInReturns;
  /**
   * This computer's window, for a first mate a command started: what only a
   * program in the person's session can do is asked of it (`OwnWindow`).
   * Absent for a first mate that runs in the window's own program.
   */
  ownWindow?: OwnWindow;
  /** Moving the first mate to another computer (`OutgoingHomeMove`); refused when absent. */
  homeMove?: OutgoingHomeMove;
  /** The live copies on other computers (docs/devices.md, "Keeping a copy on another computer"). */
  standbys?: () => Standbys | undefined;
  /** The connection file this computer reads custom connections from; refused when absent. */
  customApiFile?: CustomApiFileSource;
  /** The windows the first mate asks; a test hands its own. */
  viewWindows?: ViewWindows;
};

export function createCoreDispatcher(options: CoreDispatcherOptions): CoreDispatch {
  const { services, host, emit, ownWindow } = options;
  const policyNow = () => services.policy.current().effective;
  const withoutDisabledBrowser = <
    T extends Parameters<typeof withoutBrowserAttachment>[0] & { taskId?: string | undefined },
  >(
    card: T,
  ): T =>
    card.taskId && services.browserDisabled?.(card.taskId) ? withoutBrowserAttachment(card) : card;
  /** An open card as the captain's screens draw it. */
  const drawn = (card: Card): Card =>
    withPlaceQuestion(withoutDisabledBrowser(card), services.tasks);
  const browserViews = new BrowserViews(() => services.browsers);
  const customApiFile = () => {
    if (!options.customApiFile) throw new Error("This computer reads no connection file.");
    return options.customApiFile;
  };
  /** The windows the first mate asks their own Settings (`./viewWindows.ts`). */
  const viewWindows = options.viewWindows ?? homeViewWindows(services.workDevices);
  if (services.browserData) services.browserData.filePicker = pickerAt(viewWindows);
  /** Built-in Tailscale controls across the home and every connected desktop computer. */
  const deviceTailscale = new DeviceTailscaleHub({
    devices: () => services.devices.list(),
    home: services.tailscale,
    work: services.workDevices,
    hasView: (deviceId) => services.workDevices.controlling(deviceId),
    viewWindows,
    emit,
  });
  services.devices?.subscribe?.(() => deviceTailscale.devicesChanged());
  const silencesHeard = new SilencesHeard({
    nameOf: (deviceId) => services.devices.list().find((device) => device.id === deviceId)?.name,
    broadcastEvent: services.broadcastEvent,
  });
  services.workDevices?.onViewDevice?.(() => deviceTailscale.devicesChanged());
  services.workDevices?.onWorkDevice?.(() => deviceTailscale.devicesChanged());
  const startAtLogin = createStartAtLogin(services, host, ownWindow);
  // The crew's work held saved while this computer's window installs an update.
  const updateHold = createUpdateHold(
    {
      save: (saveOptions) => services.supervisor.updates.saveForUpdate(saveOptions),
      release: () => services.supervisor.updates.releaseUpdate(),
      resuming: () => services.supervisor.updates.resumingAfterUpdate(),
    },
    () => host.relaunch?.(),
  );

  /**
   * What the Scheduler says of a change to a rule this dispatcher runs: the
   * words of its trail, in place of a feed line of the Scheduler's own
   * (docs/automation.md, "Where it shows"). Each catalog change has its own,
   * since two may run at once (`dispatcher/changeLines.ts`).
   */
  const automation = new AsyncLocalStorage<{ said?: string }>();
  const say = (text: string) => {
    const change = automation.getStore();
    if (change) change.said = text;
  };

  const signInPrompts = createSignInPrompts(services, host, emit);

  const accounts = accountHandlers(services);
  const signInActions = signInActionHandlers(services, {
    stoppable: signInPrompts.stoppable,
    reapplyCustomFile: () => options.customApiFile?.reapply(),
  });
  // A panel's or a card's read names each Claude account as `v_feed_v1` does,
  // from the newest reading's names (`panel-read-names.md`).
  const namedFor = <T>(read: PanelRead | undefined, value: T): T =>
    read?.panel ? panelNamed(value, services.quota.latest()?.panelSignInNames ?? []) : value;

  const handlers: CoreHandlers = {
    "inf:app:healthcheck": () => ({
      ok: true as const,
      version: host.app.version,
      platform: host.app.platform,
      protocolVersion: PROTOCOL_VERSION,
      capabilities: [...HOME_CAPABILITIES],
      changes: [...CONTRACT_CHANGES.names],
    }),
    "inf:converse": async (turn) => {
      // Acceptance (including thread replies) stamps first-run state inside Firstmate.
      const projectFilter = projectFilterOf(turn, services.captainPlaces.fromPhone());
      const captainPlace = services.captainPlaces.place();
      await services.firstmate.converse({
        ...prepareComposerTurn(turn, services.captainPlaces.sourceComputer()),
        projectFilter,
        ...(captainPlace ? { captainPlace } : {}),
      });
      return { ok: true as const };
    },
    "inf:conversation:take-back": ({ askId }) => services.firstmate.takeBack(askId),
    "inf:conversation:last-turn": () => services.tasks.capture.lastTurn(),
    "inf:conversation:thread": (request) => services.tasks.capture.conversation(request),
    "inf:pictures:sent": (owner, number) => services.tasks.capture.sentPicture(owner, number),
    "inf:conversation:state": () => ({
      busy: services.firstmate.isBusy(),
      turn: services.firstmate.stop.offer.read(),
    }),
    "inf:firstmate:interrupt": async ({ turnId }) => ({
      outcome: await services.firstmate.stop.interrupt(turnId),
    }),
    "inf:firstmate:try-again": ({ askId }) => ({
      outcome: services.firstmate.stop.tryAgain(askId) ? "trying" : "gone",
    }),
    "inf:task:abort": async (taskId) => {
      await services.supervisor.sessions.abort(taskId);
      return { ok: true as const };
    },
    // The Crewmate tab's composer: the captain's own line, and his ⌃C or Stop.
    // A /feedback line goes to the first mate as a feedback request about this
    // task, never to its crewmate (docs/feedback.md, "Where it starts").
    "inf:task:steer": async (taskId, text, more) => {
      if (!isFeedbackRequest(text))
        return services.supervisor.steer.steerFromCrewmateTab(taskId, text, more);
      const { images, files, attachedFiles } = more ?? {};
      const captainPlace = services.captainPlaces.place();
      await services.firstmate.converse({
        ...prepareComposerTurn(
          { text, taskId, images, files, attachedFiles },
          services.captainPlaces.sourceComputer(),
        ),
        ...(captainPlace ? { captainPlace } : {}),
      });
      return { ok: true as const };
    },
    "inf:task:interrupt": (taskId) => services.supervisor.steer.interruptFromCrewmateTab(taskId),

    ...taskRowChannels(() => services.supervisor.hostOps, services.tasks),
    "inf:task:close-done": (taskId) => services.supervisor.hostOps.closeDoneFromRecord(taskId),

    "inf:task:delete": async (taskId) => {
      // Behaves like discard (task-system P0): the worktree goes, the
      // record closes as discarded, its session stays (D2).
      await services.supervisor.settling.settle.requestDiscard(taskId);
      return { ok: true as const };
    },
    // A started task's move to another computer (docs/helper.md) or model (docs/task-record.md).
    "inf:task:move-options": (taskId) => services.supervisor.moves.moveOptions(taskId),
    "inf:task:switch-model": (taskId, to) => services.supervisor.moves.switchModel(taskId, to),
    "inf:task:switch-options": (taskId) => services.supervisor.moves.switchOptions(taskId),
    "inf:task:switch-effort": async (taskId, to) =>
      services.supervisor.moves.switchEffort(taskId, to),
    "inf:task:move": async (taskId, to, options) => {
      const done =
        to === null
          ? await services.supervisor.moves.cancelComputerMove(taskId, "captain")
          : await services.supervisor.moves.requestComputerMove(
              taskId,
              to,
              "captain",
              [],
              options?.leaveBehind === true,
            );
      return done.ok
        ? { ok: true as const, text: done.text }
        : { ok: false as const, text: done.text };
    },
    ...repoHandlers(services),
    "inf:computers:resources": (...demand) => services.computerResourceFeed.readAs(demand[0]),
    "inf:computers:presence": () => computerPresenceOf(services.computers.list()),
    "inf:computers:directions": () => services.computerDirections(),

    // Devices and pairing (docs/devices.md): the link goes back to this
    // Mac's own window only; the catalog keeps making one the captain's.
    "inf:devices:list": () => services.computers.list(),
    "inf:devices:invite": (request) => services.inviteDevice(request),
    "inf:devices:remove": (deviceId, when) => services.computers.remove(deviceId, when),
    ...deviceSwitchHandlers(services),
    "inf:devices:rename": (...a) => services.devices.rename(...a, services.ownComputerName),
    // Answered in `Computers.foldAsked`, which knows the window that asked.
    "inf:devices:fold": () => Promise.reject(new Error("Only a Mac's own window folds its entry.")),
    "inf:devices:keep": (deviceId) => services.computers.keep(deviceId),
    "inf:devices:update-later": (deviceId) => services.computers.updateLater(deviceId),
    "inf:devices:restart": (deviceId) => services.computers.restart(deviceId),
    "inf:devices:carry-on": (from, to) => services.computers.carryOn(from, to),
    "inf:devices:push": phoneOnly("inf:devices:push"),
    "inf:devices:phone-tailscale": phoneOnly("inf:devices:phone-tailscale"),
    // This Mac's own SSH connection to a computer it added by its address
    // (docs/devices.md, "Through the home's SSH"): the captain's Try again,
    // and his Change address.
    "inf:devices:try-again": (deviceId) => ({
      tried: services.sshConnections.tryAgain(deviceId),
    }),
    // A Mac's row's Fix it (docs/devices.md, "A Mac that has not finished
    // setting up"): its window, connected now, checks its work half again.
    "inf:devices:fix-work": (deviceId) => ({ asked: services.computers.fixWork(deviceId) }),
    // The row's Update of an app behind (docs/devices.md, "Updating the app open there").
    "inf:devices:update-app": (deviceId) => ({ asked: services.computers.updateApp(deviceId) }),
    // Answered by `Computers.appFollowAsked`, which knows the app whose connection told it.
    "inf:devices:app-follow": () => {
      throw new Error(APP_FOLLOW_ONLY);
    },
    // Answered by `Computers.workSetupAsked`, which knows the Mac whose window told it.
    "inf:devices:work-setup": () => {
      throw new Error(WORK_SETUP_ONLY);
    },
    "inf:devices:change-address": (deviceId, address) =>
      refusalAsAnswer(() => services.remoteLogin.changeAddress(deviceId, address)),
    // Every build offers them on the Mac where Firstmate lives, + A phone
    // included (docs/devices.md, "Settings -> Devices").
    "inf:devices:shown": () => ({ shown: true }),
    ...pairedBrowserHandlers(services),
    "inf:devices:stop": (linkId) => {
      services.devices.stop(linkId);
      return { ok: true as const };
    },
    // Adding a Mac by its address, and updating Firstmate there, over the
    // captain's own SSH (docs/devices.md, "Adding a computer by its address").
    // Another Firstmate's Mac is asked about once; `leave` is the captain's yes.
    // An add the first mate's card began tells the first mate how it ended.
    "inf:devices:add": (address, options) =>
      services.cardAdds.watch(address, () => services.remoteLogin.addOrAsk(address, options)),
    // Join by its address from the window beside a command (docs/run.md,
    // "Joining another computer"): this first mate keeps the SSH trust, so
    // it asks there, and only the window's program hears the link.
    "inf:devices:link-at": (address, options) => services.remoteLogin.linkAt(address, options),
    // Setting the first mate up on another computer from the welcome screen
    // (docs/first-launch.md, "Setting it up from here"), on the person's click.
    "inf:devices:home-at": (address, options) => services.remoteLogin.homeAt(address, options),
    "inf:devices:home-at-cancel": (address) => {
      services.remoteLogin.cancelHomeAt(address);
      return { ok: true as const };
    },
    "inf:devices:update": (deviceId, options) =>
      refusalAsAnswer(
        () => {
          // The captain's Match is their yes to that computer running this
          // Mac's source, asked once per computer (docs/devices.md, "Matching the home's build").
          services.computers.allowSource(deviceId);
          return services.computers.update(deviceId, options);
        },
        options?.address !== undefined || options?.packageFallback === true,
      ),
    ...deviceReachHandlers(services),
    "inf:devices:tailscale:get": () => services.tailscale.status(),
    "inf:devices:tailscale:devices": () => deviceTailscale.list(),
    "inf:devices:tailscale:set": ({ enabled, deviceId }) => {
      refuseUnless(policyNow(), ["phones", "work-computers"]);
      return deviceTailscale.setEnabled(deviceId, enabled);
    },
    "inf:devices:tailscale:logout": (input) => deviceTailscale.logout(input?.deviceId),
    // Where a project's next task starts (docs/helper.md, "Runs on"): only a
    // computer that runs work on the list, or null for this Mac.
    "inf:devices:runs-on": (repoId, deviceId) => {
      try {
        const resolved =
          deviceId === null ? null : resolveTakingWork(deviceId, services.devices.list());
        return services.repos.setRunsOn(repoId, resolved === "this-mac" ? null : resolved);
      } catch (caught) {
        // A refused change is a feed line, as a refused project setting is.
        const text = caught instanceof Error ? caught.message : String(caught);
        services.broadcastEvent({
          type: "firstmate_note",
          text: `Could not change where the project runs - ${text}`,
        });
        throw caught;
      }
    },
    ...deviceSignInHandlers(services, { accounts, signInActions, prompts: signInPrompts }),

    "inf:cards:list": () => services.supervisor.cards.ended.stack().map(drawn),
    "inf:cards:places": () => {
      const { places, rows } = services.supervisor.cards.places();
      return { places, rows: rows.map(drawn) };
    },

    ...cardPressHandlers(services),

    "inf:cards:minimize": (cardId, minimized) => {
      services.supervisor.cards.setMinimized(cardId, minimized);
      return { ok: true as const };
    },
    "inf:cards:show": (cardId) => {
      const { cards } = services.supervisor;
      const aside = cards.ended.get(cardId)?.minimized === true;
      if (cards.has(cardId) || aside) cards.showOpenCard(cardId);
      const open = cards.shown(cardId);
      if (open) return withPlaceQuestion(open, services.tasks);
      const past = cards.past(cardId);
      if (!past) throw new Error(`No card ${cardId}. Read its id from the task record.`);
      if (!aside) services.broadcastEvent({ type: "past_card_shown", cardId });
      return withPlaceQuestion(past, services.tasks);
    },
    // Pointing, as show-card does (primitives/app-actions.md): the window
    // opens the record or the Settings page, and nothing is stored.
    "inf:tasks:show": (ref) => {
      const task = services.tasks.get(ref) ?? services.tasks.byKey(ref);
      if (!task) throw new Error(`No task ${ref}. Read its key from the task board or tasks.`);
      services.broadcastEvent({ type: "task_record_shown", taskId: task.id });
      return { id: task.id, key: task.key ?? "", title: task.title };
    },
    "inf:settings:show": (show) => {
      services.broadcastEvent({
        type: "settings_shown",
        section: show.section,
        ...(show.item ? { item: show.item } : {}),
      });
      return { ok: true as const };
    },

    "inf:cards:thread": (cardId) => services.supervisor.cards.thread(cardId),
    "inf:cards:drafts": () => services.cardDrafts.read(),
    "inf:cards:review-models": (cardId, actionId) =>
      services.supervisor.cardActions.reviewModels.read(cardId, actionId),
    ...buildMenuHandlers(services),
    "inf:cards:draft": (cardId, change) => services.cardDrafts.change(cardId, change),

    ...cardMediaHandlers(services),

    // The captain's click on a card's page from its task's project
    // (docs/task-browser.md, "A page from the project"): only the path the
    // host wrote on the card, checked again inside the project folder as it
    // is now, and opened in the task's own browser with the captain in
    // control. The card is left as it was; the answer names the browser
    // for the view to open on.
    "inf:cards:open-page": async (cardId) => {
      const card = services.supervisor.cards.snapshot().find((shown) => shown.id === cardId);
      const page = card?.attachment;
      if (page?.kind !== "page" || page.taskId !== card?.taskId) {
        return { refusal: "This card has no page to open." };
      }
      const record = services.tasks.get(page.taskId);
      const repo = record?.repoId ? services.repos.get(record.repoId) : undefined;
      if (!repo) return { refusal: "This page's project is no longer in Settings → Projects." };
      const found = projectPageFile(repo.path, page.path);
      if ("refusal" in found) return { refusal: found.refusal };
      if (services.browserDisabled?.(page.taskId)) return { refusal: browserPolicyResult().text };
      if (!services.browsers) return { refusal: NO_TASK_BROWSERS };
      const opened = await services.browsers.openPage(page.taskId, {
        folder: repo.path,
        path: page.path,
      });
      return opened.ok ? { browser: opened.handle } : { refusal: opened.text };
    },

    "inf:cards:file": (cardId, fileId, offset) => services.cardFiles.piece(cardId, fileId, offset),
    "inf:cards:past": (cardId) => {
      const past = services.supervisor.cards.past(cardId);
      return past ? withPlaceQuestion(past, services.tasks) : null;
    },
    "inf:cards:show-past": (cardId) => {
      const past = services.supervisor.cards.past(cardId);
      if (!past)
        throw new Error(
          `No closed card ${cardId}. Read the card id from the task's closing resolution (tasks by key); a card still on the stage is already shown.`,
        );
      services.broadcastEvent({ type: "past_card_shown", cardId });
      return withPlaceQuestion(past, services.tasks);
    },

    // What's new (docs/release-notes.md "Reading a note again"): the notes the
    // app showed, and the one door that brings one forward as it was shown.
    "inf:release-notes:list": () =>
      releaseNotesView(services.settings.getReleaseTracking(), host.app.version),
    "inf:release-notes:show": (version) => {
      const { notes } = releaseNotesView(services.settings.getReleaseTracking(), host.app.version);
      const note = releaseNoteToShow(notes, version);
      if (!note)
        throw new Error(
          version
            ? `No release note for ${version} was shown here. Read the versions from ${seatTool("app_state")}.`
            : "No release notes yet.",
        );
      const open = services.supervisor.cards.has(note.cardId);
      if (!open && !services.supervisor.cards.past(note.cardId))
        throw new Error(`The release note for ${note.version} can no longer be read.`);
      services.broadcastEvent({
        type: open ? "open_card_shown" : "past_card_shown",
        cardId: note.cardId,
      });
      return { ...note, open };
    },

    ...starHandlers(services),

    "inf:settings:listings:get": (fresh) => services.listings.view(fresh),
    "inf:settings:listings:find": (ask) => services.listings.find(ask),
    "inf:settings:listings:look": (id) => services.listings.look(id),
    "inf:settings:listings:picture": (ask) => services.listings.picture(ask),
    "inf:settings:listings:add": (id) => services.listings.add(id),

    "inf:cards:seen": (cardId, offerId) => {
      services.supervisor.cards.seen(cardId, offerId);
      return { ok: true as const };
    },

    "inf:cards:seen-update": (cardId, lifecycleId, updateId) => {
      services.supervisor.cards.seenUpdate(cardId, lifecycleId, updateId);
      return { ok: true as const };
    },

    // A reply never moves its card (docs/card-threads.md); an older view's
    // fourth argument, whether the card was leaving, is read no more.
    "inf:cards:reply": (cardId, payload, submission) =>
      services.supervisor.cardActions.replyFromView(
        cardId,
        payload,
        submission,
        projectFilterOf(payload, services.captainPlaces.fromPhone()),
      ),

    "inf:app:first-run": () => services.firstRun.view(),
    "inf:app:first-run:crew-word": (word) => services.firstRun.noteCrewWord(word),

    ...dictationHandlers(services.dictation, host.voice, host.app, emit),
    ...presenceHandlers(services, host, startAtLogin, emit),

    // Answered below, where the window that answers is known.
    "inf:view:answer": () => {
      throw new Error("A window's answer is heard only from that window.");
    },
    "inf:view:tailscale": () => ({ ok: true as const }),
    "inf:own-window:answer": (id, answer) => {
      ownWindow?.answer(id, answer);
      return { ok: true as const };
    },
    "inf:own-window:focused": () => {
      services.quota.onWindowFocus();
      services.personal.windowFocused();
      return { ok: true as const };
    },
    "inf:settings:keys:get": () => services.preferences.keymap(),
    "inf:settings:keys:set": (keymap) => {
      services.preferences.setKeymap(keymap);
      return { ok: true as const };
    },
    "inf:runbooks:files": (request) =>
      services.runbooks.files(request.kind === "builtin" ? request.id : undefined),
    "inf:runbooks:read": (request, file, offset) =>
      services.runbooks.readFile(request.kind === "builtin" ? request.id : undefined, file, offset),
    // Only the local window gets a path, with a private copy for built-ins.
    "inf:runbooks:folder": (request) =>
      request.kind === "personal"
        ? services.runbooks.personalFolder()
        : services.runbooks.view(request.id, host.temporaryDir?.() ?? tmpdir()),
    // Each names the window that asks, which only its own connection does (`answerViewer`).
    "inf:own-window:here": refuse(OWN_WINDOW_ONLY),
    "inf:own-window:unsent-words": refuse(OWN_WINDOW_ONLY),
    "inf:update:hold": refuse(OWN_WINDOW_ONLY),
    "inf:own-window:secret-copy": refuse(OWN_WINDOW_ONLY),
    "inf:window:front": refuse(WINDOW_ONLY),
    "inf:window:someone-here": refuse(WINDOW_ONLY),
    "inf:call:start": refuse(CALL_WINDOW_ONLY),
    "inf:call:audio": refuse(CALL_WINDOW_ONLY),
    "inf:call:card": refuse(CALL_WINDOW_ONLY),
    "inf:call:moved": refuse(CALL_WINDOW_ONLY),
    "inf:call:output": refuse(CALL_WINDOW_ONLY),
    // The first mate's own end; a window's comes with its viewer (`answerViewer`).
    "inf:call:end": (callId) => {
      services.calls.end(callId);
      return { ok: true };
    },
    ...terminalRefusals(),
    ...localYesHandlers(services),

    "inf:update:check": () => services.updateChecker.checkNow(),
    "inf:update:channel": (channel) => {
      if (!services.updateChecker.setChannel)
        throw new Error("This installation does not support changing its update channel here.");
      return services.updateChecker.setChannel(channel);
    },

    "inf:update:open-release": async () => {
      await services.updateChecker.openReleasePage();
      return { ok: true as const };
    },

    // Only a local install can carry allowPasswordFree. A paired window uses a separate SSH step.
    "inf:admin-step:home": (request) => services.adminSteps.ask(request),
    "inf:update:install": (options) => services.updateChecker.install(options),
    ...dispatcherHomeUpdates(options),
    "inf:update:later": () =>
      services.updateChecker.later?.() ?? services.updateChecker.getStatus(),

    ...retentionHandlers(services),

    // Settings' rows Set by your organization (docs/managed-policy.md).
    "inf:policy:get": () => services.policy.current(),

    // Settings' rows on a Claude Code policy (docs/harness-policies.md).
    "inf:claude-policy:get": () => services.claudePolicy(),

    ...setAsideHandlers(services),

    ...knowledgeHandlers(services),

    // The feed is a view (task-system P3): the record's own feed-worthy
    // timeline events merged with the few task-less activity lines.
    "inf:feed:recent": (read) => namedFor(read, recentFeed(services.tasks, services.activity, 200)),

    "inf:crew:counts": () => services.supervisor.facts.crewCounts(),

    "inf:tasks:board": (read) => services.taskProtocol.boardRead(read),

    "inf:tasks:detail": async (taskId, read) =>
      namedFor(read, await services.taskProtocol.detailRead(taskId)),

    // The task card's Crewmate tab (docs/task-card-tabs.md, "The Crewmate tab").
    // The window on this computer applies a tail itself; a paired view or phone only once its hello lists it.
    "inf:tasks:crewmate": (taskId, held) =>
      services.taskProtocol.crewmateRead(
        taskId,
        held,
        !askedFromAView() || askingViewLists(CREWMATE_TRANSCRIPT_TAILS),
      ),

    "inf:tasks:crewmate:live": (taskId) =>
      services.crewLive.read(taskId, services.supervisor.facts.turnStartedAt(taskId)),

    "inf:tasks:crewmate:result": (taskId, ref) => services.taskProtocol.crewmateResult(taskId, ref),

    "inf:tasks:crewmate:picture": (taskId, ref) =>
      services.taskProtocol.crewmatePicture(taskId, ref),

    "inf:tasks:secret": (taskId, ask) =>
      services.taskProtocol.secret(taskId, ask, services.crewLive.writing(taskId)),

    "inf:tasks:search": (query, read) => services.taskProtocol.search(query, read),
    "inf:tasks:keys": (keys) => services.taskProtocol.byKeys(keys),
    "inf:tasks:asks": () => services.askBoard.read(),

    "inf:tasks:opened": (taskId) => ({ opened: services.tasks.markOpened(taskId) }),

    ...browserHandlers(services),

    ...projectHandlers(services),

    "inf:quota:snapshot": () => services.quota.latest() ?? null,

    // Settings' Refresh and command search's Recheck allowance are the
    // first mate's recheck: a switched login is read first, and a seat paused
    // on a spent allowance reads its way back.
    // Each computer that runs work in reach reads its own allowance at the
    // same time; its reading arrives as its sign-ins.
    "inf:quota:refresh": async () => {
      const [snapshot] = await Promise.all([
        services.firstmate.recheckAllowance(),
        services.deviceSignIns.readAllowance(),
      ]);
      return snapshot ?? null;
    },

    // Opening Subscriptions reads the allowances only a press reads.
    "inf:quota:opened": async () => {
      void services.deviceSignIns.readAllowance("opened");
      return (await services.allowanceOpened?.()) ?? services.quota.latest() ?? null;
    },

    // A computer that runs work checks its own account (`model-check-on-computers`).
    "inf:models:check": async (accountId, deviceId) =>
      deviceId
        ? services.computerPort.at(deviceId).signIns.checkModels(accountId)
        : ((await services.checkModels?.(accountId)) ?? { outcome: "none" }),

    "inf:quota:models": () => services.quota.latestModels() ?? null,

    "inf:settings:routing:get": () => services.settings.getRoutingSettings(),

    "inf:settings:routing:set": (settings) => {
      services.settings.setRoutingSettings(settings);
      return services.settings.getRoutingSettings();
    },

    ...appearanceHandlers(services),
    ...crewGroupingHandlers(services, (look) => outer("inf:settings:appearance:set", [look])),

    // What a panel reads of each named setting (`settings.current`): the
    // line's own current answer, cut to its panel value (src/shared/panelSettings.ts).
    "inf:settings:current": (names) =>
      panelSettingsNow(names, async (name) => {
        // The saved limit alone: the line's own answer also walks recent usage.
        if (name === "cost-limit") return { limit: services.settings.getTaskCostLimit() };
        const current = ACTIONS[name].current;
        if (!current) throw new Error(`${name} holds no setting to read.`);
        return (handlers as unknown as Record<string, () => unknown>)[current]?.();
      }),

    "inf:settings:layout:get": () => services.settings.getLayout(),

    "inf:settings:layout:set": (layout) => services.preferences.setLayout(layout),

    // The host-owned switch (Step 5): the window's control is the only
    // caller, so the reason is always the captain's own.
    "inf:settings:panels:set": (enabled) =>
      services.preferences.setPersonalPanels(enabled, "captain"),

    "inf:shell:preferences": () => services.preferences.get(),

    // The two switches (roadmap 1.4): every write goes through the one
    // writer, which pushes the whole view back as `inf:sharing`.
    "inf:settings:sharing:get": () => services.sharing.get(),

    "inf:settings:sharing:set": (channel, enabled) => services.sharing.setSwitch(channel, enabled),

    "inf:settings:sharing:viewed": (channel) => services.sharing.markViewed(channel),

    "inf:settings:sharing:preview": () => services.sharing.preview(),

    "inf:settings:sharing:ask": (answer) => services.sharing.answerAsk(answer),

    "inf:settings:sharing:phone": phoneOnly("inf:settings:sharing:phone"),
    "inf:settings:sharing:report-preview": phoneOnly("inf:settings:sharing:report-preview"),
    "inf:settings:sharing:report": phoneOnly("inf:settings:sharing:report"),

    // Cards shared as links (docs/card-links.md): only create and update send any part of a card.
    "inf:card-links:get": () => services.cardLinks.view(),

    "inf:card-links:card": (cardId) => services.cardLinks.cardState(cardId),

    "inf:card-links:preview": (cardId, choices, look) =>
      services.cardLinks.preview(cardId, choices, look),

    "inf:card-links:post": (cardId, choices, look) =>
      services.cardLinks.post(cardId, choices, look),

    "inf:card-links:post-switch": (on) => services.cardLinks.postSwitch(on),

    "inf:card-links:create": (cardId, choices, look) =>
      services.cardLinks.create(cardId, choices, look),

    "inf:card-links:update": (linkId, choices, look) =>
      services.cardLinks.update(linkId, choices, look),

    "inf:card-links:end": (linkId) => services.cardLinks.end(linkId),

    "inf:card-links:show-decision": (linkId, on) => services.cardLinks.showDecision(linkId, on),

    // Votes and notes from a card's links, for the author's windows alone (docs/card-links.md).
    "inf:card-link-input:counts": () => services.cardLinkInput.counts(),

    "inf:card-link-input:card": (cardId) => services.cardLinkInput.input(cardId),

    "inf:card-link-input:remove": (cardId, noteId) => services.cardLinkInput.remove(cardId, noteId),

    ...plainSettingsChannels(services),
    "inf:settings:notifications:get": () => services.settings.getNotificationsEnabled(),

    "inf:settings:notifications:set": (enabled) => {
      services.settings.setNotificationsEnabled(enabled);
      return services.settings.getNotificationsEnabled();
    },

    ...modelHandlers(services, emit),

    // Decision models (S7b). The row and the key are separate calls on
    // purpose: nothing here ever returns a key.
    "inf:settings:decisions": () => services.decisions.view(),

    "inf:settings:decisions:set": (decisions) => services.decisions.setSettings(decisions),

    "inf:decisions:key:set": (id, key) => services.decisions.setKey(id, key),

    "inf:decisions:key:remove": (id) => services.decisions.removeKey(id),

    // Live voice models (docs/live-voice.md): as with Decisions, the key has
    // its own write-only call and nothing here returns it.
    "inf:settings:live-voice": async () => {
      await services.liveVoice.refresh();
      return services.liveVoice.view();
    },
    "inf:settings:live-voice:set": (sent) => services.liveVoice.set(sent),
    "inf:settings:live-voice:style": (sent) => services.liveVoice.setStyle(sent),
    "inf:live-voice:sample": (pick) => services.voiceSamples.hear(pick),
    "inf:live-voice:key:set": (key) => services.liveVoice.setKey(key),
    "inf:live-voice:key:remove": () => services.liveVoice.removeKey(),
    "inf:live-voice:openai-key:set": (key) => services.liveVoice.setOpenAiKey(key),
    "inf:live-voice:openai-key:remove": () => services.liveVoice.removeOpenAiKey(),
    "inf:call:shown": () => ({ shown: true }),
    "inf:call:now": () => services.calls.now,

    "inf:decisions:use:set": (request) => {
      const view = services.decisions.setUse(request);
      services.eventScreenOffer?.turnedOn();
      return view;
    },

    "inf:auth:providers": () => services.providerViews(),

    "inf:accounts:custom:prepare": (input) => services.vault.customPrepare(input),
    "inf:accounts:custom:list": () => services.vault.customViews(),
    "inf:accounts:custom:file": () => customApiFile().view(),
    "inf:accounts:custom:file:set": (path) => customApiFile().set(path),

    "inf:accounts:list": () => services.vault.views(),

    ...signInActions,
    ...accounts,
    ...resetHandlers(services, host),

    // The sign-ins where projects live (git integration PR 1.2): the
    // service pushes the whole view as `inf:forges` after every change.
    "inf:forges:projects": (host) => services.homeForges.projects(host),
    "inf:forges:projects-listed": (host) => services.homeForges.projectsListed(host),

    "inf:forges:list": () => services.forges.view(),

    "inf:forges:changes": () => services.forgeChanges(),

    ...secretsHandlers(services, viewWindows),
    ...homeMoveHandlers(options.homeMove, () => refusalUnless(policyNow(), ["work-computers"])),
    ...standbyHandlers(options.standbys, () => refusalUnless(policyNow(), ["work-computers"])),
    ...integrationHandlers(services, options.signInReturns, say),
    "inf:auth:prompt-reply": (promptId, value, signInId) =>
      signInPrompts.reply(promptId, value, signInId),

    "inf:auth:cancel": (signInId) => signInPrompts.cancel(signInId),

    "inf:observe:enabled": () => ({ enabled: services.observe.enabled }),

    "inf:observe:sessions": () => services.observe.list(),

    "inf:observe:detail": (sessionId) => services.observe.detail(sessionId),

    "inf:observe:live": (sessionId) => services.observe.live(sessionId),

    ...automationHandlers(services, say),
    "inf:usage:summary": (query) => services.usage.summary(query),
    "inf:usage:tasks": (query) => services.usage.tasks(query),
    "inf:usage:task-costs": (query) => services.usage.taskCosts(query),
    "inf:usage:wrapped": (query) => services.usage.wrapped(query),
    "inf:usage:wrapped-refusal": (query) => services.usage.wrappedRefusal(query),
    "inf:usage:reporting": () => services.usage.reporting(),

    "inf:plugins:fetch": (call) => services.pluginFetch(call),
    "inf:sql:query": (request) => services.sql.query(request),
    ...pluginHandlers(services, host, () => outer),
  };

  const { runOf, trail } = createActionTrail(services, options);

  // Each request's guard, before and after reads and trail line (`dispatcher/catalogDispatch.ts`).
  const dispatch = createCatalogDispatch({
    services,
    handlers,
    runOf,
    trail,
    automation,
    viewWindows,
  });

  // A rapid succession of Settings writes is one ordered trail. Without
  // this seam, awaited snapshots can attribute the next write to both calls.
  const changeLines = new ChangeLines(
    (deviceId) => services.devices.list().find((device) => device.id === deviceId)?.name,
  );
  // A large model download must not hold unrelated Settings writes behind it.
  // Its own queue still takes the readiness snapshot after the previous download.
  let voiceTail = Promise.resolve();
  let setupTail = Promise.resolve();
  const commandTails = new Map<string, Promise<void>>();
  /** Each window's own changes, in order (`route`). */
  const windowTails = new Map<string, Promise<void>>();
  // A work request is a device's own, about the conversation it holds; it
  // never touches the action catalog.
  const answerWork = async <C extends WorkInvokeChannel>(
    channel: C,
    rawArgs: unknown,
    actor: CoreActor | undefined,
  ): Promise<InvokeResponse<C>> => {
    if (actor?.kind !== "device")
      throw new Error(`${channel} is asked only by a computer that runs work.`);
    const [request] = parseInvokeRequest(channel, rawArgs);
    // What a computer says of its own sign-ins is not about a task it holds.
    if (channel === "inf:work:sign-in")
      return services.deviceSignIns.step(
        actor.deviceId,
        request as InvokeRequest<"inf:work:sign-in">[0],
      ) as InvokeResponse<C>;
    if (channel === "inf:work:sign-ins")
      return services.deviceSignIns.changed(
        actor.deviceId,
        request as InvokeRequest<"inf:work:sign-ins">[0],
      ) as InvokeResponse<C>;
    if (channel === "inf:work:policy") {
      services.saidPolicies.heard(actor.deviceId, request as InvokeRequest<"inf:work:policy">[0]);
      return { ok: true } as InvokeResponse<C>;
    }
    if (channel === "inf:work:silent") {
      silencesHeard.from(actor.deviceId, request as InvokeRequest<"inf:work:silent">[0]);
      return { ok: true } as InvokeResponse<C>;
    }
    if (channel === "inf:work:memory-stopped")
      return {
        kept: services.memoryStops.heard(
          actor.deviceId,
          request as InvokeRequest<"inf:work:memory-stopped">[0],
        ),
      } as InvokeResponse<C>;
    if (channel === "inf:work:tailscale") {
      const [status, network] = parseInvokeRequest("inf:work:tailscale", rawArgs);
      deviceTailscale.reportedFromWork(actor.deviceId, status, network);
      return { ok: true } as InvokeResponse<C>;
    }
    return services.placed.answer(actor.deviceId, channel, request);
  };

  // A view's watch of a task's browser (docs/task-browser.md, "The view"):
  // the captain's alone, wherever they sit, and its pictures go back to the
  // window or connection that asked.
  const answerViewer = async (
    channel: CoreInvokeChannel,
    rawArgs: unknown,
    viewer: BrowserViewer,
  ): Promise<unknown> => {
    if (channel === "inf:browsers:frame-mount" || channel === "inf:browsers:frame-unmount")
      return answerBrowserFrames(services, channel, rawArgs, viewer);
    if (channel === "inf:browsers:push-key" || channel === "inf:browsers:push")
      return answerBrowserPush(services, channel, rawArgs, viewer);
    const watched = browserViews.answer(channel, rawArgs, viewer);
    if (watched) return watched;
    if (channel === "inf:own-window:here") {
      parseInvokeRequest("inf:own-window:here", rawArgs);
      if (ownWindow) {
        ownWindow.here(viewer);
        // What the system starts at login, remembered in the folder as the
        // window reads it, each time it opens (storage/startAtLoginRecord.ts).
        void startAtLogin().then(
          (enabled) => recordStartAtLogin(services.paths.userData, enabled),
          () => {},
        );
      }
      return { ok: true };
    }
    if (channel === "inf:own-window:unsent-words") {
      const [holds] = parseInvokeRequest("inf:own-window:unsent-words", rawArgs);
      services.unsentWords.hear(viewer, holds);
      return { ok: true };
    }
    if (channel === "inf:own-window:secret-copy") {
      const [token] = parseInvokeRequest("inf:own-window:secret-copy", rawArgs);
      if (!ownWindow) throw new Error(OWN_WINDOW_ONLY);
      return ownWindow.takeSecretCopy(viewer, token);
    }
    if (channel === "inf:update:hold") {
      // An Update now from an older window, its second argument, waits as Update does.
      const [step] = parseInvokeRequest("inf:update:hold", rawArgs);
      return updateHold(viewer, step);
    }
    if (isCallChannel(channel)) return answerCall(services, channel, rawArgs, viewer);
    if (channel === "inf:window:front" || channel === "inf:window:someone-here") {
      const [said] = parseInvokeRequest(channel, rawArgs);
      services.someoneHere[channel === "inf:window:front" ? "front" : "here"](viewer, said);
      return { ok: true };
    }
    if (isTerminalChannel(channel)) return answerTerminal(services, channel, rawArgs);
    const [taskId, size] = parseInvokeRequest("inf:browser:size", rawArgs);
    browserViews.size(viewer, taskId, size);
    return { ok: true };
  };

  const outer = (<C extends CoreInvokeChannel>(
    channel: C,
    rawArgs: unknown,
    actor?: CoreActor,
    viewer?: BrowserViewer,
  ): Promise<InvokeResponse<C>> => {
    if (viewer?.phone) services.someoneHere.phone(viewer);
    if (isWorkInvokeChannel(channel)) return answerWork(channel, rawArgs, actor);
    if (viewer && VIEWER_CHANNELS.has(channel) && (actor ?? { kind: "captain" }).kind === "captain")
      return answerViewer(channel, rawArgs, viewer) as Promise<InvokeResponse<C>>;
    // A paired phone's own word, handed only by that phone (`./phoneAsks.ts`).
    if (isPhoneAsk(channel))
      return answerPhoneAsk(services, channel, rawArgs, actor) as Promise<InvokeResponse<C>>;
    if (channel === "inf:devices:fold")
      return services.computers.foldAsked(rawArgs, actor) as Promise<InvokeResponse<C>>;
    if (channel === "inf:devices:app-follow")
      return services.computers.appFollowAsked(rawArgs, actor) as Promise<InvokeResponse<C>>;
    if (channel === "inf:devices:work-setup")
      return services.computers.workSetupAsked(rawArgs, actor) as Promise<InvokeResponse<C>>;
    if (channel === "inf:view:answer") {
      const [id, answer] = parseInvokeRequest("inf:view:answer", rawArgs);
      return Promise.resolve(viewWindows.answered(id, answer, actor) as InvokeResponse<C>);
    }
    // A paired window's way to this home, kept as that window's (docs/devices.md, "An address a window gave").
    if (channel === "inf:devices:added-address:add") {
      const [address] = parseInvokeRequest("inf:devices:added-address:add", rawArgs);
      if (actor?.kind !== "captain" || !actor.view)
        return Promise.reject(new Error("Only a paired window gives an address."));
      return Promise.resolve(services.devices.addAddress(address, actor.view) as InvokeResponse<C>);
    }
    if (channel === "inf:view:tailscale") {
      const [status, network] = parseInvokeRequest("inf:view:tailscale", rawArgs);
      if (actor?.kind === "captain" && actor.view) {
        deviceTailscale.reportedFromView(actor.view, status, network);
      }
      return Promise.resolve({ ok: true } as InvokeResponse<C>);
    }
    if (actor?.kind === "device")
      return Promise.reject(
        new Error(`${channel} is not a request a computer that runs work asks.`),
      );
    const routed = () =>
      route(channel as Exclude<C, WorkInvokeChannel>, rawArgs, actor) as Promise<InvokeResponse<C>>;
    // The captain's own input names where it came from (docs/devices.md, "Where the captain is").
    const answer = isCaptainInput(channel, actor)
      ? () => services.captainPlaces.during(routed)
      : routed;
    return actor?.kind === "captain" && actor.view
      ? asAView(answer, {
          view: actor.view,
          version: actor.viewVersion,
          changes: actor.viewChanges,
        })
      : answer();
  }) as CoreDispatch;
  return outer;

  function route<C extends Exclude<CoreInvokeChannel, WorkInvokeChannel>>(
    channel: C,
    rawArgs: unknown,
    actor?: ActionActor,
  ): Promise<InvokeResponse<C>> {
    // A read an act runs (Check for updates) writes nothing, so it waits
    // behind no Settings write.
    const lines = catalogLines(channel, actor ?? { kind: "captain" });
    if (invokeContract[channel].effect !== "change" || lines.length === 0)
      return dispatch(channel, rawArgs, actor);
    // The microphone stays open until a call ends, so its end waits behind no Settings write.
    if (channel === "inf:call:end") return dispatch(channel, rawArgs, actor);
    // A sign-in waits on a person for minutes, and nothing in line may hold
    // its first step: it runs at once, in no queue (`waitsOnPerson`).
    if (lines.every((name) => ACTIONS[name].waitsOnPerson))
      return dispatch(channel, rawArgs, actor);
    if (channel === "inf:integrations:configure" && Array.isArray(rawArgs)) {
      const [id, patch] = rawArgs as unknown[];
      if (typeof id === "string" && patch && typeof patch === "object" && "runs" in patch) {
        const result = (commandTails.get(id) ?? Promise.resolve()).then(() =>
          dispatch(channel, rawArgs, actor),
        );
        const settled = result.then(
          () => undefined,
          () => undefined,
        );
        commandTails.set(id, settled);
        void settled.then(() => {
          if (commandTails.get(id) === settled) commandTails.delete(id);
        });
        return result;
      }
    }
    if (channel === "inf:repos:setup") {
      const result = setupTail.then(() => dispatch(channel, rawArgs, actor));
      setupTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    // A change asked of a paired Mac's window, by the first mate or a panel
    // pressed there, waits on that connection, so
    // it holds only that window's other changes, never this computer's.
    const window =
      actor?.kind === "firstmate" || actor?.kind === "captain" ? actor.window : undefined;
    if (window) {
      const result = (windowTails.get(window.deviceId) ?? Promise.resolve()).then(() =>
        dispatch(channel, rawArgs, actor),
      );
      const settled = result.then(
        () => undefined,
        () => undefined,
      );
      windowTails.set(window.deviceId, settled);
      void settled.then(() => {
        if (windowTails.get(window.deviceId) === settled) windowTails.delete(window.deviceId);
      });
      return result;
    }
    if (channel === "inf:voice:ensure-model") {
      const result = voiceTail.then(() => dispatch(channel, rawArgs, actor));
      voiceTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    return changeLines.ask(channel, rawArgs, lines[0] as ActionName, actor, () =>
      dispatch(channel, rawArgs, actor),
    );
  }
}
