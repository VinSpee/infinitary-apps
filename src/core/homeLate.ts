import type { Card } from "@shared/cards";
import type { Computer, ComputerPort } from "./computers/computers";
import type { SavedOutsideData } from "./integrations";
import type { LowDiskTasks } from "./placed/lowDiskTasks";
import type { PlacedBrowsers } from "./placed/placedBrowsers";
import type { CardResolution } from "./storage/cardStore";
import type { SettingsStore } from "./storage/settingsStore";

/**
 * What an early part of the start calls and a later part makes.
 * The later part fills its entry in as soon as it is made, never once its whole stage has
 * returned: a stage awaits after that, and a call can come in such a wait.
 */
export type HomeLate = {
  settings: () => SettingsStore;
  /** Settled reads move the lists and the news. */
  onCatalogSettled: () => void;
  modelNews: () => Promise<void>;
  /** A sign-in or sign-out first holds the Firstmate's seat off the account it rewrites (W1 S9). */
  holdSeat: ((accountId: string) => Promise<() => void>) | undefined;
  atHome: () => boolean;
  /** Until the windows can say, someone may be at one. */
  someoneAnywhere: () => boolean;
  /** Holds the presentation pass while a pass sweeps; the answer lets it go. */
  holdUpdates: () => () => void;
  /** Runs one read of task facts with every store it narrows held to a single reading. */
  readTaskFacts: <T>(read: () => T) => T;
  closingResolutionOf: (taskId: string) => CardResolution | undefined;
  scheduleWorkPresentation: (trigger?: string) => void;
  crewCountsPass: () => void;
  awakeBackgroundMoved: () => void;
  /** A refresh can un-bench a quota-benched Firstmate. */
  onQuotaRefreshed: () => void;
  reconcileFirstRun: () => void;
  onCardsChanged: () => void;
  onCardPlaced: (card: Card) => void;
  onCaptainTurnAccepted: () => void;
  /**
   * Each computer that runs work, whose accounts follow the home's on the
   * first mate's allowance line (docs/quota.md, "Offering a reader").
   */
  workComputers: () => Computer[];
  /** The browsers of tasks on other computers, composed with this Mac's own. */
  browsersThere: PlacedBrowsers | undefined;
  lowDiskTasks: LowDiskTasks | undefined;
  savedOutsideData: () => SavedOutsideData;
  computerPort: () => ComputerPort;
};

/** Reading a part the start has not made yet is a fault in the boot order, so it throws. */
const unmade = (part: keyof HomeLate) => (): never => {
  // i18n-exempt: a developer error in the boot order, never shown to a person
  throw new Error(`The start read ${part} before it was made`);
};

export function homeLate(): HomeLate {
  return {
    settings: unmade("settings"),
    onCatalogSettled: () => {},
    modelNews: async () => {},
    holdSeat: undefined,
    atHome: () => false,
    someoneAnywhere: () => true,
    holdUpdates: () => () => {},
    readTaskFacts: (read) => read(),
    closingResolutionOf: () => undefined,
    scheduleWorkPresentation: () => {},
    crewCountsPass: () => {},
    awakeBackgroundMoved: () => {},
    onQuotaRefreshed: () => {},
    reconcileFirstRun: () => {},
    onCardsChanged: () => {},
    onCardPlaced: () => {},
    onCaptainTurnAccepted: () => {},
    workComputers: () => [],
    browsersThere: undefined,
    lowDiskTasks: undefined,
    savedOutsideData: unmade("savedOutsideData"),
    computerPort: unmade("computerPort"),
  };
}
