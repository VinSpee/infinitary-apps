import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deviceNameSchema, type OwnComputerNames } from "@shared/devices";
import { seatTool } from "../axi/appToolWords";
import { NAMES_FILE, type NamesFile, namesFileSchema } from "./pairingRecords";

/**
 * The names the person chose for their devices (docs/devices.md, "A name the
 * person chooses"), kept in `names.json` beside the list. `DevicePairing`
 * owns this and is still the one writer of the devices folder: it hands its
 * own write in, as it does for `PairingPushRecords`.
 */

/** A rename's target that is not a device on the list: the first mate's own computer. */
export const OWN_COMPUTER = "this";

/** A device as the list keeps it: its id and its own name. */
type Listed = { id: string; name: string };

const EMPTY: NamesFile = { version: 1, devices: {} };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The file after one rename, or why it is refused. `entries` are the devices
 * on the list by their own names and `homeName` the first mate's computer's
 * own name. A name another device shows or answers to - its own or the one
 * chosen for it, in any case - is refused, so a rename never makes two
 * names collide. It counts names only: a user word or `home`, which the files
 * command also answers to, is not checked (docs/devices.md, "What is
 * refused"). The target's own name, or no name, drops what was chosen.
 */
export function renamed(
  file: NamesFile,
  target: string,
  asked: string | null,
  entries: readonly Listed[],
  homeName: string | undefined,
): NamesFile {
  const entry = target === OWN_COMPUTER ? undefined : entries.find((one) => one.id === target);
  if (target !== OWN_COMPUTER && !entry)
    throw new Error(`No device with that id is on the list. Look with ${seatTool("app_state")}.`);
  const trimmed = asked?.trim() ?? "";
  const ownName = entry ? entry.name : homeName;
  const devices = { ...file.devices };
  const drop = trimmed === "" || trimmed === ownName;
  if (!drop) {
    const parsed = deviceNameSchema.safeParse(trimmed);
    if (!parsed.success)
      throw new Error("A name is 1 to 64 characters, with no control or formatting character.");
    const taken = [
      ...entries
        .filter((one) => one.id !== target)
        .flatMap((one) => [one.name, ...(devices[one.id] ? [devices[one.id] as string] : [])]),
      ...(target === OWN_COMPUTER ? [] : [homeName, file.own]),
    ].filter((name): name is string => name !== undefined);
    if (taken.some((name) => same(name, parsed.data)))
      throw new Error(
        `Another device is already called ${parsed.data}. Choose a name no other device shows.`,
      );
  }
  if (target === OWN_COMPUTER) {
    const { own: _own, ...rest } = file;
    return drop ? { ...rest, devices } : { ...rest, devices, own: trimmed };
  }
  if (drop) delete devices[target];
  else devices[target] = trimmed;
  return { ...file, devices };
}

/**
 * The file a new home reads once the first mate moved or a copy took over
 * (docs/devices.md, "A name the person chooses"): the name chosen for the
 * new home's entry becomes its own, and the old home's own name goes to the
 * entry the old home keeps on the list, when there is one.
 */
export function handedOver(
  file: NamesFile,
  newHomeId: string,
  oldHomeId: string | undefined,
): NamesFile {
  const devices = { ...file.devices };
  if (oldHomeId !== undefined) {
    delete devices[oldHomeId];
    if (file.own !== undefined) devices[oldHomeId] = file.own;
  }
  const own = file.devices[newHomeId];
  return { version: 1, devices, ...(own !== undefined ? { own } : {}) };
}

/** Reads a names file; null when it is missing, so the caller tells that from unreadable. */
export function readNames(path: string): NamesFile | null {
  if (!existsSync(path)) return null;
  return namesFileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export class PairingNames {
  private file: NamesFile = EMPTY;
  /** It could not be read this run: it is never written over, and every device reads its own name. */
  private unreadable = false;

  constructor(
    dir: string,
    private readonly writeFile: (file: string, value: unknown) => void,
    onProblem: (text: string) => void,
  ) {
    try {
      this.file = readNames(join(dir, NAMES_FILE)) ?? EMPTY;
    } catch {
      this.unreadable = true;
      onProblem(
        // i18n-exempt: a line in the app's log, never shown
        "The names chosen for your devices cannot be read; each one shows its own name until the file is moved away.",
      );
    }
  }

  /** The name chosen for the first mate's own computer; undefined while none is. */
  own(): string | undefined {
    return this.file.own;
  }

  /** This computer's own name, `name`, with the one chosen for it, for a window's Rename. */
  ownNames(name: string): OwnComputerNames {
    const chosen = this.file.own;
    return chosen === undefined ? { name } : { name, chosen };
  }

  /** A device as every reader sees it: under its chosen name, with its own beside it. */
  shown<T extends { id: string; name: string }>(view: T): T & { ownName?: string } {
    const chosen = this.file.devices[view.id];
    return chosen === undefined ? view : { ...view, name: chosen, ownName: view.name };
  }

  /**
   * The name a person chose for a device on the list, or for this computer
   * as `"this"`; null or empty goes back to its own name (`renamed`).
   */
  rename(
    target: string,
    name: string | null,
    entries: readonly Listed[],
    homeName: string | undefined,
  ): void {
    if (this.unreadable)
      throw new Error(
        "The names chosen for your devices cannot be read, so none can be changed until the file is moved away.",
      );
    this.save(renamed(this.file, target, name, entries, homeName));
  }

  /** A removed device's chosen name goes with it. */
  forget(deviceId: string): void {
    if (this.unreadable || this.file.devices[deviceId] === undefined) return;
    const { [deviceId]: _gone, ...devices } = this.file.devices;
    this.save({ ...this.file, devices });
  }

  /**
   * Before the record crosses in a move: the destination's chosen name
   * becomes the home's own and the home's own goes to the entry it adds for
   * itself (`DevicePairing.addMovedHome`).
   */
  handOver(destinationId: string, movedId: string): void {
    if (this.unreadable) return;
    this.save(handedOver(this.file, destinationId, movedId));
  }

  /** A move that did not finish: the home's own name comes back from the entry it took back. */
  takeBack(movedId: string): void {
    if (this.unreadable) return;
    const { [movedId]: own, ...devices } = this.file.devices;
    this.save({ version: 1, devices, ...(own !== undefined ? { own } : {}) });
  }

  private save(next: NamesFile): void {
    this.writeFile(NAMES_FILE, next);
    this.file = next;
  }
}
