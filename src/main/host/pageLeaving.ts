import type { ProtocolPage } from "./pageProtocol";

/**
 * A page's question before it is left (docs/task-browser.md, "A page's
 * dialog"). A task's page is always let go, so the browser never draws the
 * question: on a Mac, Chrome raises the page's window to draw it, which takes
 * the person's typing (outside issue #1925).
 *
 * The page's own leave code runs as it would have, for a `beforeunload` of
 * the guard's that nothing waits on, while the browser's stops at the guard.
 * So every way to ask ends the same, the page still saves what it saves on
 * leaving, and what it asked is known. A page can tell that event from the
 * browser's (`isTrusted` is false, `target` the window), and that the calls
 * here are wrapped; neither leads it to the browser's own event.
 *
 * The guard's listener has to come before the page's, and goes in just ahead
 * of the page's first one, never sooner: with any listener for leaving, the
 * browser waits for the page's answer, so a page whose script never ends
 * could no longer be left. A document opened again loses its listeners, the
 * guard's too, and the page's next one brings it back. The browser itself
 * puts a handler in the body's tag in place, so that one is moved behind the
 * guard's.
 *
 * A page may borrow these calls from another of its windows, a frame it made
 * for that among them. The browser runs a handler only while the window whose
 * script put it in place is there, and that script is the guard's here. So a
 * call for something of another window is made by the guard of the window
 * around the one it came from, its outermost parent or the one that opened it,
 * which is there after it is gone.
 *
 * Part of `pickerGuard`, whose `answerName`, `apply`, `define`, `dispatch`,
 * `documentOf`, `getter`, `replace` and `say` it uses, and which answers
 * another window's guard with `leave`.
 */
export function leaveGuard(answerName: string): string {
  return `const leave = (() => {
    const page = window;
    const later = setTimeout;
    const freeze = Object.freeze;
    const targets = EventTarget.prototype;
    const isUnder = Object.prototype.isPrototypeOf;
    const listen = EventTarget.prototype.addEventListener;
    const createEvent = Document.prototype.createEvent;
    const initEvent = Event.prototype.initEvent;
    const halt = Event.prototype.stopImmediatePropagation;
    const isCanceled = getter(Event.prototype, "defaultPrevented");
    const wordsOf = getter(BeforeUnloadEvent.prototype, "returnValue");
    const activation = navigator.userActivation;
    const wasTouched = getter(UserActivation.prototype, "hasBeenActive");
    const rootOf = getter(Document.prototype, "documentElement");
    const bodyOf = getter(Document.prototype, "body");
    const viewOf = getter(Document.prototype, "defaultView");
    const has = Element.prototype.hasAttribute;
    const observe = MutationObserver.prototype.observe;
    const describe = Object.getOwnPropertyDescriptor;
    const handler = describe(page, "onbeforeunload");
    const leaving = (event) => {
      if (!event.isTrusted) return;
      apply(halt, event, []);
      const own = apply(createEvent, document, ["BeforeUnloadEvent"]);
      apply(initEvent, own, ["beforeunload", false, true]);
      apply(dispatch, page, [own]);
      const stays = apply(isCanceled, own, []) || apply(wordsOf, own, []) !== "";
      // The browser asks nothing for a page no one ever pressed or typed in.
      if (stays && apply(wasTouched, activation, [])) say("leaving");
    };
    // The tag's handler last seen behind the guard's listener.
    let behind = null;
    const goFirst = () => {
      const body = apply(bodyOf, document, []);
      const written = body && apply(has, body, ["onbeforeunload"]) ? apply(handler.get, page, []) : null;
      const early = written !== behind && written;
      if (early) apply(handler.set, page, [null]);
      // Adding a listener that is there already changes nothing.
      apply(listen, page, ["beforeunload", leaving, true]);
      if (early) apply(handler.set, page, [written]);
      behind = written;
    };
    // The window named goes first by its own guard.
    const goFirstIn = (target) => {
      try { target[${JSON.stringify(answerName)}]("leaving").goFirst(); } catch { goFirst(); }
    };
    const framed = page.parent !== page;
    let around;
    // Another site's window answers nothing, and a window nobody opened has none around it.
    try { around = (framed ? page.parent : page.opener)[${JSON.stringify(answerName)}]("leaving").outermost; } catch {}
    // What this guard does for each call. Another window's guard uses these,
    // never the call as it reads there now: a page may have put its own in
    // place, one that calls the borrowed one.
    const calls = { __proto__: null, isThere: () => apply(viewOf, document, []) !== null };
    // A proxy, so what a page reads of the call is the browser's own.
    const guarded = (name, own, call) => {
      // A page finds these too. So each argument is read once, as the browser
      // reads it: one that reads differently again never gets past the guard.
      calls[name] = (target, given) => {
        const args = { __proto__: null, length: given.length >>> 0 };
        for (let i = 0; i < args.length; i++) args[i] = given[i];
        return call(target, args);
      };
      return new Proxy(own, {
        __proto__: null,
        apply(_own, self, args) {
          // Called on nothing, the browser takes the window the call is from.
          const target = self ?? page;
          const lent = around && !apply(isUnder, targets, [target]) && around.isThere();
          return (lent ? around : calls)[name](target, args);
        },
      });
    };
    replace(targets, "addEventListener", (own) => guarded("listen", own, (target, args) => {
      // Converted once, as the browser does.
      if (args.length > 1 && typeof args[0] !== "string") args[0] = \`\${args[0]}\`;
      if (args[0] === "beforeunload") goFirstIn(target);
      return apply(own, target, args);
    }));
    const guardHandler = (name, owner, windowOf) => {
      const own = describe(owner, "onbeforeunload");
      const set = guarded(name, own.set, (target, args) => {
        if (args[0]) goFirstIn(windowOf(target));
        return apply(own.set, target, args);
      });
      define(owner, "onbeforeunload", { __proto__: null, get: own.get, set, enumerable: own.enumerable, configurable: true });
    };
    const ownerWindow = (element) => {
      try { return apply(viewOf, apply(documentOf, element, []), []); } catch { return page; }
    };
    guardHandler("window", page, (target) => target);
    guardHandler("body", HTMLBodyElement.prototype, ownerWindow);
    guardHandler("frameset", HTMLFrameSetElement.prototype, ownerWindow);
    freeze(calls);
    const children = { __proto__: null, childList: true };
    const tag = { __proto__: null, attributes: true, attributeFilter: ["onbeforeunload"] };
    const lookForTag = () => {
      const root = apply(rootOf, document, []), body = apply(bodyOf, document, []);
      if (root) apply(observe, watch, [root, children]);
      if (!body) return;
      apply(observe, watch, [body, tag]);
      if (apply(has, body, ["onbeforeunload"])) goFirst();
    };
    const watch = new MutationObserver(lookForTag);
    const watchDocument = () => {
      apply(observe, watch, [document, children]);
      lookForTag();
    };
    watchDocument();
    // A window or frame starts with an empty document, and keeps its window
    // and this script when a page of the same site takes that one's place. The
    // empty one hears it is left, not DOMContentLoaded of the next, and a
    // timer set then runs with the next in place, before its body is there.
    if (location.href === "about:blank") {
      apply(listen, page, ["pagehide", () => later(watchDocument), { __proto__: null, once: true }]);
    }
    // A frame goes with the window around it, a window the page opened does not.
    return freeze({ __proto__: null, goFirst, outermost: (framed && around) || calls });
  })();`;
}

/** The page asked before it was left: the core hears it as the dialog the browser would have shown, already gone. */
export function leaveAsked(page: ProtocolPage): void {
  void page.events
    .onDialog({
      kind: "beforeunload",
      message: "",
      url: page.url(),
      text: "",
      ended: Promise.resolve(),
    })
    .catch(() => undefined);
}
