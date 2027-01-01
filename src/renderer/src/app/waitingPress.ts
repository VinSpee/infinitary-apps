import type { KeyPress } from "@shared/keyboard";
import { historyKey } from "../design/core/composerKeys";
import { thisDesktop } from "../design/core/desktop";
import { phoneLayoutNow } from "../phone/phoneLayout";
import { useShellStore } from "./store";

/**
 * What the window itself does with a press that waits for Undo
 * (./pressWait.ts): the undo key takes it back, and a window that closes
 * sends it.
 */

/** The fields typed in since the press now waiting was made: the undo key there is the field's own. */
let typedIn = new WeakSet<EventTarget>();

const waits = (): boolean => useShellStore.getState().waitingPress !== null;

/**
 * The undo key takes the waiting press back; false when it is not that key or
 * nothing waits. A frame's page passes on only the keys pressed outside its
 * own fields (plugins/frames/FrameMount.tsx).
 */
export function undoKeyTakesBack(press: KeyPress): boolean {
  if (press.repeat || !waits() || historyKey(press, thisDesktop().keys) !== "undo") return false;
  useShellStore.getState().undoPress();
  return true;
}

/** Follows the window's keys and its closing, until the returned function is called. */
export function followWaitingPress(): () => void {
  const typed = (event: Event) => {
    if (waits() && event.target) typedIn.add(event.target);
  };
  const down = (event: KeyboardEvent) => {
    if (event.target && typedIn.has(event.target)) return;
    const taken = undoKeyTakesBack({
      key: event.key,
      code: event.code,
      meta: event.metaKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
    });
    if (!taken) return;
    // Heard first, so a field's own history never steps back as well.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // `pagehide` is the last a closing window, tab or a reload runs. Its request leaves within the
  // event, and one that does not get through leaves the card open.
  const close = () => void useShellStore.getState().letPressGo();
  // A phone suspends a page left for another app or a locked screen, often with no `pagehide`.
  // A desktop browser's tab goes on in the background, so its time does too.
  const hidden = () => {
    if (document.visibilityState === "hidden" && phoneLayoutNow()) close();
  };
  // A quit ends the first mate before it closes the window, and a switch to another first mate
  // leaves this one before the window starts over, so both ask first and wait for this.
  const stopLeaving = window.infinitary.app.onLeaving(() => useShellStore.getState().letPressGo());
  const stopFollowing = useShellStore.subscribe((state, before) => {
    if (state.waitingPress?.press !== before.waitingPress?.press) typedIn = new WeakSet();
  });
  window.addEventListener("input", typed, true);
  window.addEventListener("keydown", down, true);
  window.addEventListener("pagehide", close);
  document.addEventListener("visibilitychange", hidden);
  return () => {
    stopLeaving();
    stopFollowing();
    window.removeEventListener("input", typed, true);
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("pagehide", close);
    document.removeEventListener("visibilitychange", hidden);
  };
}
