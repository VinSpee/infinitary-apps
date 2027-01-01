import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * A card on a phone's screen as the iPhone app draws it (`PhoneCardPane.swift`):
 * the body is the one scroller of the whole card, with its top line and its
 * footer inside it, so a finger anywhere on the card moves the words
 * (docs/browser-door.md, "On a phone's screen").
 */

/** The share of the stage the top line and the footer may take and still both stay: `PhoneCardPane.pinShare`. */
const PIN_SHARE = 0.25;
/** The widest screen, across its short side, that is a phone's and not a tablet's, px. */
const PHONE_SCREEN = 500;
/** The air a field being typed in keeps from what covers the card's words, px. */
const FIELD_AIR = 16;

/** Whether the footer comes after the words: only heights that moving it does not change. */
export function footerFollows(top: number, footer: number, room: number): boolean {
  return top + footer > room * PIN_SHARE;
}

/** How much the phone's keyboard takes off the page. A pinch zoom shrinks the visible part too, and is no keyboard. */
function keyboardHeight(): number {
  const seen = window.visualViewport;
  return seen && seen.scale <= 1.01 ? Math.max(0, window.innerHeight - seen.height) : 0;
}

/** The most height the stage gives a card, px: the cap its surface resolves, which a short card does not fill. */
function stageRoom(body: HTMLElement): number {
  const surface = body.closest("[data-card-surface]") ?? body.closest("[data-response-card]");
  return surface ? Number.parseFloat(window.getComputedStyle(surface).maxHeight) || 0 : 0;
}

function writtenIn(): HTMLElement | null {
  const at = document.activeElement;
  return at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement ? at : null;
}

/** A phone held on its side, by its screen: a keyboard leaves a page wider than it is tall too. */
function onItsSideNow(): boolean {
  return (
    Math.min(window.screen.width, window.screen.height) < PHONE_SCREEN &&
    window.screen.orientation?.type.startsWith("landscape") === true
  );
}

function useOnItsSide(enabled: boolean): boolean {
  const [side, setSide] = useState(
    () => enabled && typeof window !== "undefined" && onItsSideNow(),
  );
  useEffect(() => {
    if (!enabled) return;
    const read = () => setSide(onItsSideNow());
    read();
    window.screen.orientation?.addEventListener("change", read);
    return () => window.screen.orientation?.removeEventListener("change", read);
  }, [enabled]);
  return side;
}

/**
 * What covers the words at each edge, on the scroller itself. Not its
 * `scroll-padding`: a browser scrolls for every focus inside that, so one put
 * on the top line or on the footer that stays would move the words.
 */
const COVERED = { above: "--card-covered-above", below: "--card-covered-below" };

export type PhoneCard = {
  head: RefObject<HTMLDivElement | null>;
  foot: RefObject<HTMLDivElement | null>;
  /** The footer stands after the words, not at the card's foot. */
  follows: boolean;
  /** The top line stays in place while the words scroll under it. */
  headStays: boolean;
};

export function usePhoneCard(enabled: boolean): PhoneCard {
  const head = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const side = useOnItsSide(enabled);
  const [follows, setFollows] = useState(false);
  const decided = useRef(false);
  /** The field being typed in was in sight when the card last stood still. */
  const fieldSeen = useRef(false);
  /**
   * A press on the card is down. It ends the typing as it starts, and a footer
   * that moved then would take the button from under it.
   */
  const pressed = useRef(false);
  const headStays = !(side && follows);
  // Every render: the footer comes with a prepared card's chrome, and its rows come and go.
  useLayoutEffect(() => {
    const top = head.current;
    const body = top?.parentElement;
    if (!enabled || !top || !body) return;
    const footer = foot.current;
    const field = () => {
      const at = writtenIn();
      return at && footer?.contains(at) ? at : null;
    };
    const decide = () => {
      const stage = stageRoom(body);
      // A reply grows its field as it is typed, and the message box the page's foot: neither moves the footer.
      if (stage === 0 || (decided.current && (pressed.current || writtenIn()))) return;
      decided.current = true;
      setFollows(
        footerFollows(top.offsetHeight, footer?.offsetHeight ?? 0, stage + keyboardHeight()),
      );
    };
    /** Says what covers the words at each edge, for every reader of the scroller (`coveredEdges`). */
    const cover = () => {
      const above = headStays ? top.offsetHeight : 0;
      let below = 0;
      if (footer) {
        const height = footer.offsetHeight;
        // Over the keyboard a long reply leaves the footer that stays no room: what stands under the field sinks first.
        const lacks = Math.max(0, above + height - body.clientHeight);
        const at = field()?.getBoundingClientRect();
        const under = at ? footer.getBoundingClientRect().bottom - at.bottom - FIELD_AIR : height;
        const sinks = follows ? 0 : Math.min(lacks, Math.max(0, under));
        footer.style.bottom = `${-sinks}px`;
        if (!follows) below = height - sinks;
      }
      body.style.setProperty(COVERED.above, `${above}px`);
      body.style.setProperty(COVERED.below, `${below}px`);
      return { above, below };
    };
    /**
     * How far the field stands out of sight, by the least scroll that brings it
     * back; 0 while it is seen. Its foot comes first, where the newest line is:
     * a reply taller than its room is never scrolled back under the keyboard.
     */
    const lost = (at: HTMLElement) => {
      // No scroll moves a field in a footer that stays: `cover` keeps its foot in sight.
      if (!follows) return 0;
      const edge = body.getBoundingClientRect().top;
      const { top: start, bottom: end } = at.getBoundingClientRect();
      const past = end + FIELD_AIR - (edge + body.clientHeight);
      if (past > 0) return past;
      return Math.min(0, Math.max(past, start - FIELD_AIR - (edge + coveredEdges(body).above)));
    };
    const settle = () => {
      decide();
      cover();
      const at = field();
      if (!at || !fieldSeen.current) return;
      const by = lost(at);
      if (Math.abs(by) >= 1) body.scrollTop += by;
    };
    const looked = () => {
      const at = field();
      if (at) fieldSeen.current = Math.abs(lost(at)) < at.offsetHeight + FIELD_AIR;
    };
    const entered = () => {
      if (!field()) return;
      fieldSeen.current = true;
      settle();
    };
    let owed = 0;
    const press = () => {
      pressed.current = true;
    };
    const release = () => {
      pressed.current = false;
      cancelAnimationFrame(owed);
      owed = requestAnimationFrame(settle);
    };
    // Focus is nowhere yet while it leaves a field.
    const left = () => queueMicrotask(settle);
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(body);
    for (const row of body.children) observer.observe(row);
    body.addEventListener("scroll", looked, { passive: true });
    body.addEventListener("focusin", entered);
    body.addEventListener("focusout", left);
    body.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      cancelAnimationFrame(owed);
      observer.disconnect();
      body.removeEventListener("scroll", looked);
      body.removeEventListener("focusin", entered);
      body.removeEventListener("focusout", left);
      body.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  });
  return { head, foot, follows, headStays };
}

/** How much of each edge of a card's scroller its own top line and footer cover, px: none but on a phone's screen. */
export function coveredEdges(scroller: HTMLElement): { above: number; below: number } {
  // Its own, never one a scroller inside it inherits.
  const own = (name: string) => Number.parseFloat(scroller.style.getPropertyValue(name)) || 0;
  return { above: own(COVERED.above), below: own(COVERED.below) };
}

/** Whether `element` stays in place while `scroller` moves: a part of its pinned top line or footer. */
export function stands(element: Element, scroller: HTMLElement): boolean {
  const row = element.closest("[data-card-head], [data-card-foot]");
  if (row?.parentElement !== scroller) return false;
  const { above, below } = coveredEdges(scroller);
  return (row.hasAttribute("data-card-head") ? above : below) > 0;
}
