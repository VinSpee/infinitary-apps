import { formatDate, formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  GOOGLE_CHAT_APP_PAGE,
  GOOGLE_CLIENT_SETUP_PAGE,
  GOOGLE_FOLLOW_UP_WAITS_MS,
  GOOGLE_MCP_SERVICES,
  type GoogleMcpService,
  type IntegrationClientView,
  type IntegrationSignInTarget,
  type IntegrationsView,
} from "@shared/integrations";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button, SecretField, type SecretFieldHandle } from "../design";
import { useFileDrop } from "../design/core/FileControls";
import { useHereAs } from "../devices/useFirstMatePlace";
import { messageOf } from "./automationParts";

/** Google's page takes a Chat app only with a picture address; this one is Google's own, from its Chat guides. */
const CHAT_APP_AVATAR = "https://developers.google.com/chat/images/quickstart-app-avatar.png";

/**
 * Setting up the person's own Google client (docs/integrations.md,
 * "Google"; design skill `components/integrations/IntegrationRow`): Google's Personal mode page opens in the browser, where the person makes
 * a Desktop app client, and the file Google gives for it is dropped, chosen
 * or pasted here. The file goes to the home whole, which keeps its secret
 * in Secrets and answers only whether a client is kept; the field clears
 * either way. Kept, the row goes on to Google's notice and sign-in. A last,
 * optional step sets up the Chat app Google asks for before it sends a Chat
 * message.
 */
export function GoogleClientSetup({
  refused,
  target,
  onKept,
  onCancel,
}: {
  /** Google refused the client kept now: the setup says so first. */
  refused: boolean;
  /** The Google account the client is for: a row's, or one to add (`IntegrationSignInTarget`). */
  target?: IntegrationSignInTarget;
  onKept: (view: IntegrationsView) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  // Secrets are the first mate's computer's, so another computer's window names it.
  const here = useHereAs();
  const box = useRef<HTMLElement>(null);
  const field = useRef<SecretFieldHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    box.current?.focus();
  }, []);

  const take = async (file: File | undefined) => {
    if (!file) return;
    setProblem("");
    // Google's client file is a few hundred bytes; a large file is not one, and is never read.
    if (file.size > 16 * 1024) {
      setProblem(m.integrationsGoogleClientFileNotJson());
      return;
    }
    const text = await file.text();
    if (field.current) field.current.value = text;
    setFilled(text.trim().length > 0);
    setChosen(file.name);
  };
  const drop = useFileDrop({
    onFiles: (files) => void take(files[0]),
    onPick: () => picker.current?.click(),
    pending: [],
    onCancel: () => {},
    status: chosen ? m.integrationsGoogleSetupChosen({ name: chosen }) : "",
    enabled: !keeping,
  });

  const keep = async (event: FormEvent) => {
    event.preventDefault();
    const file = field.current?.value ?? "";
    if (!file.trim() || keeping) return;
    setKeeping(true);
    setProblem("");
    try {
      const view = await window.infinitary.integrations.keepClient("google", file, target);
      onKept(view);
    } catch (caught) {
      setProblem(messageOf(caught));
    } finally {
      if (field.current) field.current.value = "";
      setFilled(false);
      setChosen(null);
      setKeeping(false);
    }
  };

  return (
    <div className="fm-connect-aside fm-forges-aside">
      <form
        ref={(node) => {
          box.current = node;
        }}
        tabIndex={-1}
        className="fm-integrations-notice"
        data-integration-setup="google"
        aria-labelledby={`${ids}-title`}
        onSubmit={(event) => void keep(event)}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {m.integrationsGoogleSetupTitle()}
        </div>
        {refused && (
          <p className="fm-integrations-notice-lead" data-integration-setup-refused="">
            {m.integrationsGoogleStoppedDetail()}
          </p>
        )}
        <p className="fm-integrations-notice-lead">{m.integrationsGoogleSetupLead()}</p>
        <ol className="fm-integrations-setup-steps">
          <li>
            <p>{m.integrationsGoogleSetupStepPage()}</p>
            <ul data-integration-setup-page-steps="">
              <li>{m.integrationsGoogleSetupStepName()}</li>
              <li>{m.integrationsGoogleSetupStepPolicy()}</li>
              <li>{m.integrationsGoogleSetupStepContinue()}</li>
            </ul>
            <p>{m.integrationsGoogleSetupStepLeave()}</p>
            <div className="fm-forges-aside-actions">
              <Button
                variant="secondary"
                size="sm"
                data-integration-setup-page=""
                onClick={() => void window.infinitary.app.openExternal(GOOGLE_CLIENT_SETUP_PAGE)}
              >
                {m.integrationsGoogleSetupOpenPage()}
              </Button>
            </div>
          </li>
          <li>
            <p>{m.integrationsGoogleSetupStepFile()}</p>
            <div
              className="fm-integrations-setup-drop"
              data-integration-setup-drop=""
              data-over={drop.over ? "" : undefined}
              {...drop.handlers}
            >
              <span className="fm-integrations-setup-drop-words">
                {m.integrationsGoogleSetupDrop()}
              </span>
              <div className="fm-forges-field">
                <label htmlFor={`${ids}-file`}>{m.integrationsGoogleSetupField()}</label>
                <SecretField
                  id={`${ids}-file`}
                  handle={field}
                  mono
                  disabled={keeping}
                  onValue={(value) => {
                    setFilled(value.trim().length > 0);
                    setChosen(null);
                  }}
                />
              </div>
              <div className="fm-forges-aside-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={keeping}
                  onClick={() => picker.current?.click()}
                >
                  {m.integrationsGoogleSetupChoose()}
                </Button>
                <input
                  ref={picker}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  tabIndex={-1}
                  onChange={(event) => {
                    void take(event.currentTarget.files?.[0]);
                    event.currentTarget.value = "";
                  }}
                />
              </div>
            </div>
          </li>
          <li>
            <p>{m.integrationsGoogleSetupStepChat()}</p>
            <ul data-integration-setup-chat-steps="">
              <li>{m.integrationsGoogleSetupStepChatName()}</li>
              <li>{m.integrationsGoogleSetupStepChatAvatar({ url: CHAT_APP_AVATAR })}</li>
              <li>{m.integrationsGoogleSetupStepChatSave()}</li>
            </ul>
            <div className="fm-forges-aside-actions">
              <Button
                variant="secondary"
                size="sm"
                data-integration-setup-chat=""
                onClick={() => void window.infinitary.app.openExternal(GOOGLE_CHAT_APP_PAGE)}
              >
                {m.integrationsGoogleSetupOpenChat()}
              </Button>
            </div>
          </li>
        </ol>
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-integration-setup-status=""
          className="fm-integrations-notice-closing fm-integrations-setup-status"
        >
          {chosen ? m.integrationsGoogleSetupChosen({ name: chosen }) : ""}
        </span>
        <span
          role="alert"
          data-integration-setup-problem=""
          className="fm-integrations-setup-problem"
        >
          {problem}
        </span>
        <p className="fm-integrations-notice-closing">{here(m.integrationsGoogleSetupStays())}</p>
        <div className="fm-forges-aside-actions">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            pending={keeping}
            pendingLabel={m.integrationsGoogleSetupKeeping()}
            disabled={!filled}
          >
            {m.integrationsGoogleSetupKeep()}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {m.integrationsSignInCancel()}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** What the Google row says of its client, and its one next step, when that outranks its health. */
export type GoogleClientState = {
  /** The row's short state words, in place of its health's. */
  words: string;
  /** quiet: the sign-in works, and the row keeps its own dot and badge beside the line. */
  tone: "danger" | "warn" | "quiet";
  /** The line under the row that says why and what to do. */
  detail: string;
  /**
   * The one next step: set the client up again, open the Google Cloud
   * page `link` names to mark the client for agents (`open`) or to turn
   * refused services on (`turn-on`), or sign in again to grant what the
   * sign-in left out.
   */
  next: "set-up-again" | "open" | "turn-on" | "sign-in-again";
  /** The Google Cloud page the `open` and `turn-on` steps open. */
  link?: string;
  /** The services Google refused, by name, for the words while it still does and once it stops. */
  off?: { count: number; services: string };
};

const serviceName = (service: string) =>
  service === "gmail"
    ? m.integrationsGoogleServiceGmail()
    : service === "calendar"
      ? m.integrationsGoogleServiceCalendar()
      : service === "drive"
        ? m.integrationsGoogleServiceDrive()
        : service === "docs"
          ? m.integrationsGoogleServiceDocs()
          : service === "sheets"
            ? m.integrationsGoogleServiceSheets()
            : m.integrationsGoogleServiceChat();

/** Sentences as one line: a sentence ending in a full-width stop, as Chinese and Japanese write it, takes no space after. */
export function sentences(parts: readonly string[]): string {
  return parts
    .filter((part) => part.length > 0)
    .reduce(
      (line, part) => (!line ? part : /[。！？]$/.test(line) ? line + part : `${line} ${part}`),
      "",
    );
}

/**
 * The Google row's state from its client facts (INF-5549's plan): a refused
 * client first, then a refused sign-in as every row shows it, then a client
 * Google's MCP servers refused or a service turned off, then one that ends,
 * then a sign-in that left Drive out, then one that left Google Chat out. Undefined, the row shows its health as
 * any sign-in row does.
 */
export function googleClientState(
  client: IntegrationClientView | undefined,
  health: string,
): GoogleClientState | undefined {
  if (!client) return undefined;
  if (client.refused)
    return {
      words: m.integrationsGoogleStopped(),
      tone: "danger",
      detail: m.integrationsGoogleStoppedDetail(),
      next: "set-up-again",
    };
  if (health === "needs_reauth") return undefined;
  // Google refused the sign-in's calls though the sign-in stands (docs/integrations.md, "Google").
  if (client.mcp?.refused === "agent")
    return {
      words: m.integrationsGoogleAgentRefused(),
      tone: "warn",
      detail: m.integrationsGoogleAgentRefusedDetail(),
      next: "open",
      link: client.mcp.link,
    };
  if (client.mcp?.refused === "service") {
    // A view from before Drive names its services in `services` alone.
    const off: readonly GoogleMcpService[] = client.mcp.off ?? client.mcp.services ?? [];
    const names = formatList(off.map(serviceName));
    const count = Math.max(off.length, 1);
    // What still works: the rest, less what the sign-in leaves out.
    const works = GOOGLE_MCP_SERVICES.filter(
      (service) =>
        !off.includes(service) &&
        !(
          client.withoutDrive &&
          (service === "drive" || service === "docs" || service === "sheets")
        ) &&
        !(client.withoutChat && service === "chat"),
    );
    return {
      words:
        off.length > 0 && off.length <= 3
          ? m.integrationsGoogleTurnOn({ services: names })
          : m.integrationsGoogleTurnOnAll(),
      tone: "warn",
      detail: sentences([
        works.length > 0
          ? m.integrationsGoogleServiceWorks({
              count: works.length,
              services: formatList(works.map(serviceName)),
            })
          : "",
        m.integrationsGoogleServiceOffDetail({ count, services: names }),
        m.integrationsGoogleTurnOnSteps(),
      ]),
      next: "turn-on",
      link: client.mcp.link,
      off: { count, services: names },
    };
  }
  if (client.endsAt !== undefined) {
    const date = formatDate(client.endsAt, { dateStyle: "medium" });
    return {
      words: m.integrationsGoogleStops({ date }),
      tone: "warn",
      detail: m.integrationsGoogleStopsDetail({ date }),
      next: "set-up-again",
    };
  }
  if (client.withoutDrive)
    return {
      words: m.integrationsGoogleWithoutDrive(),
      tone: "quiet",
      detail: m.integrationsGoogleWithoutDriveDetail(),
      next: "sign-in-again",
    };
  if (client.withoutChat)
    return {
      words: m.integrationsGoogleWithoutChat(),
      tone: "quiet",
      detail: m.integrationsGoogleWithoutChatDetail(),
      next: "sign-in-again",
    };
  return undefined;
}

/** The words of a state's next step. */
export function googleNextWords(next: GoogleClientState["next"]): string {
  return next === "open"
    ? m.integrationsGoogleOpenCloud()
    : next === "turn-on"
      ? m.integrationsGoogleTurnOnCloud()
      : next === "sign-in-again"
        ? m.settingsIntegrationsSignInAgain()
        : m.integrationsGoogleSetUpAgain();
}

/** How long the binding keeps checking after a check that finds a refusal (`GOOGLE_FOLLOW_UP_WAITS_MS`). */
const FOLLOW_UP_WINDOW_MS = GOOGLE_FOLLOW_UP_WAITS_MS.reduce((sum, wait) => sum + wait, 0);

/**
 * The Google row's return check (docs/integrations.md, "Google"): once the
 * person pressed the row's Google Cloud step, the window's next focus asks
 * Google again, and the binding keeps asking for a few minutes after. While
 * Google still refuses inside that time, the line says Google has not
 * switched the services on yet; once it stops refusing, `cleared` says so
 * once, for a polite live region.
 */
export function useGoogleReturnCheck(
  state: GoogleClientState | undefined,
  check: () => Promise<void>,
): {
  /**
   * Call when a row's `open` or `turn-on` step was pressed, with that row's
   * state: the row checked can change in the same press, before this hook
   * reads its state again.
   */
  pressed: (at?: GoogleClientState) => void;
  checking: boolean;
  /** The line under the row in place of the state's own, while Google still refuses. */
  detail: string | undefined;
  cleared: string;
} {
  const [away, setAway] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | undefined>(undefined);
  const [cleared, setCleared] = useState("");
  const watched = useRef<GoogleClientState | undefined>(undefined);
  const latestCheck = useRef(check);
  latestCheck.current = check;

  useEffect(() => {
    if (!away) return;
    const back = () => {
      setAway(false);
      setChecking(true);
      setCheckedAt(Date.now());
      void latestCheck
        .current()
        .catch(() => {})
        .finally(() => setChecking(false));
    };
    window.addEventListener("focus", back, { once: true });
    return () => window.removeEventListener("focus", back);
  }, [away]);

  // The window closes on its own, so the line goes back to the state's words when the binding stops asking.
  useEffect(() => {
    if (checkedAt === undefined) return;
    const timer = setTimeout(() => setCheckedAt(undefined), FOLLOW_UP_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [checkedAt]);

  const refused = state?.next === "open" || state?.next === "turn-on" ? state : undefined;
  // The refusal as it stood at the press: the follow-ups clear services one at a time, and the
  // words name every one that came back on.
  useEffect(() => {
    const pressedOn = watched.current;
    if (!pressedOn || refused || checkedAt === undefined) return;
    setCleared(
      pressedOn.off ? m.integrationsGoogleServicesOn(pressedOn.off) : m.integrationsGoogleAgentOn(),
    );
    watched.current = undefined;
    setCheckedAt(undefined);
  }, [refused, checkedAt]);

  return {
    pressed: (at) => {
      watched.current = at?.next === "open" || at?.next === "turn-on" ? at : refused;
      setCleared("");
      setAway(true);
    },
    checking,
    detail:
      refused?.off && checkedAt !== undefined
        ? m.integrationsGoogleNotOnYet({ count: refused.off.count })
        : undefined,
    cleared,
  };
}
