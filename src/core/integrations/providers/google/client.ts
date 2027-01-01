import { settingFrom } from "@shared/envSettings";
import { CHAT_SCOPES } from "./chat";

/**
 * Who Infinitary is to Google, and where Google answers (docs/integrations.md,
 * "Google"). Each person signs in as their own Google client, made in
 * Google's Personal mode (INF-5549's plan). Infinitary ships no client of its
 * own: only a development run names one (`googleSetup`), for tests.
 *
 * A desktop client is public: Google gives it an id, and a secret that an
 * installed app carries and Google does not treat as confidential. PKCE is
 * what ties a sign-in to the app that began it.
 */
export type GoogleClient = { id: string; secret?: string };

/** Gmail: read, search, label, draft and send - everything but deleting for good. */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

/**
 * All of Drive: read, search, download and place files in any folder (the
 * captain's answer C on INF-6447, "All of Drive, including folders"). The
 * one permission that also reaches Docs and Sheets.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

/**
 * The permissions a sign-in must grant to be kept: Gmail's and Calendar's.
 * Drive is asked in the same sign-in but may be left unticked (the
 * captain's answer 2a on INF-6447): the sign-in keeps Gmail and Calendar,
 * and Drive waits for a new sign-in. Each of Chat's permissions may be left
 * unticked too, and only the actions that need it wait (`chatUnavailable`).
 */
export const GOOGLE_REQUIRED_SCOPES: readonly string[] = [
  GMAIL_SCOPE,
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
];

/**
 * Every permission the one Google row asks, up front (the captain's q8:
 * "One Google row that signs in once for both, asking every permission up
 * front"): Gmail's, Calendar's for its events, its calendar list and
 * availability, Drive's and Chat's, since an installed app cannot add a
 * permission later.
 * The calendar list and availability take the narrowest scope Google
 * accepts for `calendarList.list` and `freeBusy.query` (INF-953), in place
 * of `calendar.readonly`; a sign-in that granted `calendar.readonly` keeps
 * working, since Google accepts it for both calls.
 */
export const GOOGLE_SCOPES: readonly string[] = [
  ...GOOGLE_REQUIRED_SCOPES,
  DRIVE_SCOPE,
  ...CHAT_SCOPES,
];

export type GoogleEndpoints = {
  /** The consent page the person's browser opens. */
  auth: string;
  token: string;
  revoke: string;
  /**
   * Gmail's API, before `/gmail/v1/`: its profile, which names the account
   * signed in, and an attached file's bytes, which Gmail's MCP server never
   * hands (`GMAIL_FILES_END`).
   */
  gmail: string;
  /** Gmail's MCP server, where every other Gmail action and the look go. */
  gmailMcp: string;
  /** Google Calendar's MCP server, where every Calendar action and look goes. */
  calendarMcp: string;
  /** Google Drive's MCP server, where every Drive action goes, and where a new doc or sheet is made. */
  driveMcp: string;
  /** Google Docs' MCP server, where a doc's text changes. */
  docsMcp: string;
  /** Google Sheets' MCP server, where a sheet is read and its cells change. */
  sheetsMcp: string;
  /** Google Chat's MCP server, where every Chat action goes. */
  chatMcp: string;
};

const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  gmail: "https://gmail.googleapis.com",
  gmailMcp: "https://gmailmcp.googleapis.com/mcp/v1",
  calendarMcp: "https://calendarmcp.googleapis.com/mcp/v1",
  driveMcp: "https://drivemcp.googleapis.com/mcp/v1",
  docsMcp: "https://docsmcp.googleapis.com/mcp/v1",
  sheetsMcp: "https://sheetsmcp.googleapis.com/mcp/v1",
  chatMcp: "https://chatmcp.googleapis.com/mcp/v1",
};

/**
 * The run's client and the addresses it reaches.
 * An unpackaged run may name a stand-in Google
 * (`INFINITARY_GOOGLE_URL`, every address under it) and a client
 * (`INFINITARY_GOOGLE_CLIENT_ID`, `INFINITARY_GOOGLE_CLIENT_SECRET`), which
 * then takes new sign-ins; a packaged build reaches only Google and names
 * no client, so a sign-in made with Infinitary's retired client cannot
 * renew.
 */
export function googleSetup(options: { packaged: boolean; env?: NodeJS.ProcessEnv }): {
  client?: GoogleClient;
  endpoints: GoogleEndpoints;
} {
  const env = options.env ?? process.env;
  const named = options.packaged ? undefined : settingFrom(env, "GOOGLE_CLIENT_ID")?.trim();
  const secret = options.packaged ? undefined : settingFrom(env, "GOOGLE_CLIENT_SECRET")?.trim();
  const client = named ? { id: named, ...(secret ? { secret } : {}) } : undefined;
  const base = options.packaged ? undefined : settingFrom(env, "GOOGLE_URL")?.trim();
  if (!base) return { ...(client ? { client } : {}), endpoints: GOOGLE_ENDPOINTS };
  const root = base.replace(/\/+$/, "");
  return {
    ...(client ? { client } : {}),
    endpoints: {
      auth: `${root}/o/oauth2/v2/auth`,
      token: `${root}/token`,
      revoke: `${root}/revoke`,
      gmail: root,
      gmailMcp: `${root}/gmailmcp/mcp/v1`,
      calendarMcp: `${root}/calendarmcp/mcp/v1`,
      driveMcp: `${root}/drivemcp/mcp/v1`,
      docsMcp: `${root}/docsmcp/mcp/v1`,
      sheetsMcp: `${root}/sheetsmcp/mcp/v1`,
      chatMcp: `${root}/chatmcp/mcp/v1`,
    },
  };
}
