import * as m from "./i18n/messages.generated.ts";

/**
 * What an Unlock that left storage locked came to (docs/secrets.md, "In the
 * app"). `locked` is a store that says no more than that, as Linux's does; the
 * others are a Mac's Keychain. `refused-asks` is a saved item whose dialog was
 * shown; `refused-silently` is one macOS refused with no dialog known to have shown.
 * `app-damaged` is that refusal where macOS also finds Infinitary's own copy changed
 * since it was signed: only an undamaged copy opens Secrets.
 */
export type SecretsStillLocked =
  | "locked"
  | "cancelled"
  | "timed-out"
  | "helper-failed"
  | "no-dialog"
  | "refused-asks"
  | "refused-silently"
  | "app-damaged";
export type SecretsUnlock = "opened" | SecretsStillLocked;

/**
 * Only `refused-asks` names a button of a Keychain dialog, since only it is
 * known to have shown one with that button. `computer` is the first mate's, by name,
 * since a card's words are read on other computers and phones too.
 */
export const STILL_LOCKED_WORDS: Record<SecretsStillLocked, (computer: string) => string> = {
  locked: () => m.secretsAskStillLocked(),
  cancelled: () => m.secretsAskStillLockedCancelled(),
  "timed-out": () => m.secretsAskStillLockedTimedOut(),
  "helper-failed": () => m.secretsAskStillLockedHelper(),
  "no-dialog": () => m.secretsAskStillLockedNoDialog(),
  "refused-asks": () => m.secretsAskStillLockedMac(),
  "refused-silently": () => m.secretsAskStillLockedRefused(),
  "app-damaged": (computer) => m.secretsAskStillLockedDamaged({ computer }),
};
