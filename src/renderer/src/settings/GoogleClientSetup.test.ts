import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { IntegrationClientView } from "@shared/integrations";
import { describe, expect, it } from "vitest";
import { googleClientState } from "./GoogleClientSetup";

/**
 * The Google row's client state (docs/integrations.md, "Google"), which the
 * phone's `PhoneGoogleClientState` says in the same order: a refused client,
 * then a refused sign-in as every row shows it, then Google's MCP servers
 * refusing the client or a service (`tests/e2e/integrations-google.spec.ts`),
 * then a sign-in that ends, then one that left Drive out, then one that left
 * Google Chat out.
 */
describe("the Google row's client state", () => {
  it("names a client Google refused, even on a sign-in it refused", () => {
    const client: IntegrationClientView = { kept: true, refused: "deleted_client" };
    expect(googleClientState(client, "needs_reauth")).toEqual({
      words: m.integrationsGoogleStopped(),
      tone: "danger",
      detail: m.integrationsGoogleStoppedDetail(),
      next: "set-up-again",
    });
  });

  it("says when a sign-in ends, and leaves a refused one to its health", () => {
    const endsAt = Date.UTC(2026, 9, 29, 16);
    const date = formatDate(endsAt, { dateStyle: "medium" });
    expect(googleClientState({ kept: true, endsAt }, "ok")).toEqual({
      words: m.integrationsGoogleStops({ date }),
      tone: "warn",
      detail: m.integrationsGoogleStopsDetail({ date }),
      next: "set-up-again",
    });
    expect(googleClientState({ kept: true, endsAt }, "needs_reauth")).toBeUndefined();
  });

  it("draws no state from the retiring fact a home from before Infinitary's own client retired still sends", () => {
    expect(googleClientState({ kept: false, retiring: true }, "ok")).toBeUndefined();
    expect(googleClientState({ kept: true, retiring: true }, "ok")).toBeUndefined();
  });

  // The captain's answer 2a on INF-6447: a sign-in without Drive keeps Gmail and Calendar, and
  // the row says so quietly with Sign in again.
  it("says quietly that a sign-in left Drive out, below every warning", () => {
    expect(googleClientState({ kept: true, withoutDrive: true }, "ok")).toEqual({
      words: m.integrationsGoogleWithoutDrive(),
      tone: "quiet",
      detail: m.integrationsGoogleWithoutDriveDetail(),
      next: "sign-in-again",
    });
    const endsAt = Date.UTC(2026, 9, 29, 16);
    expect(googleClientState({ kept: true, endsAt, withoutDrive: true }, "ok")?.tone).toBe("warn");
    expect(googleClientState({ kept: true, withoutDrive: true }, "needs_reauth")).toBeUndefined();
  });

  // Issue #1071: "one Google sign-in covers Chat too", so a sign-in from before Chat keeps every
  // other service, and the row says so quietly, after Drive's own line.
  it("says quietly that a sign-in has no Google Chat, below every other state", () => {
    expect(googleClientState({ kept: true, withoutChat: true }, "ok")).toEqual({
      words: "Google Chat not added",
      tone: "quiet",
      detail: m.integrationsGoogleWithoutChatDetail(),
      next: "sign-in-again",
    });
    const both: IntegrationClientView = { kept: true, withoutDrive: true, withoutChat: true };
    expect(googleClientState(both, "ok")?.words).toBe(m.integrationsGoogleWithoutDrive());
    const endsAt = Date.UTC(2026, 9, 29, 16);
    expect(googleClientState({ kept: true, endsAt, withoutChat: true }, "ok")?.tone).toBe("warn");
    expect(googleClientState({ kept: true, withoutChat: true }, "needs_reauth")).toBeUndefined();
    const link = "https://console.cloud.google.com/flows/enableapi";
    expect(
      googleClientState(
        { kept: true, withoutChat: true, mcp: { refused: "service", off: ["sheets"], link } },
        "ok",
      )?.detail.startsWith("Gmail, Calendar, Drive and Docs work. Sheets is switched off"),
    ).toBe(true);
  });

  // INF-7536's ask: "what does this mean? it's unclear what i need to do". The row names what to
  // turn on, what still works, and the presses on Google's page, and never sends the person to a menu.
  it("names what to turn on, what still works and what to press, with no menu", () => {
    const link = "https://console.cloud.google.com/flows/enableapi";
    expect(
      googleClientState(
        { kept: true, mcp: { refused: "service", off: ["drive", "docs", "sheets"], link } },
        "ok",
      ),
    ).toEqual({
      words: "Turn on Drive, Docs and Sheets",
      tone: "warn",
      detail:
        "Gmail, Calendar and Google Chat work. Drive, Docs and Sheets are switched off in your Google Cloud project. Press Turn on in Google Cloud, then Next and Enable on Google's page. Infinitary checks again when you come back.",
      next: "turn-on",
      link,
      off: { count: 3, services: "Drive, Docs and Sheets" },
    });
    const four = googleClientState(
      {
        kept: true,
        mcp: { refused: "service", off: ["gmail", "drive", "docs", "sheets"], link },
      },
      "ok",
    );
    expect(four?.words).toBe("Turn on Google's services");
    expect(
      four?.detail.startsWith(
        "Calendar and Google Chat work. Gmail, Drive, Docs and Sheets are switched off",
      ),
    ).toBe(true);
    const agent = googleClientState({ kept: true, mcp: { refused: "agent", link } }, "ok");
    expect(agent?.next).toBe("open");
    expect(agent?.detail).not.toMatch(/Check now|menu/);
  });

  it("leaves Drive, Docs and Sheets out of what works while the sign-in lacks Drive, and reads a view from before Drive", () => {
    const link = "https://console.cloud.google.com/flows/enableapi";
    expect(
      googleClientState(
        { kept: true, withoutDrive: true, mcp: { refused: "service", off: ["calendar"], link } },
        "ok",
      )?.detail.startsWith("Gmail and Google Chat work. Calendar is switched off"),
    ).toBe(true);
    expect(
      googleClientState(
        { kept: true, mcp: { refused: "service", services: ["calendar"], link } },
        "ok",
      )?.words,
    ).toBe("Turn on Calendar");
  });
});
