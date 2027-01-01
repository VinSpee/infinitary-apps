import type { Card } from "@shared/cards";
import type { InvokeChannel } from "@shared/ipc";
import { expect } from "vitest";
import { createChangeDoor } from "../../../preload/changeDoor";
import { useShellStore } from "./store";

// The store loads first: it and the look import each other, and reached through the look
// it would build itself from slices that have not loaded yet.

import { appearanceSlice } from "./appearance";
import { noteLink } from "./sentChanges";

/**
 * What the window store's test files share (store.test.ts and one file per
 * slice beside its module): a card and its gesture, a picture, and the one
 * reset back to the store's first state, and the wait for its answers to
 * run through. Tests only; no app code imports it.
 */

/** The metadata every card gesture carries beside it: a fresh id of its own. */
export const gesture = (extra: Record<string, unknown> = {}) =>
  expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f]{32}$/), ...extra });

/** A card with an action is a decision; the store collapses only action-less notes. */
export const DECIDE: Card["actions"] = [{ id: "go", label: "Go", default: true }]; // i18n-exempt: not shown, test data

export function card(overrides: Partial<Card> & Pick<Card, "id" | "status">): Card {
  return {
    author: "firstmate",
    priority: 10,
    title: "Card", // i18n-exempt: not shown, test data
    meta: "firstmate",
    body: "",
    actions: [],
    createdAt: 0,
    ...overrides,
  };
}

/** A pasted or dropped picture, named by its id. */
export const picture = (id: string) => ({
  id,
  preview: `data:image/png;base64,${id}`,
  mimeType: "image/png" as const,
  data: id,
});

/**
 * This window as a view whose home's welcome did not list `message-picture-sets`, so a
 * message from it keeps the count of four pictures (docs/composer.md, "Paste and limits").
 */
export const viewOfOlderHome = {
  thisMac: {
    role: "view" as const,
    // i18n-exempt: a test's stand-in computer name, never drawn for a person
    name: "Studio",
    address: "studio.local",
    joinedAt: 1_000,
    contact: "in-reach" as const,
    readOnly: null,
    heardAt: 2_000,
    caughtUp: 0,
  },
};

/**
 * Puts the whole store back as it was created: every slice's state and actions. The look's
 * slice is made anew, since its saver holds the last saved look outside the store's state,
 * and unit files share a worker: a kept saver hands one file's look to the next. The link is
 * kept outside the store too, and one left lost would drop the next file's waiting presses.
 */
export function resetShell(): void {
  noteLink(null, { role: "home", left: null });
  useShellStore.setState(
    {
      ...useShellStore.getInitialState(),
      ...appearanceSlice(useShellStore.setState, useShellStore.getState),
    },
    true,
  );
}

/**
 * Sends each press as it is made, as a press the window draws nothing of goes, for a file whose
 * subject is the request and its answer; the wait for Undo is waitingPress.test.ts's. Until the
 * next `resetShell`.
 */
export function pressesGoAtOnce(): void {
  useShellStore.setState({ holdPress: () => false });
}

/** The change requests a stand-in answers, by the channel each one leaves on (src/preload/api.ts). */
const CHANGE_CHANNELS: Record<string, Record<string, InvokeChannel>> = {
  cards: {
    act: "inf:cards:act",
    minimize: "inf:cards:minimize",
    close: "inf:cards:close",
    noteDone: "inf:cards:note-done",
    seenUpdate: "inf:cards:seen-update",
    reply: "inf:cards:reply",
  },
  conversation: {
    send: "inf:converse",
    takeBack: "inf:conversation:take-back",
    interrupt: "inf:firstmate:interrupt",
    tryAgain: "inf:firstmate:try-again",
  },
  task: {
    run: "inf:task:run",
    pin: "inf:task:pin",
    tags: "inf:task:tags",
    steer: "inf:task:steer",
    interrupt: "inf:task:interrupt",
    closeDone: "inf:task:close-done",
    switchModel: "inf:task:switch-model",
  },
};

/** What the window API sends for a call, where that is not the call's own arguments. */
const REQUEST_OF: Partial<Record<InvokeChannel, (args: unknown[]) => unknown[]>> = {
  "inf:conversation:take-back": ([askId]) => [{ askId }],
  "inf:firstmate:interrupt": ([turnId]) => [{ turnId }],
  "inf:firstmate:try-again": ([askId]) => [{ askId }],
};

/**
 * A stand-in window API whose change requests leave through the app's own
 * change door, with this store following it as the window's does (`init`). Its fence
 * stands with no push left ahead of it, unless `infinitary` gives its own.
 */
export function throughDoor<T extends object>(infinitary: T) {
  const door = createChangeDoor();
  const follow = (listener: Parameters<typeof door.follow>[0]) => door.follow(listener);
  follow((event) => useShellStore.getState().followChange(event));
  const sending = Object.entries(infinitary).map(([group, calls]) => {
    const channels = CHANGE_CHANNELS[group];
    if (!channels) return [group, calls];
    const doors = Object.entries(calls).map(([name, answer]) => {
      const channel = channels[name];
      if (!channel || typeof answer !== "function") return [name, answer];
      const send = (...args: unknown[]) =>
        door.send(channel, REQUEST_OF[channel]?.(args) ?? args, async () => answer(...args));
      return [name, send];
    });
    return [group, Object.fromEntries(doors)];
  });
  const sent = Object.fromEntries(sending) as T;
  const app = { fence: async () => {}, ...(sent as { app?: object }).app };
  return { ...sent, app, changes: { follow } };
}

/** Lets every answer the store waits on, and what it does with each, run through. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
