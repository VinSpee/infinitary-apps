import type { AutomationList, AutomationRule, AutomationSave } from "@shared/automation";
import * as m from "@shared/i18n/messages.generated";
import { useCallback, useEffect, useRef, useState } from "react";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { messageOf } from "./automationParts";
import { rowAt, type SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

type Rules = AutomationRule[];

/** The place Pause all's refusal stands at. */
export const PAUSE_ALL = "pause-all";

/** The place a rule's saved form waits at, and its refusal stands at. */
export const ruleSavePlace = (id: string) => `save:${id}`;

/** The rules with this one as the home answered it, a new one last until the list is read again. */
function withRule(rules: Rules, rule: AutomationRule): Rules {
  return rules.some(({ id }) => id === rule.id)
    ? rules.map((one) => (one.id === rule.id ? rule : one))
    : [...rules, rule];
}

/** A paused rule looks for nothing, so it has no next run and no failing look. */
const paused = (rule: AutomationRule): AutomationRule => ({
  ...rule,
  state: "paused",
  nextFire: null,
  failing: undefined,
});

/** Its next run stays the home's to say: only the state is drawn. */
const resumed = (rule: AutomationRule): AutomationRule => ({ ...rule, state: "enabled" });

const drawn =
  (id: string, change: (rule: AutomationRule) => AutomationRule): SettingDraw<Rules> =>
  (rules) =>
    rules.map((rule) => (rule.id === id ? change(rule) : rule));

/** What a save asks for, as the home keeps it; its revision and next run follow with the answer. */
const edited =
  ({ name, spec, prompt, projectId }: AutomationSave, when: string | undefined) =>
  (rule: AutomationRule): AutomationRule => ({
    ...rule,
    name: name || undefined,
    spec: spec.kind === "weekly" ? { ...spec, days: [...spec.days].sort((a, b) => a - b) } : spec,
    prompt,
    projectId,
    when,
  });

/** Runs a write so a refusal says the home's words alone. */
async function plain<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (caught) {
    throw new Error(messageOf(caught));
  }
}

/** The automation rules as Settings shows them, with every press on them drawn as it is made. */
export function useAutomationRules() {
  const [failed, setFailed] = useState(false);
  // An answered write carries its one rule, which goes into the list as the home last said it:
  // the next queued write is sent before React draws the answer to this one.
  const home = useRef<Rules>([]);
  const heard = useCallback((list: AutomationList): Rules | null => {
    setFailed(list.state === "unavailable");
    // Unreadable is not empty: the rules as last read stay.
    return list.state === "ready" || list.rules.length > 0 ? list.rules : null;
  }, []);
  const writer = useSettingSave<Rules>(async () => {
    const rules = heard(await window.infinitary.automation.list());
    if (!rules) throw new Error(m.settingsAutomationUnreadable());
    return rules;
  });
  const { apply, refresh, save, send, orSay, value, saved, errors, working } = writer;
  home.current = saved ?? [];
  useEffect(
    () =>
      appReadExecutor().subscribe(
        "automation.list",
        {},
        {
          onValue: (list) => {
            const rules = heard(list as AutomationList);
            if (rules) apply(rules);
          },
          onError: () => setFailed(true),
        },
      ),
    [apply, heard],
  );

  /** One press on one rule, whose answer is that rule, or null once the press removed it: a push meanwhile was not taken, so the list is read again. */
  const press = async (
    id: string | undefined,
    write: () => Promise<AutomationRule | null>,
    draw: SettingDraw<Rules> | undefined,
    at: string,
  ): Promise<boolean> => {
    const made = await save(
      async () => {
        const rule = await plain(write);
        home.current = rule
          ? withRule(home.current, rule)
          : home.current.filter((one) => one.id !== id);
        return home.current;
      },
      draw,
      at,
    );
    if (made) void refresh();
    return made;
  };

  return {
    rules: value,
    failed,
    errors,
    working,
    refresh,
    setState: (id: string, change: "pause" | "resume") =>
      press(
        id,
        () => window.infinitary.automation.setState(id, change),
        drawn(id, change === "pause" ? paused : resumed),
        rowAt(id, "state"),
      ),
    pauseAll: () =>
      send(
        () => plain(() => window.infinitary.automation.pauseAll()),
        (rules) => rules.map((rule) => (rule.state === "enabled" ? paused(rule) : rule)),
        PAUSE_ALL,
      ),
    /**
     * Saves a rule for the form it was edited in, which says why it was not
     * made. A new rule's id and what turning one on starts are the home's to
     * say; an edit is drawn, with `when` its event's words.
     */
    saveRule: async (request: AutomationSave, when: string | undefined) => {
      const { id } = request;
      const at = ruleSavePlace(id ?? "new");
      let answer: AutomationRule | undefined;
      await orSay(
        press(
          id,
          async () => {
            answer = await window.infinitary.automation.save(request);
            return answer;
          },
          id && !request.enable ? drawn(id, edited(request, when)) : undefined,
          at,
        ),
        at,
      );
      return answer?.id ?? id;
    },
    /** A rule kept in a file, as its newest commit has it: what that comes to is the home's to say. */
    applyFile: (id: string, commit: string) =>
      press(id, () => window.infinitary.automation.apply(id, commit), undefined, rowAt(id, "file")),
    remove: (id: string) =>
      send(
        () => plain(() => window.infinitary.automation.delete(id)),
        (rules) => rules.filter((rule) => rule.id !== id),
        rowAt(id, "remove"),
      ),
  };
}
