import { TERMINAL_HOME_ID, type TerminalStepResult } from "@shared/terminalStep";
import {
  TERMINAL_ENDED_ORDER,
  TERMINAL_READ_ORDER,
  TERMINAL_RESIZE_ORDER,
  TERMINAL_START_ORDER,
  TERMINAL_TYPE_ORDER,
  type TerminalChunk,
  type TerminalOpen,
  type TerminalOrderChannel,
  type TerminalRead,
  type TerminalResize,
  type TerminalStart,
  type TerminalTyped,
  terminalOrders,
} from "@shared/terminals";
import type { WorkDevices } from "../placed/workDevices";
import { startStepTerminal } from "./stepTerminal";
import { Terminals } from "./terminals";

/** How many runs' computers are remembered; a window reads one a while after it ended. */
const PLACES_KEPT = 200;
/** How long to wait before asking again a computer that is out of reach or refused. */
const ASK_AGAIN_MS = 2000;

/**
 * The home's way to each terminal, on whichever computer its shell runs
 * (docs/terminals.md, "Where a terminal lives"): its own service's, or an
 * order to a computer that runs work. It passes what it is asked and what
 * comes back, and keeps neither.
 */
export class TerminalRoutes {
  private readonly places = new Map<string, string>();

  constructor(
    private readonly own: Terminals,
    private readonly devices: Pick<WorkDevices, "ask">,
    private readonly paired: (computerId: string) => boolean,
    private readonly askAgainMs = ASK_AGAIN_MS,
  ) {}

  private place(run: string, computerId: string): void {
    this.places.set(run, computerId);
    if (this.places.size > PLACES_KEPT)
      this.places.delete(this.places.keys().next().value as string);
  }

  private order(computerId: string, channel: TerminalOrderChannel, asked: unknown) {
    // Framed only as it is sent, so nothing typed waits written out.
    return this.devices.ask(computerId, channel, [asked], { secret: true });
  }

  async start(computerId: string, open: TerminalOpen): Promise<TerminalStart> {
    this.place(open.run.runId, computerId);
    if (computerId === TERMINAL_HOME_ID) return startStepTerminal(this.own, open);
    return terminalOrders[TERMINAL_START_ORDER].response.parse(
      await this.order(computerId, TERMINAL_START_ORDER, open),
    );
  }

  async read(ask: TerminalRead): Promise<TerminalChunk> {
    const computerId = this.places.get(ask.run);
    if (!computerId) return { state: "gone" };
    if (computerId === TERMINAL_HOME_ID) return this.own.read(ask);
    return terminalOrders[TERMINAL_READ_ORDER].response.parse(
      await this.order(computerId, TERMINAL_READ_ORDER, ask),
    );
  }

  async type(ask: TerminalTyped): Promise<{ ok: boolean }> {
    const computerId = this.places.get(ask.run);
    if (!computerId) return { ok: false };
    if (computerId === TERMINAL_HOME_ID) return this.own.type(ask.run, ask.data);
    return terminalOrders[TERMINAL_TYPE_ORDER].response.parse(
      await this.order(computerId, TERMINAL_TYPE_ORDER, ask),
    );
  }

  async resize(ask: TerminalResize): Promise<{ ok: boolean }> {
    const computerId = this.places.get(ask.run);
    if (!computerId) return { ok: false };
    if (computerId === TERMINAL_HOME_ID) return this.own.resize(ask.run, ask);
    return terminalOrders[TERMINAL_RESIZE_ORDER].response.parse(
      await this.order(computerId, TERMINAL_RESIZE_ORDER, ask),
    );
  }

  /**
   * How `run` ended, however long it takes and however often its computer's
   * link drops meanwhile; unknown once that computer's service no longer
   * holds it, or the computer is no longer paired.
   */
  async ended(computerId: string, run: string): Promise<TerminalStepResult> {
    this.place(run, computerId);
    if (computerId === TERMINAL_HOME_ID) return this.own.ended(run);
    while (this.paired(computerId)) {
      try {
        return terminalOrders[TERMINAL_ENDED_ORDER].response.parse(
          await this.order(computerId, TERMINAL_ENDED_ORDER, run),
        );
      } catch {
        await new Promise((again) => setTimeout(again, this.askAgainMs).unref());
      }
    }
    return { status: "unknown" };
  }

  /** Ends this computer's own terminals, as the app quits. */
  dispose(): void {
    this.own.dispose();
  }
}

/** The home's own terminals and its way to every paired computer's. */
export function homeTerminals(
  workDevices: Pick<WorkDevices, "ask">,
  devices: { list(): { id: string }[] },
): TerminalRoutes {
  return new TerminalRoutes(new Terminals(), workDevices, (id) =>
    devices.list().some((device) => device.id === id),
  );
}

/** A terminal order on the computer whose service holds the shells. */
export async function answerTerminalOrder(
  terminals: Terminals,
  channel: TerminalOrderChannel,
  args: unknown,
): Promise<unknown> {
  switch (channel) {
    case TERMINAL_START_ORDER:
      return startStepTerminal(terminals, ...terminalOrders[channel].request.parse(args));
    case TERMINAL_READ_ORDER:
      return terminals.read(...terminalOrders[channel].request.parse(args));
    case TERMINAL_TYPE_ORDER: {
      const [{ run, data }] = terminalOrders[channel].request.parse(args);
      return terminals.type(run, data);
    }
    case TERMINAL_RESIZE_ORDER: {
      const [{ run, ...size }] = terminalOrders[channel].request.parse(args);
      return terminals.resize(run, size);
    }
    case TERMINAL_ENDED_ORDER:
      return terminals.ended(...terminalOrders[channel].request.parse(args));
  }
}
