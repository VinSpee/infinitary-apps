/**
 * The GitHub stand-in's own account and its sign-ins, handed over or already kept by the app.
 * @journey-area src/core/forge/providers/github/
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GitHubStub, StubSend } from "./githubStubTypes";

export const GITHUB_STUB_KEY = "gho_e2e_sign_in";
export const STUB_USER_CODE = "WDJB-MJHT";
export const STUB_LOGIN = "octo";
/** The stand-in account's permanent number, which GitHub answers beside its login. */
export const STUB_USER_ID = 583231;
/** The stand-in account's display name, which GitHub answers beside its login. */
export const STUB_NAME = "Octo Example";
/** The Nth refresh token a short-lived sign-in is handed, and the Nth access token a renewal answers. */
export const stubRefreshToken = (n: number) => `ghr_e2e_refresh_${n}`;
export const stubRenewedToken = (n: number) => `gho_e2e_renewed_${n}`;

/** The sign-ins the GitHub stand-in hands over: its device flow, and which tokens it still takes. */
export function stubSignIns() {
  let rejected = false;
  let device: {
    mode: "pending" | "approved" | "exchanged" | "denied" | "expired";
    token: string;
  } = {
    mode: "pending",
    token: GITHUB_STUB_KEY,
  };
  let userCode = STUB_USER_CODE;
  let shortLived = false;
  let access = "";
  let liveRefresh = "";
  let refreshSerial = 0;
  let renewals = 0;
  let exchanges = 0;
  const ended = new Set<string>();
  const refreshes: string[] = [];
  /** A sign-in as GitHub hands it over, short-lived or not. */
  const issue = (token: string) => {
    access = token;
    if (!shortLived) return { access_token: token, token_type: "bearer", scope: "repo,workflow" };
    refreshSerial += 1;
    liveRefresh = stubRefreshToken(refreshSerial);
    return {
      access_token: token,
      token_type: "bearer",
      scope: "repo,workflow",
      expires_in: 28_800,
      refresh_token: liveRefresh,
      refresh_token_expires_in: 15_897_600,
    };
  };
  const controls = {
    rejectSignIn: () => {
      rejected = true;
    },
    acceptSignIn: () => {
      rejected = false;
    },
    issueShortLived: () => {
      shortLived = true;
    },
    issuedBefore: (token) => {
      shortLived = true;
      const issued = issue(token);
      return { token: issued.access_token, refreshToken: issued.refresh_token ?? "" };
    },
    endAccess: () => {
      ended.add(access);
    },
    refreshes: () => [...refreshes],
    exchanges: () => exchanges,
    device: {
      setCode: (code) => {
        userCode = code;
      },
      approve: (token = GITHUB_STUB_KEY) => {
        device = { mode: "approved", token };
      },
      deny: () => {
        device = { ...device, mode: "denied" };
      },
      expire: () => {
        device = { ...device, mode: "expired" };
      },
    },
  } satisfies Partial<GitHubStub>;
  return {
    controls,
    /** Whether GitHub no longer takes this token. */
    refuses: (token: string) => rejected || ended.has(token),
    /** Answers a request of the OAuth host through `send`, and says whether it did. */
    answer(
      { method, path, raw, base }: { method: string; path: string; raw: string; base: string },
      send: StubSend,
    ): boolean {
      // GitHub's device flow (the OAuth host).
      if (method === "POST" && path === "/login/device/code") {
        // A new code starts pending: the test answers for the person.
        device = { ...device, mode: "pending" };
        send(200, {
          device_code: "stub-device",
          user_code: userCode,
          verification_uri: `${base}/login/device`,
          expires_in: 900,
          interval: 1,
        });
        return true;
      }
      if (method === "POST" && path === "/login/oauth/access_token") {
        const form = new URLSearchParams(raw);
        if (form.get("grant_type") === "refresh_token") {
          const spent = form.get("refresh_token") ?? "";
          refreshes.push(spent);
          if (!spent || spent !== liveRefresh) {
            send(200, { error: "bad_refresh_token" });
            return true;
          }
          // The refresh token works once and retires the access token it came with.
          ended.add(access);
          renewals += 1;
          send(200, issue(stubRenewedToken(renewals)));
          return true;
        }
        if (device.mode === "approved") {
          exchanges += 1;
          const token = device.token;
          device = { ...device, mode: "exchanged" };
          send(200, issue(token));
        } else if (device.mode === "exchanged") {
          // GitHub hands a code's sign-in over once.
          send(200, { error: "bad_verification_code" });
        } else if (device.mode === "denied") {
          send(200, { error: "access_denied" });
        } else if (device.mode === "expired") {
          send(200, { error: "expired_token" });
        } else {
          send(200, { error: "authorization_pending" });
        }
        return true;
      }
      return false;
    },
  };
}

/**
 * A GitHub sign-in already made, exactly where the app keeps one
 * (`userData/forges/github.com/sign-in.json`, 0700 and 0600): for the specs
 * whose subject is a proposed change rather than signing in.
 */
export function seedGitHubSignIn(
  userDataDir: string,
  token = GITHUB_STUB_KEY,
  host = "github.com",
  /** GitHub's number for the account, as a sign-in made since numbers were kept holds it. */
  user?: number,
): void {
  const dir = join(userDataDir, "forges", host);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(join(userDataDir, "forges"), 0o700);
  const file = join(dir, "sign-in.json");
  // A GitHub Enterprise host's key names its kind and git's user name, as a key sign-in keeps it.
  const server = host === "github.com" ? {} : { kind: "github", gitUser: "x-access-token" };
  writeFileSync(
    file,
    `${JSON.stringify({ token, scopes: ["repo"], login: STUB_LOGIN, createdAt: 1, ...server, ...(user === undefined ? {} : { user: String(user) }) })}\n`,
    { mode: 0o600 },
  );
}

/**
 * A short-lived GitHub sign-in as a version before Secrets kept it
 * (`docs/saved-data-compatibility.md`, "A code-host sign-in kept in
 * Secrets"): the access token and refresh token GitHub issued
 * (`GitHubStub.issuedBefore`) in plain text in the host's file, with the
 * eight hours and six months GitHub gave them.
 */
export function seedShortLivedGitHubSignIn(
  userDataDir: string,
  issued: { token: string; refreshToken: string },
  issuedAt = Date.now(),
): void {
  const dir = join(userDataDir, "forges", "github.com");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(join(userDataDir, "forges"), 0o700);
  writeFileSync(
    join(dir, "sign-in.json"),
    `${JSON.stringify({
      token: issued.token,
      scopes: ["repo", "workflow"],
      login: STUB_LOGIN,
      createdAt: issuedAt,
      refreshToken: issued.refreshToken,
      expiresAt: issuedAt + 28_800_000,
      refreshExpiresAt: issuedAt + 15_897_600_000,
    })}\n`,
    { mode: 0o600 },
  );
}
