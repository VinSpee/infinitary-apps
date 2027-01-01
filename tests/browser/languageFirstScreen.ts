import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { vi } from "vitest";
import { seededFirstScreen } from "../../scripts/languageDebt";
import { type Answers, fakeBridge } from "./bridge";
import { languages, sweep } from "./languageSweep";

/**
 * The day every first screen opens on. The saved list holds the top bar's
 * December door (docs/usage.md), which no other month draws.
 */
const OPENED_AT = new Date(2026, 11, 15, 12).getTime();

/** Each browser story owns its bridge and viewport. Use a second realm so the checks can't send the story a request or change its language, focus or store. */
export async function firstScreen(home: Answers, name: string) {
  const frame = document.createElement("iframe");
  frame.width = String(SMALLEST_WINDOW.width);
  frame.height = String(SMALLEST_WINDOW.height);
  // The story can finish with its pointer over a button. A first screen has no hovered control.
  frame.style.cssText = "position:fixed;inset:0;border:0;pointer-events:none";
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  document.body.append(frame);
  try {
    const view = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!view || !doc) throw new Error("Missing language frame");
    doc.documentElement.lang = "en-XA";
    doc.body.innerHTML = '<div id="root"></div>';
    // Vitest rewrites dynamic imports (including catalog loads) in every module served by Vite.
    // This frame has no test runner or mocks, just like the browser project's worker realms.
    Object.assign(view, {
      infinitary: bridge.api,
      firstmate: bridge.api,
      __vitest_browser_runner__: { wrapDynamicImport: (load: () => Promise<unknown>) => load() },
    });
    // The frame's own clock, moving on from OPENED_AT; the story keeps the page's.
    const clock = doc.createElement("script");
    clock.textContent = `{
      const ahead = Date.now() - ${OPENED_AT};
      window.Date = class extends Date {
        constructor(...at) {
          super(...(at.length ? at : [window.Date.now()]));
        }
        static now() {
          return super.now() - ahead;
        }
      };
    }`;
    doc.head.append(clock);
    const script = doc.createElement("script");
    script.type = "module";
    script.textContent = `
      import '/src/renderer/src/main.tsx';
      import {speakLanguage} from '/src/shared/i18n/load.ts';
      import {textDirection} from '/src/shared/i18n/languages.ts';
      window.changeLanguage=async tag=>{
        document.documentElement.lang=tag;
        document.documentElement.dir=textDirection(tag);
        await speakLanguage(tag);
      };`;
    doc.head.append(script);
    const check = sweep();
    let failure: string | undefined;
    view.addEventListener("error", (event) => {
      // Chromium defers layout notifications to the next frame when a resize
      // observer changes the measured box. This diagnostic has no thrown error.
      if (
        event.error ||
        event.message !== "ResizeObserver loop completed with undelivered notifications."
      )
        failure = event.message;
    });
    view.addEventListener("unhandledrejection", (event) => {
      failure = String(event.reason);
    });
    await vi.waitFor(
      () => {
        if (!failure && !doc.querySelector("[data-stage]")) throw new Error(`No stage in ${name}`);
      },
      { timeout: 10000 },
    );
    if (failure) throw new Error(failure);
    for (const tag of languages) {
      await (view as Window & { changeLanguage: (tag: string) => Promise<void> }).changeLanguage(
        tag,
      );

      await check.read(seededFirstScreen(name), doc.body);
      if (failure) throw new Error(failure);
    }
    check.verify();
  } finally {
    frame.remove();
  }
}
