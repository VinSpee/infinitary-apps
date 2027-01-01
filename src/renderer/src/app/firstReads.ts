import { railStore } from "../plugins/railStore";

/** The project focus as saved, and when it changes: the window's layout holds both. */
export type SavedFocus = Pick<typeof railStore, "focusedProject" | "subscribe">;

/**
 * What a paired browser's window asks for first (docs/browser-door.md,
 * "What a visit reads first"). One connection carries every answer in the
 * order asked, so on a phone's link whatever is asked before the cards keeps
 * the first card waiting.
 *
 * Until the first card is shown, the task board and the panels out of sight
 * wait. A saved project focus turns the first of these round: only the board
 * says which cards the focus holds back, so it is asked at once and the
 * cards wait for it.
 *
 * Off until `start`, which only a paired browser's window calls: a desktop
 * window reads over its own computer's connection, where nothing queues.
 */
export class FirstReads {
  private opening = false;
  private boardAnswered = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly focus: SavedFocus) {}

  start(): void {
    if (this.opening) return;
    this.opening = true;
    const stop = this.focus.subscribe(() => {
      if (this.opening) this.notify();
      else stop();
    });
  }

  /** The first card, or the stage without one, can be read; so can one the computer refused to list. */
  firstCardShown(): void {
    this.opening = false;
    this.notify();
  }

  /** The board was read and the focus knows its tasks, or the computer refused it; never for an answer lost on the way. */
  boardSettled(): void {
    this.boardAnswered = true;
    this.notify();
  }

  /** Resolves once the board may be asked for; null while it may be now. */
  readonly boardTurn = (): Promise<void> | null => this.turn(this.boardWaits);

  /** Resolves once the cards an answer brought may be shown; null while they may be now. */
  readonly cardsTurn = (): Promise<void> | null => this.turn(this.cardsWait);

  readonly hiddenPanelsWait = (): boolean => this.opening;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private readonly boardWaits = () => this.opening && this.focus.focusedProject() === null;

  private readonly cardsWait = () =>
    this.opening && !this.boardAnswered && this.focus.focusedProject() !== null;

  private turn(waits: () => boolean): Promise<void> | null {
    if (!waits()) return null;
    return new Promise((resolve) => {
      const stop = this.subscribe(() => {
        if (waits()) return;
        stop();
        resolve();
      });
    });
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export const firstReads = new FirstReads(railStore);
