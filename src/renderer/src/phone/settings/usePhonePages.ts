import { AUTOMATION_UNREADABLE, type AutomationList, type AutomationRun } from "@shared/automation";
import type { RepoPolicyPatch } from "@shared/repos";
import type { UsageSummary, UsageUnit } from "@shared/usage";
import type { UsagePeriod } from "@shared/usageReadArgs";
import { useEffect, useMemo, useState } from "react";
import { useShellStore } from "../../app/store";
import { changesOff, type ViewMac } from "../../devices/viewWords";
import { ruleSavePlace, useAutomationRules } from "../../settings/automationPresses";
import {
  automationPage,
  automationRulePage,
  intelligencePage,
  PHONE_USAGE_QUERY,
  projectsPage,
  runbooksPage,
  usagePage,
} from "../../settings/phonePages";
import { PROJECT_DRAWS, pressPlace, refusalOf } from "../../settings/projectPresses";
import { allSaid, rowAt } from "../../settings/settingSave";
import { useDeviceSignIns } from "../../settings/useDeviceSignIns";
import { useListedProjects } from "../../settings/useListedProjects";
import { useSettingSave } from "../../settings/useSettingSave";
import { useCatalogReading, useReading } from "./useReading";

/** How often the accounts are read again with nothing said, as Intelligence reads them in a wide window. */
const ACCOUNTS_EVERY_MS = 10_000;

/** What a page asks of the presses made on it: whether any can be made now, and what became of each. */
export type PhoneChanges = {
  off: boolean;
  /** Why the last press on this row was not made. */
  words: (id: string) => string | undefined;
  /** Whether a press on this row waits for the computer to judge it. */
  working: (id: string) => boolean;
};

/** A saved view reads itself as it opens and as it changes, but not as the link to its computer comes back. */
function useReadOnceBack(refresh: () => Promise<void>) {
  const linkBack = useShellStore((s) => s.thisMac?.linkBack ?? 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a link that came back asks again
  useEffect(() => void refresh(), [refresh, linkBack]);
}

/**
 * The computer's own Settings pages for the phone layout: the same requests
 * the iPhone app makes, through the same row rules (`settings/phonePages.ts`),
 * so no rule or sentence is written twice. A page is null until its
 * computer answered, and stays off the list until then.
 */
export function usePhonePages(mac: ViewMac) {
  const api = window.infinitary;
  const home = mac.name;
  const off = useShellStore((s) => changesOff(s.thisMac));
  const devices = useDeviceSignIns();
  const accounts = useReading(
    "accounts",
    () =>
      Promise.all([
        api.accounts.list(),
        api.quota.snapshot(),
        api.auth.providers(),
        api.settings.getFirstmateAccount().catch(() => null),
      ]),
    ACCOUNTS_EVERY_MS,
  );
  const { listing, press } = useListedProjects();
  useReadOnceBack(listing.refresh);
  const folder = useReading("folder", () => api.repos.folder());
  const books = useSettingSave(() => api.settings.getRunbooks());
  useReadOnceBack(books.refresh);
  const saved = useAutomationRules();
  const { rules, failed } = saved;
  const automations = useMemo<AutomationList | null>(
    () =>
      failed
        ? { state: "unavailable", reason: AUTOMATION_UNREADABLE, rules: rules ?? [] }
        : rules && { state: "ready", rules },
    [rules, failed],
  );
  const [period, setPeriod] = useState<UsagePeriod>(PHONE_USAGE_QUERY.period);
  // The unit starts as the window's and changes nothing it saves.
  const [unit, setUnit] = useState<UsageUnit>(() => useShellStore.getState().usageUnit);
  const usage = useCatalogReading<UsageSummary>("usage.summary", { ...PHONE_USAGE_QUERY, period });
  // Another period's reading stays until the new one comes, so the page never empties.
  const [lastUsage, setLastUsage] = useState(usage);
  if (usage && usage !== lastUsage) setLastUsage(usage);

  return {
    home,
    projects: useMemo(
      () =>
        listing.value &&
        projectsPage({
          ...listing.value,
          folder: folder.value?.path ?? null,
          devices,
          accounts: accounts.value?.[0] ?? [],
          home,
        }),
      [listing.value, folder.value, devices, accounts.value, home],
    ),
    intelligence: useMemo(() => {
      if (!accounts.value) return null;
      const [list, snapshot, providers, firstmateAccount] = accounts.value;
      return intelligencePage({
        accounts: list,
        snapshot,
        providers,
        devices,
        firstmateAccount,
        home,
        now: Date.now(),
      });
    }, [accounts.value, devices, home]),
    runbooks: useMemo(
      () => books.value && runbooksPage({ books: books.value, home }),
      [books.value, home],
    ),
    usage: useMemo(
      () => lastUsage && usagePage({ summary: lastUsage, unit, home }),
      [lastUsage, unit, home],
    ),
    automation: useMemo(
      () => automations && automationPage({ list: automations, home }),
      [automations, home],
    ),
    usagePick: { period, setPeriod, unit, setUnit },
    raw: { automations, projects: listing.value?.projects ?? null },
    changes: {
      projects: { off, words: (id) => refusalOf(listing.errors, [id]), working: () => false },
      runbooks: {
        off,
        words: (id) => books.errors?.[id],
        working: (id) => books.working?.includes(id) === true,
      },
      automation: {
        off,
        words: (id) => allSaid(saved.errors?.[id], saved.errors?.[ruleSavePlace(id)]),
        working: (id) => [id, ruleSavePlace(id)].some((at) => saved.working?.includes(at) === true),
      },
    } satisfies Record<string, PhoneChanges>,
    presses: {
      configure: (id: string, patch: RepoPolicyPatch) =>
        press(
          () => api.repos.configure(id, patch),
          PROJECT_DRAWS.patch(id, patch),
          pressPlace(id, Object.keys(patch)[0] ?? ""),
        ),
      setRunbook: (id: string, enabled: boolean) =>
        books.save(
          () => api.settings.setRunbook(id, enabled),
          (all) => all.map((one) => (one.id === id ? { ...one, enabled } : one)),
          rowAt(id, "on"),
        ),
      applyRunbook: (id: string, commit: string) =>
        books.send(() => api.settings.applyRunbook(id, commit), undefined, rowAt(id, "file")),
      setRule: saved.setState,
      applyRule: saved.applyFile,
      pauseAll: saved.pauseAll,
      saveRule: saved.saveRule,
    },
  };
}

export type PhonePages = ReturnType<typeof usePhonePages>;

/** One automation's page: what the list says at once, then its next dates and its runs as they come. */
export function useRulePage(id: string | null, pages: PhonePages) {
  const api = window.infinitary;
  const list: AutomationList | null = pages.raw.automations;
  const rule = list?.rules.find((each) => each.id === id) ?? null;
  // A saved change is a new revision or state, so its dates and runs are read again.
  const key = rule ? `${rule.id}:${rule.revision}:${rule.state}:${rule.lastFired}` : "none";
  const dates = useReading(`dates:${key}`, async () =>
    rule ? (await api.automation.preview(rule.spec)).dates : null,
  );
  const runs = useCatalogReading<AutomationRun[]>(
    "automation.history",
    rule ? { id: rule.id } : null,
  );
  const integrations = useReading(`integrations:${key}`, async () =>
    rule?.spec.kind === "event" ? api.integrations.list() : null,
  );
  return useMemo(
    () =>
      rule &&
      automationRulePage({
        rule,
        dates: dates.value,
        runs,
        projects: pages.raw.projects ?? [],
        integrations: integrations.value,
        home: pages.home,
        now: Date.now(),
      }),
    [rule, dates.value, runs, pages.raw.projects, integrations.value, pages.home],
  );
}
