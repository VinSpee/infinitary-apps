import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { CutOff } from "@shared/authFailure";
import type { AccountBudget } from "@shared/budget";
import { describe, expect, it, vi } from "vitest";
import {
  seedAccountRegistry,
  seedAccountRoot,
  seedAccountStore,
} from "../../../tests/e2e/accountFixtures";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type AccountBackend, statusFromHealth } from "../accounts/accountBackend";
import type { CredentialHealth, CredentialStamp } from "../accounts/credentialHealth";
import { appPathsFor } from "../paths";
import type { AccountRecord, HoldSeen } from "./accountRecord";
import { AccountVault } from "./accountVault";
import type { AccountVaultOptions } from "./accountVaultOptions";
import { PiAccountBackend } from "./piAccountBackend";

/**
 * INF-24600: the vault keeps its accounts' cut-offs, the models they serve and the settings a
 * person saves on them in owners behind its methods (docs/architecture.md, §16), split out with
 * no behavior lost. Each case is what the vault answered, and saved, before the split.
 */

const NOW = Date.parse("2026-12-30T18:00:00Z");
const HOUR = 3_600_000;
const RESET = NOW + 5 * HOUR;
const GATEWAY = { source: "organization", said: "401 from the hub" } as const;
const MONTHLY: AccountBudget = { usd: 20, period: "month" };

const row = (id: string, providerId: string, more: Partial<AccountRecord> = {}): AccountRecord => ({
  id,
  providerId,
  kind: providerId === "anthropic-claude" ? "subscription_oauth" : "api_key",
  label: `The ${id} account`,
  enabled: true,
  createdAt: NOW - 24 * HOUR,
  ...more,
});
/** Saved first in every registry here, so a read of the wrong row answers this one's. */
const OTHER = row("acct_other", "openai-codex");
/** A provider this build no longer runs: its row stays saved and takes nothing new. */
const RETIRED = row("acct_retired", "cursor");
const CLAUDE = row("acct_claude", "anthropic-claude");
const CODEX = row("acct_codex", "openai-codex");
const GO = row("acct_go", "opencode-go");
const ROUTER = row("acct_router", "openrouter");
const BEDROCK = row("acct_bedrock", "amazon-bedrock");
const HUB = row("acct_hub", "fm-custom-7f3a9c1e5b2d4f60");

type Runtimes = Record<string, Partial<Record<"available" | "models", unknown[]>>>;

function world(rows: AccountRecord[], runtimes: Runtimes = {}, options: AccountVaultOptions = {}) {
  const dir = scratchDir("infinitary-vault-owners-");
  const all = [OTHER, ...rows];
  seedAccountRoot(dir);
  for (const each of all) seedAccountStore(dir, each.providerId, each.id);
  seedAccountRegistry(dir, all);
  const paths = appPathsFor(dir);
  const facts: { now: number; health: CredentialHealth; stamp: CredentialStamp } = {
    now: NOW,
    health: { state: "healthy", authType: "oauth", identity: { label: "sam@example.com" } },
    stamp: { login: "login-a", written: "1", client: "2.1.234" },
  };
  const health = vi.fn(async () => ({ ...facts.health, stamp: { ...facts.stamp } }));
  const claude: AccountBackend = {
    id: "claude",
    authTypes: () => ["oauth"],
    login: async () => {},
    logout: async () => undefined,
    health,
    renew: async () => ({ outcome: "renewed" }),
    status: async () => statusFromHealth(facts.health),
    binding: () => ({ via: "default-login" }),
  };
  const pi = new PiAccountBackend();
  // The one Pi stand-in: what each account's settled runtime lists, with no sign-in read.
  vi.spyOn(pi, "settledRuntime").mockImplementation((id) => {
    const listed = runtimes[id];
    return (
      listed &&
      ({
        id,
        getAvailableSnapshot: () => listed.available ?? [],
        getModels: () => listed.models ?? [],
      } as unknown as ModelRuntime)
    );
  });
  vi.spyOn(pi, "health").mockResolvedValue({ state: "healthy", authType: "api_key" });
  const heard: string[] = [];
  const open = () => {
    const vault = AccountVault.create(paths, {
      pi,
      backends: [claude],
      now: () => facts.now,
      ...options,
    });
    vault.onCutOffChange((id) => heard.push(id));
    return vault;
  };
  const registry = join(paths.accountsDir, "registry.json");
  const saved = (id: string): AccountRecord | undefined =>
    JSON.parse(readFileSync(registry, "utf8")).accounts.find(
      (each: AccountRecord) => each.id === id,
    );
  /** Whether `work` wrote the registry, which is put back as it was when it did not. */
  const writes = (work: () => void): boolean => {
    const was = readFileSync(registry, "utf8");
    writeFileSync(registry, "unwritten");
    work();
    const wrote = readFileSync(registry, "utf8") !== "unwritten";
    if (!wrote) writeFileSync(registry, was);
    return wrote;
  };
  return { dir, facts, health, pi, heard, open, vault: open(), saved, writes };
}

/** Lets every listener queued behind the caller's own work run. */
const told = () => new Promise<void>((resolve) => setImmediate(resolve));
const spent = (more: Partial<CutOff> = {}): CutOff => ({
  class: "no_headroom",
  resetsAt: RESET,
  ...more,
});

describe("a cut-off a session observed", () => {
  it("is kept for no account whose provider this build does not run, and none it does not hold", async () => {
    const { vault, saved, heard } = world([RETIRED, CODEX]);
    for (const id of [RETIRED.id, "acct_none"]) {
      vault.noteCutOff(id, spent());
      vault.noteCutOff(id, spent({ model: "gpt-5.5" }));
      vault.tryPastSpent(id);
      vault.setQuotaWait(id, { until: RESET });
      expect(vault.cutOff(id)).toBeUndefined();
      expect(vault.goesByAnswers(id)).toBe(false);
      expect(vault.learnedCredits(id)).toBeUndefined();
      expect(vault.noteServedOnCredits(id)).toBe(false);
      vault.noteRejected(id);
      vault.noteCredentialRead(id, { login: "login-b" });
    }
    await told();
    expect(heard).toEqual([]);
    expect(saved(RETIRED.id)).toEqual({
      ...RETIRED,
      quotaWait: { until: RESET },
      login: "login-b",
    });
    expect(saved(OTHER.id)).toEqual(OTHER);
    expect(saved(CODEX.id)).toEqual(CODEX);
  });

  it("is saved on its own account's row, told to every listener once and to none that left", async () => {
    const { vault, open, saved, heard } = world([CODEX]);
    const left: string[] = [];
    const leave = vault.onCutOffChange((id) => left.push(id));
    expect(leave()).toBe(true);
    vault.noteCutOff(CODEX.id, spent());
    expect(heard).toEqual([]);
    await told();
    expect(heard).toEqual([CODEX.id]);
    expect(left).toEqual([]);
    expect(saved(CODEX.id)?.cutOff).toEqual({
      class: "no_headroom",
      since: NOW,
      resetsAt: RESET,
      stamp: {},
    });
    expect([vault, open()].map((each) => each.heldSpent(CODEX.id))).toEqual([true, true]);
    expect(vault.heldSpent(OTHER.id)).toBe(false);
    expect(saved(OTHER.id)).toEqual(OTHER);
  });

  it("hands out a copy, so nobody changes the row but the vault", () => {
    const { vault } = world([CODEX]);
    vault.noteCutOff(CODEX.id, spent());
    const copy = vault.cutOff(CODEX.id);
    if (copy) copy.stamp.login = "login-z";
    expect(vault.cutOff(CODEX.id)?.stamp).toEqual({});
  });

  it("reads the account's health again, and lets a failed read go", async () => {
    const { vault, facts, health } = world([CLAUDE]);
    await vault.health(CLAUDE.id);
    expect(health).toHaveBeenCalledTimes(1);
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    await told();
    expect(health).toHaveBeenCalledTimes(2);
    expect(vault.servesSync(CLAUDE.id)).toBe(false);
    expect(vault.withheldReason(CLAUDE.id)).toBe("refused");
    facts.stamp.login = "login-b";
    await vault.status(CLAUDE.id, { refresh: true });
    expect(vault.servesSync(CLAUDE.id)).toBe(true);
  });

  it.each([
    ["with no reset", spent({ resetsAt: undefined })],
    ["with a reset already past", spent({ resetsAt: NOW })],
  ])("holds nothing for a spent allowance %s", async (_how, cutOff) => {
    const { vault, heard, writes } = world([CODEX]);
    expect(writes(() => vault.noteCutOff(CODEX.id, cutOff))).toBe(false);
    expect(vault.cutOff(CODEX.id)).toBeUndefined();
    await told();
    expect(heard).toEqual([]);
  });

  it("holds one model alone when the cut-off names it, with what the sensor showed", async () => {
    const { vault, saved, heard } = world([CODEX]);
    const seen: HoldSeen = { creditsLeft: 12 };
    vault.noteCutOff(CODEX.id, spent({ model: "gpt-5.5", limit: "Frontier" }), seen);
    vault.noteCutOff(CODEX.id, spent({ model: "gpt-5.5-mini" }));
    expect(vault.cutOff(CODEX.id)).toBeUndefined();
    expect(vault.heldModels(CODEX.id)).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
    expect(vault.heldModels(OTHER.id)).toEqual([]);
    expect(saved(CODEX.id)?.modelHolds).toEqual({
      "gpt-5.5": { since: NOW, resetsAt: RESET, creditsLeft: 12, limit: "Frontier" },
      "gpt-5.5-mini": { since: NOW, resetsAt: RESET },
    });
    await told();
    expect(heard).toEqual([CODEX.id, CODEX.id]);
  });

  it.each<[string, CutOff]>([
    ["a limit that gives no reset", { class: "no_headroom", spendingLimit: true }],
    ["a refusal", { class: "refused", resetsAt: RESET }],
  ])("holds the whole account for %s, though it names a model", (_what, cutOff) => {
    const { vault } = world([ROUTER]);
    vault.noteCutOff(ROUTER.id, { ...cutOff, model: "z-ai/glm-5" });
    expect(vault.cutOff(ROUTER.id)?.class).toBe(cutOff.class);
    expect(vault.heldModels(ROUTER.id)).toEqual([]);
  });

  it("stays the budget's own when the provider refuses too, until a stricter one or its budget's next", () => {
    const { vault, saved } = world([ROUTER]);
    vault.noteCutOff(ROUTER.id, spent({ budget: MONTHLY }));
    const held = saved(ROUTER.id)?.cutOff;
    vault.noteCutOff(ROUTER.id, spent({ resetsAt: RESET + HOUR }));
    vault.noteCutOff(ROUTER.id, spent({ spendingLimit: true }));
    expect(saved(ROUTER.id)?.cutOff).toEqual(held);
    const raised: AccountBudget = { usd: 25, period: "month" };
    vault.noteCutOff(ROUTER.id, spent({ budget: raised, resetsAt: RESET + HOUR }));
    expect(saved(ROUTER.id)?.cutOff).toEqual({
      ...held,
      budget: raised,
      resetsAt: RESET + HOUR,
    });
    vault.noteCutOff(ROUTER.id, { class: "signed_out" });
    expect(vault.cutOff(ROUTER.id)?.class).toBe("signed_out");
  });

  it("becomes a limit set at the provider, which an ordinary refusal never replaces", async () => {
    const { vault, saved, heard } = world([ROUTER]);
    vault.noteCutOff(ROUTER.id, spent());
    vault.noteCutOff(ROUTER.id, { class: "no_headroom", spendingLimit: true });
    const limit = { class: "no_headroom", since: NOW, spendingLimit: true, stamp: {} };
    expect(saved(ROUTER.id)?.cutOff).toEqual(limit);
    vault.noteCutOff(ROUTER.id, spent());
    expect(saved(ROUTER.id)?.cutOff).toEqual(limit);
    expect(vault.noteReading(ROUTER.id, 90)).toBe(false);
    expect(saved(ROUTER.id)?.cutOff).toEqual(limit);
    await told();
    expect(heard).toEqual([ROUTER.id, ROUTER.id]);
    vault.noteCutOff(ROUTER.id, { class: "signed_out" });
    expect(saved(ROUTER.id)?.cutOff?.class).toBe("signed_out");
    vault.noteAccepted(ROUTER.id);
    vault.noteCutOff(ROUTER.id, { class: "no_headroom", spendingLimit: true });
    vault.spendingLimits.end(ROUTER.id);
    expect(saved(ROUTER.id)).toEqual(ROUTER);
  });

  it("changes nothing when the same one is seen again, and never softens a refusal", async () => {
    const { vault, facts, saved, heard } = world([CLAUDE]);
    vault.noteCutOff(CLAUDE.id, { class: "refused", credits: true });
    const held = saved(CLAUDE.id)?.cutOff;
    facts.now += HOUR;
    const later: CutOff[] = [{ class: "refused" }, { class: "signed_out" }, spent()];
    for (const again of later) vault.noteCutOff(CLAUDE.id, again);
    expect(saved(CLAUDE.id)?.cutOff).toEqual(held);
    await told();
    expect(heard).toEqual([CLAUDE.id]);
  });
});

describe("an address's refusal", () => {
  it("takes the address's newest words, a reading's acceptance, and Anthropic's own refusal", async () => {
    const { vault, saved, heard } = world([CLAUDE]);
    const gateway = () => saved(CLAUDE.id)?.cutOff?.gateway;
    vault.noteCutOff(CLAUDE.id, { class: "signed_out", gateway: GATEWAY });
    vault.noteCutOff(CLAUDE.id, { class: "signed_out", gateway: GATEWAY });
    await told();
    expect(heard).toEqual([CLAUDE.id]);
    const newer = { ...GATEWAY, said: "403 from the hub" };
    vault.noteCutOff(CLAUDE.id, { class: "signed_out", gateway: newer });
    expect(gateway()).toEqual(newer);
    expect(vault.noteAccepted(CLAUDE.id, "reading")).toBe(false);
    expect(gateway()).toEqual({ ...newer, accepted: true });
    vault.noteRejected(CLAUDE.id);
    expect(gateway()).toBeUndefined();
    expect(vault.cutOff(CLAUDE.id)?.class).toBe("signed_out");
    await told();
    expect(heard).toHaveLength(4);
    vault.noteRejected(CLAUDE.id);
    await told();
    expect(heard).toHaveLength(4);
  });

  it.each([
    ["a turn", "turn", GATEWAY],
    ["a reading, once no address stands between", "reading", undefined],
  ] as const)("ends on %s the provider accepts", (_which, by, gateway) => {
    const { vault, saved } = world([CLAUDE]);
    vault.noteCutOff(CLAUDE.id, { class: "signed_out", ...(gateway ? { gateway } : {}) });
    expect(vault.noteAccepted(CLAUDE.id, by)).toBe(true);
    expect(vault.noteAccepted(CLAUDE.id, by)).toBe(false);
    expect([vault.acceptedMark(CLAUDE.id), vault.acceptedMark(OTHER.id)]).toEqual([2, 0]);
    expect(saved(CLAUDE.id)).toEqual(CLAUDE);
  });

  it("leaves a spent allowance and a refusal alone when a turn is accepted", () => {
    const { vault } = world([CLAUDE, CODEX]);
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    vault.noteCutOff(CODEX.id, spent());
    expect([CLAUDE.id, CODEX.id].map((id) => vault.noteAccepted(id))).toEqual([false, false]);
    expect(vault.cutOff(CLAUDE.id)?.class).toBe("refused");
    expect(vault.cutOff(CODEX.id)?.class).toBe("no_headroom");
  });
});

describe("a withheld account's status", () => {
  it.each([
    ["refused", "refused"],
    ["signed_out", "signed_out"],
    ["no_headroom", undefined],
  ] as const)("says %s before any read as %s", (cutOffClass, reason) => {
    const { vault, open } = world([CLAUDE]);
    vault.noteCutOff(CLAUDE.id, { class: cutOffClass, resetsAt: RESET });
    const restarted = open();
    expect(restarted.withheldReason(CLAUDE.id)).toBe(reason);
    expect(restarted.servesSync(CLAUDE.id)).toBe(reason ? false : undefined);
  });

  it.each<[string, CredentialHealth, Partial<CredentialHealth>]>([
    [
      "lays a refusal over a healthy read, without the read's own sentence",
      { state: "healthy", authType: "oauth", detail: "Max plan", identity: { label: "sam" } },
      { state: "degraded", authType: "oauth", reason: "refused", identity: { label: "sam" } },
    ],
    [
      "keeps proof of a sign-out",
      { state: "needs_reauth", reason: "refresh_token_lapsed" },
      { state: "needs_reauth", reason: "refresh_token_lapsed" },
    ],
    ["keeps an empty store", { state: "unsigned" }, { state: "unsigned" }],
    [
      "keeps a missing client's sentence",
      { state: "degraded", reason: "client_missing", detail: "Install Claude Code." },
      { state: "degraded", reason: "client_missing", detail: "Install Claude Code." },
    ],
  ])("%s", async (_what, health, reported) => {
    const { vault, facts } = world([CLAUDE]);
    facts.health = health;
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    const { stamp: _stamp, ...read } = await vault.health(CLAUDE.id, { refresh: true });
    expect(read).toEqual(reported);
  });

  it("says a lost sign-in over a healthy read, and nothing of a spent allowance", async () => {
    const { vault, facts } = world([CLAUDE]);
    facts.stamp = {};
    vault.noteCutOff(CLAUDE.id, spent());
    expect((await vault.health(CLAUDE.id, { refresh: true })).state).toBe("healthy");
    vault.noteCutOff(CLAUDE.id, { class: "signed_out" });
    expect(vault.withheldReason(CLAUDE.id)).toBe("signed_out");
    expect(await vault.health(CLAUDE.id, { refresh: true })).toMatchObject({
      state: "degraded",
      reason: "signed_out",
    });
  });
});

describe("a spent allowance's end", () => {
  it("comes at its reset, saved and told", async () => {
    const { vault, facts, saved, heard } = world([CODEX]);
    vault.noteCutOff(CODEX.id, spent());
    facts.now = RESET - 1;
    expect(vault.heldSpent(CODEX.id)).toBe(true);
    facts.now = RESET;
    expect(vault.cutOff(CODEX.id)).toBeUndefined();
    expect(saved(CODEX.id)).toEqual(CODEX);
    await told();
    expect(heard).toEqual([CODEX.id, CODEX.id]);
  });

  it("comes early on a reading above the lowest one seen, which it keeps on the row", () => {
    const { vault, open, saved, writes } = world([CODEX]);
    expect(vault.noteReading(CODEX.id, 40)).toBe(false);
    vault.noteCutOff(CODEX.id, spent());
    expect(vault.noteReading(CODEX.id, 8)).toBe(false);
    expect(writes(() => vault.noteReading(CODEX.id, 8))).toBe(false);
    expect(vault.heldSpent(CODEX.id)).toBe(true);
    expect(vault.noteReading(CODEX.id, 3)).toBe(false);
    expect(saved(CODEX.id)?.cutOff?.leftPercent).toBe(3);
    const restarted = open();
    expect(restarted.noteReading(CODEX.id, 3)).toBe(false);
    expect(restarted.noteReading(CODEX.id, 4)).toBe(true);
    expect(saved(CODEX.id)).toEqual(CODEX);
  });

  it("comes on the captain's Try again, after which the account goes by its provider's answers", async () => {
    const { vault, open, saved, heard, writes } = world([CODEX, CLAUDE]);
    vault.tryPastSpent(CLAUDE.id);
    expect(saved(CLAUDE.id)).toEqual({ ...CLAUDE, goesByAnswers: true });
    vault.noteCutOff(CODEX.id, spent());
    vault.noteCutOff(CODEX.id, spent({ model: "gpt-5.5" }));
    vault.tryPastSpent(CODEX.id);
    expect(saved(CODEX.id)).toEqual({ ...CODEX, goesByAnswers: true });
    expect(open().goesByAnswers(CODEX.id)).toBe(true);
    expect(vault.goesByAnswers(OTHER.id)).toBe(false);
    await told();
    expect(heard).toHaveLength(4);
    expect(writes(() => vault.tryPastSpent(CODEX.id))).toBe(false);
    expect(vault.goesByAnswers(CODEX.id)).toBe(true);
    // The provider's next refusal answers the try, even one that names no reset.
    vault.noteCutOff(CODEX.id, { class: "signed_out" });
    expect(saved(CODEX.id)?.goesByAnswers).toBe(true);
    vault.noteCutOff(CODEX.id, spent({ resetsAt: undefined }));
    expect(saved(CODEX.id)?.goesByAnswers).toBeUndefined();
  });

  it("never comes on Try again for a hold the person's budget set, nor for a refusal", () => {
    const { vault, saved } = world([ROUTER, CLAUDE]);
    vault.noteCutOff(ROUTER.id, spent({ budget: MONTHLY }));
    vault.tryPastSpent(ROUTER.id);
    expect(vault.heldSpent(ROUTER.id)).toBe(true);
    expect(vault.goesByAnswers(ROUTER.id)).toBe(false);
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    vault.tryPastSpent(CLAUDE.id);
    expect(saved(CLAUDE.id)?.cutOff?.class).toBe("refused");
  });
});

describe("Try Claude again", () => {
  it.each<[string, CutOff, boolean]>([
    ["a refusal", { class: "refused" }, true],
    ["an address's refusal", { class: "signed_out", gateway: GATEWAY }, true],
    ["a lost sign-in", { class: "signed_out" }, false],
    ["a spent allowance", spent(), false],
  ])("ends %s only where it can, and has the next read ask again", async (_what, cutOff, ends) => {
    const { vault, health } = world([CLAUDE]);
    vault.noteCutOff(CLAUDE.id, cutOff);
    await vault.health(CLAUDE.id);
    await told();
    const asked = health.mock.calls.length;
    expect(vault.tryAgain(CLAUDE.id)).toBe(ends);
    expect(vault.cutOff(CLAUDE.id) === undefined).toBe(ends);
    // What the last read said, with no cut-off over it, stands at once.
    if (ends) expect(vault.servesSync(CLAUDE.id)).toBe(true);
    await vault.health(CLAUDE.id);
    expect(health.mock.calls.length).toBe(ends ? asked + 1 : asked);
  });
});

describe("another login in the account's store", () => {
  it("ends what stood on the old one, and is told to every listener that stayed", async () => {
    const { vault, open, saved, heard: cutOffs } = world([CLAUDE]);
    const heard: string[] = [];
    const left: string[] = [];
    vault.onLoginChange((id) => heard.push(id));
    expect(vault.onLoginChange((id) => left.push(id))()).toBe(true);
    vault.noteCredentialRead(CLAUDE.id, undefined);
    expect(vault.loginSync(CLAUDE.id)).toBeUndefined();
    vault.noteCredentialRead(CLAUDE.id, { login: "login-a" });
    expect([vault.loginSync(CLAUDE.id), vault.loginSync(OTHER.id)]).toEqual(["login-a", undefined]);
    vault.setKeepGoingOnCredits(CLAUDE.id, true);
    vault.noteServedOnCredits(CLAUDE.id);
    vault.tryPastSpent(CLAUDE.id);
    vault.setQuotaWait(CLAUDE.id, { until: RESET, login: "login-a" });
    vault.noteCredentialRead(CLAUDE.id, { login: "login-a" });
    vault.noteCredentialRead(CLAUDE.id, undefined);
    expect(vault.loginSync(CLAUDE.id)).toBe("login-a");
    expect(saved(CLAUDE.id)).toMatchObject({ goesByAnswers: true, servedOnCredits: true });
    await told();
    expect(heard).toEqual([]);
    vault.noteCredentialRead(CLAUDE.id, { login: "login-b" });
    expect(heard).toEqual([]);
    await told();
    expect([heard, left, cutOffs]).toEqual([[CLAUDE.id], [], []]);
    expect(saved(CLAUDE.id)).toEqual({ ...CLAUDE, keepGoingOnCredits: true, login: "login-b" });
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    vault.noteCutOff(CLAUDE.id, spent({ model: "claude-opus-5" }));
    // Another login ends a refusal seen before any read could stamp it.
    const restarted = open();
    restarted.noteCredentialRead(CLAUDE.id, { login: "login-c" });
    expect(saved(CLAUDE.id)).toEqual({ ...CLAUDE, keepGoingOnCredits: true, login: "login-c" });
  });

  it("has the next read ask again, as neither the same login nor an unreadable one does", async () => {
    const { vault, health } = world([CLAUDE]);
    const asks = async () => {
      const before = health.mock.calls.length;
      await vault.health(CLAUDE.id);
      return health.mock.calls.length - before;
    };
    expect([await asks(), await asks()]).toEqual([1, 0]);
    const reads: [CredentialStamp | undefined, number][] = [
      [{ login: "login-a" }, 0],
      [undefined, 0],
      [{ login: "login-b" }, 1],
    ];
    for (const [stamp, asked] of reads) {
      vault.noteCredentialRead(CLAUDE.id, stamp);
      expect(await asks()).toBe(asked);
    }
    const first = world([CLAUDE]);
    first.facts.stamp = {};
    await first.vault.health(CLAUDE.id);
    first.vault.noteCredentialRead(CLAUDE.id, { login: "login-a" });
    await first.vault.health(CLAUDE.id);
    expect(first.health).toHaveBeenCalledTimes(1);
  });

  it("keeps a hold the person's budget set, whichever login serves it", () => {
    const { vault } = world([ROUTER]);
    vault.noteCredentialRead(ROUTER.id, { login: "key-a" });
    vault.noteCutOff(ROUTER.id, spent({ budget: MONTHLY }));
    vault.noteCredentialRead(ROUTER.id, { login: "key-b" });
    expect(vault.heldSpent(ROUTER.id)).toBe(true);
  });

  it("adopts what the first read shows of a standing refusal, and ends it once that changes", async () => {
    const { vault, saved, heard } = world([CLAUDE]);
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    vault.noteCredentialRead(CLAUDE.id, { client: "2.1.234" });
    expect(saved(CLAUDE.id)?.cutOff?.stamp).toEqual({ client: "2.1.234" });
    vault.noteCredentialRead(CLAUDE.id, undefined);
    expect(vault.cutOff(CLAUDE.id)?.stamp).toEqual({ client: "2.1.234" });
    await told();
    expect(heard).toEqual([CLAUDE.id]);
    vault.noteCredentialRead(CLAUDE.id, { client: "2.1.240" });
    expect(saved(CLAUDE.id)?.cutOff).toBeUndefined();
    await told();
    expect(heard).toEqual([CLAUDE.id, CLAUDE.id]);
  });

  it("settles nothing on a spent allowance whose reset has passed", () => {
    const { vault, facts, saved } = world([CODEX]);
    vault.noteCutOff(CODEX.id, spent());
    facts.now = RESET;
    vault.noteCredentialRead(CODEX.id, { written: "2" });
    expect(saved(CODEX.id)).toEqual(CODEX);
  });
});

describe("a saved allowance wait", () => {
  it("is copied, replaced when it moves, and ended by none", () => {
    const { vault, saved, writes } = world([CLAUDE]);
    expect(writes(() => vault.setQuotaWait(CLAUDE.id, undefined))).toBe(false);
    expect(vault.quotaWait(CLAUDE.id)).toBeUndefined();
    for (const wait of [{ until: RESET }, { until: RESET, login: "a" }, { until: RESET + 1 }]) {
      vault.setQuotaWait(CLAUDE.id, wait);
      expect(saved(CLAUDE.id)?.quotaWait).toEqual(wait);
      expect(writes(() => vault.setQuotaWait(CLAUDE.id, wait))).toBe(false);
      expect(vault.quotaWait(CLAUDE.id)).toEqual(wait);
      expect(vault.quotaWait(CLAUDE.id)).not.toBe(vault.quotaWait(CLAUDE.id));
    }
    vault.setQuotaWait(CLAUDE.id, undefined);
    expect(saved(CLAUDE.id)).toEqual(CLAUDE);
  });
});

describe("the credits past an allowance", () => {
  it("are learned from a paid answer and the held refusal, and unknown otherwise", () => {
    const { vault, open, saved } = world([GO]);
    expect(vault.noteServedOnCredits(GO.id)).toBe(false);
    vault.setKeepGoingOnCredits(GO.id, true);
    expect([vault.keepsGoingOnCredits(GO.id), vault.servesOnCredits(GO.id)]).toEqual([true, true]);
    expect(vault.keepsGoingOnCredits(OTHER.id)).toBe(false);
    expect(vault.learnedCredits(GO.id)).toBeUndefined();
    expect([vault.noteServedOnCredits(GO.id), vault.noteServedOnCredits(GO.id)]).toEqual([
      true,
      false,
    ]);
    expect(open().learnedCredits(GO.id)).toEqual({ state: "available", inUse: true });
    vault.noteReading(GO.id, 0);
    expect(vault.learnedCredits(GO.id)).toEqual({ state: "available", inUse: true });
    vault.noteCutOff(GO.id, { class: "signed_out" });
    expect(saved(GO.id)?.servedOnCredits).toBe(true);
    vault.noteAccepted(GO.id);
    vault.noteCutOff(GO.id, spent({ creditsState: "spent" }));
    expect(saved(GO.id)?.servedOnCredits).toBeUndefined();
    expect(vault.learnedCredits(GO.id)).toEqual({ state: "spent" });
    expect([vault.servesOnCredits(GO.id), vault.noteServedOnCredits(GO.id)]).toEqual([
      false,
      false,
    ]);
    expect([vault.noteCreditsAvailable(GO.id), vault.noteCreditsAvailable(GO.id)]).toEqual([
      true,
      false,
    ]);
    expect(saved(GO.id)).toEqual({ ...GO, keepGoingOnCredits: true });
  });

  it("say nothing of a hold whose refusal did not, and end no hold with the switch off", () => {
    const { vault } = world([GO]);
    vault.noteCutOff(GO.id, spent());
    expect(vault.learnedCredits(GO.id)).toBeUndefined();
    expect(vault.noteCreditsAvailable(GO.id)).toBe(false);
    expect(vault.heldSpent(GO.id)).toBe(true);
  });

  it("are forgotten, on disk too, by allowance left and by the switch going off", () => {
    const { vault, saved, writes } = world([GO]);
    vault.setKeepGoingOnCredits(GO.id, true);
    vault.noteServedOnCredits(GO.id);
    vault.noteReading(GO.id, 1);
    expect(saved(GO.id)).toEqual({ ...GO, keepGoingOnCredits: true });
    expect(writes(() => vault.noteReading(GO.id, 1))).toBe(false);
    vault.noteServedOnCredits(GO.id);
    vault.setKeepGoingOnCredits(GO.id, false);
    expect(saved(GO.id)).toEqual(GO);
  });
});

describe("what a person sets on an account", () => {
  it.each<[string, AccountRecord, AccountRecord, (vault: AccountVault, id: string) => void]>([
    [
      "This account cannot keep going on credits.",
      CODEX,
      ROUTER,
      (vault, id) => vault.setKeepGoingOnCredits(id, true),
    ],
    [
      "This account cannot keep going on credits.",
      CLAUDE,
      row("acct_grok", "xai"),
      (vault, id) => vault.setKeepGoingOnCredits(id, true),
    ],
    [
      "Only a Claude account takes an allowance reader.",
      CLAUDE,
      CODEX,
      (vault, id) => vault.setAllowanceReader(id, "hub-left --json"),
    ],
    [
      "Only an account billed by use takes a spending budget.",
      ROUTER,
      CODEX,
      (vault, id) => vault.setBudget(id, MONTHLY),
    ],
    [
      "Only a Codex account can use saved resets on its own.",
      CODEX,
      CLAUDE,
      (vault, id) => vault.setUseSavedResets(id, true),
    ],
  ])("is refused in words where it does not apply: %s", (words, takes, refuses, set) => {
    const { vault, saved } = world([takes, refuses]);
    expect(() => set(vault, refuses.id)).toThrow(words);
    expect(() => set(vault, "acct_none")).toThrow('Unknown account "acct_none".');
    expect(saved(refuses.id)).toEqual(refuses);
    set(vault, takes.id);
    expect(saved(takes.id)).not.toEqual(takes);
    expect(saved(OTHER.id)).toEqual(OTHER);
  });

  it("goes off on any account, leaving its row as it was", () => {
    const { vault, saved } = world([ROUTER, CODEX]);
    vault.setKeepGoingOnCredits(ROUTER.id, false);
    vault.setUseSavedResets(ROUTER.id, false);
    vault.setAllowanceReader(ROUTER.id, undefined);
    vault.setBudget(CODEX.id, undefined);
    expect([saved(ROUTER.id), saved(CODEX.id)]).toEqual([ROUTER, CODEX]);
  });

  it("keeps an allowance reader, a custom connection's with its own record", () => {
    const { vault, open, pi, saved } = world([CLAUDE, HUB, RETIRED]);
    vault.setAllowanceReader(CLAUDE.id, "hub-left --json");
    expect(open().allowanceReader(CLAUDE.id)).toBe("hub-left --json");
    const custom = vi.spyOn(pi.custom, "allowanceReader").mockReturnValue("hub-left --team");
    expect(vault.allowanceReader(HUB.id)).toBe("hub-left --team");
    expect(custom.mock.calls).toEqual([[HUB.id]]);
    expect([RETIRED.id, "acct_none", OTHER.id].map((id) => vault.allowanceReader(id))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    vault.setAllowanceReader(CLAUDE.id, undefined);
    expect(saved(CLAUDE.id)).toEqual(CLAUDE);
  });

  it("keeps a spending budget it can still read, copied from what was given", () => {
    const unreadable = row("acct_edited", "openrouter", {
      budget: { usd: -3, period: "month" },
    });
    const off = row("acct_off", "cursor", { budget: MONTHLY });
    const { vault, open, saved } = world([unreadable, off, ROUTER]);
    vault.setBudget(ROUTER.id, { ...MONTHLY, note: "mine" } as AccountBudget);
    expect(saved(ROUTER.id)).toEqual({ ...ROUTER, budget: MONTHLY });
    expect(open().budget(ROUTER.id)).toEqual(MONTHLY);
    expect([unreadable.id, off.id, OTHER.id, "acct_none"].map((id) => vault.budget(id))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(() => vault.setBudget(ROUTER.id, { usd: 0, period: "day" })).toThrow();
    vault.setBudget(ROUTER.id, undefined);
    expect(saved(ROUTER.id)).toEqual(ROUTER);
  });

  it.each<[string, AccountBudget | undefined, AccountBudget | undefined]>([
    ["goes on under a smaller one", { usd: 10, period: "month" }, { usd: 10, period: "month" }],
    ["ends with a raised one", { usd: 40, period: "month" }, undefined],
    ["ends with another period", { usd: 20, period: "week" }, undefined],
    ["ends with none", undefined, undefined],
  ])("a budget's own hold %s", async (_how, next, under) => {
    const { vault, saved, heard } = world([ROUTER]);
    vault.setBudget(ROUTER.id, MONTHLY);
    vault.noteCutOff(ROUTER.id, spent({ budget: MONTHLY }));
    vault.setBudget(ROUTER.id, next);
    expect(saved(ROUTER.id)?.cutOff?.budget).toEqual(under);
    expect(vault.heldSpent(ROUTER.id)).toBe(under !== undefined);
    await told();
    expect(heard).toHaveLength(under ? 1 : 2);
  });

  it("leaves a hold no budget set as it is", () => {
    const { vault, facts, saved } = world([ROUTER]);
    vault.setBudget(ROUTER.id, MONTHLY);
    vault.noteCutOff(ROUTER.id, spent());
    const held = saved(ROUTER.id)?.cutOff;
    vault.setBudget(ROUTER.id, undefined);
    expect(saved(ROUTER.id)?.cutOff).toEqual(held);
    facts.now = RESET;
    vault.setBudget(ROUTER.id, MONTHLY);
    expect(saved(ROUTER.id)).toEqual({ ...ROUTER, budget: MONTHLY });
  });

  it("limits it to projects, each once, and adds a new project only to a limited one", () => {
    const { vault, open, saved, writes } = world([CODEX]);
    vault.allowNewProject(CODEX.id, "proj-c");
    expect(vault.limitedToSync(CODEX.id)).toBeUndefined();
    vault.setUseOn(CODEX.id, ["proj-a", "proj-b", "proj-a"]);
    expect(writes(() => vault.allowNewProject(CODEX.id, "proj-b"))).toBe(false);
    expect(open().limitedToSync(CODEX.id)).toEqual(["proj-a", "proj-b"]);
    vault.allowNewProject(CODEX.id, "proj-c");
    expect(saved(CODEX.id)?.useOn).toEqual(["proj-a", "proj-b", "proj-c"]);
    expect(vault.limitedToSync(OTHER.id)).toBeUndefined();
    vault.setUseOn(CODEX.id, null);
    expect(saved(CODEX.id)).toEqual(CODEX);
  });

  it("keeps the saved-resets switch and the attempt Codex has not answered, copied both ways", () => {
    const { vault, open, saved } = world([CODEX]);
    vault.setUseSavedResets(CODEX.id, true);
    expect([open().usesSavedResets(CODEX.id), vault.usesSavedResets(OTHER.id)]).toEqual([
      true,
      false,
    ]);
    vault.setUseSavedResets(CODEX.id, false);
    expect(saved(CODEX.id)).toEqual(CODEX);
    expect(vault.savedResetAttempt(CODEX.id)).toBeUndefined();
    const attempt = { key: "try-1", creditId: "credit-7" };
    vault.setSavedResetAttempt(CODEX.id, attempt);
    attempt.key = "changed";
    const read = vault.savedResetAttempt(CODEX.id);
    expect(read).toEqual({ key: "try-1", creditId: "credit-7" });
    if (read) read.key = "changed";
    expect(open().savedResetAttempt(CODEX.id)).toEqual({ key: "try-1", creditId: "credit-7" });
    expect(vault.savedResetAttempt(CODEX.id)?.key).toBe("try-1");
    vault.setSavedResetAttempt(CODEX.id, undefined);
    expect(saved(CODEX.id)).toEqual(CODEX);
  });
});

describe("the models the accounts serve", () => {
  const model = (provider: string, id: string) => ({ provider, id, name: `${id} by ${provider}` });
  const listing = (...models: ReturnType<typeof model>[]) => ({ available: models, models });

  it("lists each enabled account's own, by account and once for the pool", async () => {
    const off = row("acct_off", "openai-codex", { enabled: false });
    const gpt = model("openai-codex", "gpt-5.5");
    const mini = model("openai-codex", "gpt-5.5-mini");
    const own = model("lab", "llama-5");
    const settled = {
      ...listing(gpt, mini, own, model("anthropic", "claude-opus-5"), model("cursor", "auto")),
      models: [{ ...gpt, reasoning: false }],
    };
    const asked: unknown[] = [];
    const { vault, facts } = world(
      [off, CODEX, GO, CLAUDE, RETIRED],
      {
        [OTHER.id]: listing(gpt),
        [off.id]: listing(model("openai-codex", "o9")),
        [CODEX.id]: settled,
      },
      {
        piModelFilter: (id) => (id === CODEX.id ? new Set(["gpt-5.5"]) : undefined),
        modelsForAccount: (account) => {
          asked.push(account);
          return [model("anthropic", "claude-opus-5")];
        },
      },
    );
    const rows = () => vault.availableModelsByAccount();
    expect(rows().map((each) => each.accountId)).toEqual([OTHER.id, CODEX.id]);
    expect(asked).toEqual([]);
    await vault.status(CLAUDE.id);
    expect(rows()).toEqual([
      {
        accountId: OTHER.id,
        accountLabel: OTHER.label,
        providerId: "openai-codex",
        models: [{ ...gpt, reasoningCapabilities: { levels: [], fixed: "off" } }],
      },
      {
        accountId: CODEX.id,
        accountLabel: CODEX.label,
        providerId: "openai-codex",
        models: [
          { ...gpt, reasoningCapabilities: { levels: [], fixed: "off" } },
          { ...own, reasoningCapabilities: undefined },
        ],
      },
      {
        accountId: CLAUDE.id,
        // The first read renames a Claude account for who is signed in.
        accountLabel: "sam@example.com",
        providerId: "anthropic-claude",
        models: [model("anthropic", "claude-opus-5")],
      },
    ]);
    expect(asked).toEqual([{ accountId: CLAUDE.id, providerId: "anthropic-claude" }]);
    expect(vault.availableModels().map(({ id }) => id)).toEqual([
      "gpt-5.5",
      "llama-5",
      "claude-opus-5",
    ]);
    facts.health = { state: "degraded", reason: "client_missing" };
    await vault.status(CLAUDE.id, { refresh: true });
    expect(rows().map((each) => each.accountId)).toEqual([OTHER.id, CODEX.id]);
  });

  it("lists none for a client-served account no one named models for", async () => {
    const { vault } = world([CLAUDE]);
    await vault.status(CLAUDE.id);
    expect(vault.availableModelsByAccount()).toMatchObject([{ accountId: CLAUDE.id, models: [] }]);
    expect(vault.listedModels(CLAUDE)).toEqual([]);
  });

  it("lists a custom connection's checked models alone, and no withheld Bedrock account's", async () => {
    const checked = model(HUB.providerId, "hub-large");
    const { vault, pi } = world([HUB, BEDROCK], {
      [HUB.id]: listing(checked, model(HUB.providerId, "hub-small"), model("lab", "llama-5")),
      [BEDROCK.id]: listing(model("amazon-bedrock", "nova-3")),
    });
    const asked = vi.spyOn(pi.custom, "checked").mockImplementation((_id, id) => id === checked.id);
    const ids = () =>
      vault.availableModelsByAccount().map((each) => each.models.map((served) => served.id));
    expect(ids()).toEqual([["hub-large"], ["nova-3"]]);
    expect(asked.mock.calls).toEqual([
      [HUB.id, "hub-large"],
      [HUB.id, "hub-small"],
    ]);
    vault.noteCutOff(HUB.id, { class: "refused" });
    vault.noteCutOff(BEDROCK.id, { class: "refused" });
    expect(ids()).toEqual([["hub-large"]]);
  });

  it("is read once every enabled account has said what it serves", async () => {
    const runtimes: Runtimes = { [OTHER.id]: {} };
    const off = row("acct_off", "openai-codex", { enabled: false });
    const { vault } = world([off, CODEX, CLAUDE], runtimes);
    expect(vault.poolRead()).toBe(false);
    await vault.status(CLAUDE.id);
    expect(vault.poolRead()).toBe(false);
    runtimes[CODEX.id] = {};
    expect(vault.poolRead()).toBe(true);
    const { vault: unread } = world([CLAUDE], runtimes);
    expect(unread.poolRead()).toBe(false);
  });

  it("names what a withheld client-served account would list, and none for a Pi one", () => {
    const asked: unknown[] = [];
    const { vault } = world(
      [CLAUDE, CODEX],
      {},
      {
        modelsForAccount: (account) => {
          asked.push(account);
          return [model("anthropic", "claude-opus-5")];
        },
      },
    );
    vault.noteCutOff(CLAUDE.id, { class: "refused" });
    expect(vault.listedModels(CLAUDE)).toEqual([model("anthropic", "claude-opus-5")]);
    expect(vault.listedModels(CODEX)).toEqual([]);
    expect(asked).toEqual([{ accountId: CLAUDE.id, providerId: CLAUDE.providerId }]);
  });

  it("reads a Pi account's own catalog, its date and its runtime, and no other's", async () => {
    const off = row("acct_off", "openai-codex", { enabled: false });
    const listed = listing(model("openai-codex", "gpt-5.5"), model("lab", "llama-5"));
    const { vault, pi, dir } = world([CODEX, off, CLAUDE, GO], {
      [CODEX.id]: listed,
      [off.id]: listed,
      [CLAUDE.id]: listed,
    });
    expect(vault.piCatalogIds(CODEX.id)).toEqual(["gpt-5.5"]);
    expect([GO.id, CLAUDE.id, "acct_none"].map((id) => vault.piCatalogIds(id))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const dated = vi.spyOn(pi, "catalogDate").mockResolvedValue(NOW);
    expect(await vault.piCatalogDate(CODEX.id)).toBe(NOW);
    for (const id of [CLAUDE.id, "acct_none"]) {
      const none = vault.piCatalogDate(id);
      expect(none).toBeInstanceOf(Promise);
      expect(await none).toBeUndefined();
    }
    expect(dated.mock.calls).toEqual([
      [
        {
          providerId: "openai-codex",
          accountId: CODEX.id,
          dir: join(dir, "accounts", "openai-codex", CODEX.id),
        },
      ],
    ]);
    expect(vault.piModelRuntimes()).toMatchObject([{ id: CODEX.id }]);
  });

  it("asks for every enabled Pi account's catalog again, and answers once each has settled", async () => {
    const off = row("acct_off", "openai-codex", { enabled: false });
    const { vault, pi } = world([CODEX, off, CLAUDE]);
    let settle: (landed: boolean) => void = () => {};
    const asked = vi.spyOn(pi, "refreshCatalog").mockImplementation(
      ({ accountId }) =>
        new Promise((resolve) => {
          if (accountId === CODEX.id) settle = resolve;
          else resolve(true);
        }),
    );
    let answer: unknown = "waiting";
    const refreshing = vault.refreshPiCatalogs().then((settled) => {
      answer = settled;
    });
    await told();
    expect(answer).toBe("waiting");
    settle(true);
    await refreshing;
    expect(answer).toBeUndefined();
    expect(asked.mock.calls).toEqual([
      [{ accountId: OTHER.id, providerId: "openai-codex" }],
      [{ accountId: CODEX.id, providerId: "openai-codex" }],
    ]);
  });
});
