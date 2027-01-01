import type {
  CallbackResponse,
  Debugger,
  OnBeforeRequestListenerDetails,
  WebContents,
} from "electron";

/**
 * The first document of a window a page opens in the built-in engine, held
 * until that window's page guard is in (docs/task-browser.md, "A second
 * page"). Chromium takes a command while a document loads and answers it
 * once that document is in, beside its first script, so the guard has to be
 * answered before the document arrives: the window's request waits in its
 * session's request hook, which keeps the site's own request, its opener and
 * a form's body as they are.
 */
type Hold = {
  /** Whether this is the same address asked for again below, which the policy already judged. */
  again: (url: string) => boolean;
  /** Whether the request goes on, once the guard is in or the window is gone. */
  goesOn: (details: OnBeforeRequestListenerDetails) => Promise<boolean>;
};

const holds = new WeakMap<WebContents, Hold>();

/**
 * Give a window without an opener its renderer now, before its debugger is
 * attached: it has none until a document commits, so nothing would answer the
 * guard while its document waits. Beginning a load starts one for the
 * window's blank page. The engine connects a client that was attached before,
 * such as Playwright in the journeys, only as a load ends, and answers no
 * other client until it has. So one empty load is begun and ended here: a
 * `blob:` address that names nothing, which no request hook hears of. Nothing
 * may start the renderer before it: the engine may first ask a live page
 * whether it can be left, as it does under Playwright's switches, and a load
 * stopped before that answer never counts as one that ended.
 */
export function startRenderer(contents: WebContents): void {
  if (contents.opener) return;
  contents.loadURL("blob:null/").catch(() => undefined);
  contents.stop();
}

/**
 * Hold what `contents` loads until its window has its guard (`guarding`).
 * Called once its debugger is attached and before the guard is sent, in the
 * turn the engine makes the window in: after it, the window's own load begins.
 */
export function holdFirstDocument(contents: WebContents, guarding: Promise<boolean>): void {
  const protocol = contents.debugger;
  const tell = (method: string, params?: Record<string, unknown>): void => {
    void protocol.sendCommand(method, params).catch(() => undefined);
  };
  // The request held is the one to the site itself, so the load goes past the
  // site's service worker until the guard is in. That includes the opener's
  // own site: an answer's headers may part its page from the opener, in a
  // process that has no guard yet.
  const scopes = workerScopes(protocol);
  // The engine hears the next command only with its network domain on. One
  // byte of a request's body, as in `prepareProtocolPage`.
  tell("Network.enable", { maxPostDataSize: 1 });
  tell("Network.setBypassServiceWorker", { bypass: true });

  let guarded = false;
  let repeating: string | undefined;
  let load: "held" | "own" | { again: string } = "own";
  contents.on("did-start-navigation", (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    load = repeating !== undefined ? { again: repeating } : guarded ? "own" : "held";
    repeating = undefined;
  });
  const ready = guarding.then((isGuarded) => {
    guarded = isGuarded;
    if (isGuarded) tell("Network.setBypassServiceWorker", { bypass: false });
    return isGuarded;
  });
  holds.set(contents, {
    // The worker may answer the repeated load by sending it elsewhere, so the
    // first request heard of it may be for an address nothing has judged.
    again: (url) => {
      const repeated = typeof load === "object" && load.again === url;
      if (typeof load === "object") load = "own";
      return repeated;
    },
    goesOn: async ({ url, method }) => {
      if (!(await ready)) return false;
      if (load !== "held") return true;
      // Once the site has the request, nothing asks for it again: a redirect
      // of this load goes on, and a form is never sent twice.
      load = "own";
      if (method !== "GET") return true;
      if (!(await scopes).some((scope) => url.startsWith(scope))) return true;
      // The site's worker may be what answers this address, so the same load
      // starts over before the site has its request, now with its worker.
      if (contents.isDestroyed()) return false;
      repeating = url;
      contents.reload();
      return false;
    },
  });
}

/**
 * Answer a request in a session's request hook: refused when the policy
 * (`allow`) refuses it, and held while it is the first document of a window
 * being opened.
 */
export function answerRequest(
  details: OnBeforeRequestListenerDetails,
  allow: () => boolean,
  callback: (response: CallbackResponse) => void,
): void {
  const hold =
    details.resourceType === "mainFrame" && details.webContents
      ? holds.get(details.webContents)
      : undefined;
  if (!hold) {
    callback({ cancel: !allow() });
    return;
  }
  if (hold.again(details.url)) callback({ cancel: false });
  else if (!allow()) callback({ cancel: true });
  else void hold.goesOn(details).then((goesOn) => callback({ cancel: !goesOn }));
}

/** The addresses the session's service workers answer for. The engine tells them once asked, none included. */
function workerScopes(protocol: Debugger): Promise<string[]> {
  return new Promise((resolve) => {
    const hear = (_event: unknown, method: string, params: Record<string, unknown>): void => {
      if (method !== "ServiceWorker.workerRegistrationUpdated") return;
      protocol.off("message", hear);
      void protocol.sendCommand("ServiceWorker.disable").catch(() => undefined);
      const told = params.registrations as { scopeURL: string; isDeleted: boolean }[];
      resolve(told.filter((each) => !each.isDeleted).map((each) => each.scopeURL));
    };
    protocol.on("message", hear);
    protocol.sendCommand("ServiceWorker.enable").catch(() => resolve([]));
  });
}
