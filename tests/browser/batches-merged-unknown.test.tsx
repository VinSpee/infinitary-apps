import type { PanelBatchRepo, PanelProps } from "@infinitary/contracts";
import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import BatchesPanel from "../../resources/runbooks/batches/panel/panel";
import { BatchHoldPanel } from "../../src/renderer/src/settings/BatchHoldPanel";
import { fakeBridge } from "./bridge";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts).
vi.mock("../../resources/runbooks/batches/panel/panel.css", () => ({ default: "" }));

/**
 * Outside issue #2971's hold, a batch merged at a version the app does not know, explains Try
 * again in its own sentence: its changes go back in line for a new pull request. The general line
 * under the button says the batch is combined again, which is untrue there, and the independent
 * review asked for one explanation per button. Every other hold keeps the general line.
 */
const HEAD = "b".repeat(40);
const AT = Date.UTC(2026, 11, 30, 17);
const hold = (mergedUnknown: boolean) => ({
  reason: "merge-way" as const,
  at: AT,
  checks: [],
  detail: "Commits must have verified signatures.",
  ...(mergedUnknown ? { mergedUnknown: true as const } : {}),
});
const url = "https://github.com/o/meterlab/pull/31";

let mounted: { host: HTMLElement; root: Root } | null = null;
afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = null;
});

function page(): { host: HTMLElement; root: Root } {
  const host = document.createElement("div");
  document.body.append(host);
  mounted = { host, root: createRoot(host) };
  return mounted;
}

const CASES = [
  { name: "a merge the host refused", unknown: false, lines: 1 },
  { name: "a merge at a version nobody can name", unknown: true, lines: 0 },
];

test.each(CASES)(
  "the Batches panel draws the general Try again line $lines times on $name",
  ({ unknown, lines }) => {
    const { host, root } = page();
    const repo = {
      repoId: "repo-1",
      name: "meterlab",
      projectId: null,
      place: "GitHub",
      gap: 180,
      nextBatchAt: null,
      paused: null,
      line: [],
      open: {
        number: 31,
        url,
        head: HEAD,
        since: AT,
        members: [{ taskId: "task-parser", key: "MTR-12", title: "Change parser" }],
        hold: hold(unknown),
        queued: false,
        stale: false,
        fixKeys: [],
        checks: null,
        repair: null,
        awaitsFix: false,
        passed: false,
        fixJoins: false,
        checkingFix: null,
      },
      leftOut: [],
      finished: [],
    } as unknown as PanelBatchRepo;
    let send: ((value: { repos: PanelBatchRepo[] }) => void) | undefined;
    const props = {
      id: "batches",
      reads: {
        subscribe: (name: string, ...rest: unknown[]) => {
          if (name === "batches.list")
            send = rest.find((each) => typeof each === "function") as typeof send;
          return () => {};
        },
      },
      rail: {
        collapsed: false,
        kept: null,
        keep: async () => {},
        show: () => {},
        summarize: () => {},
      },
      asks: { subscribe: () => () => {}, onFocus: () => () => {} },
      point: { openTask: async () => true, showCard: async () => true, peekTask: () => {} },
      cards: { emit: async () => "" },
      view: { focusedProjectId: null, openTaskIds: [], shownTaskId: null },
      settings: { change: async () => ({ ok: true }) },
    } as unknown as PanelProps;
    flushSync(() => root.render(<BatchesPanel {...props} />));
    flushSync(() => send?.({ repos: [repo] }));
    expect(host.querySelectorAll('[data-batches-control="try-again"]')).toHaveLength(1);
    expect(host.querySelectorAll("[data-batches-try-again-effect]")).toHaveLength(lines);
  },
);

test.each(CASES)(
  "Settings draws the general Try again line $lines times on $name",
  ({ unknown, lines }) => {
    Object.defineProperty(window, "infinitary", { configurable: true, value: fakeBridge({}).api });
    const { host, root } = page();
    const batch = {
      branch: "infinitary-batch/3fa9c1d2",
      base: "0".repeat(40),
      head: HEAD,
      since: AT,
      number: 31,
      url,
      members: [],
      hold: { ...hold(unknown), head: HEAD },
    } as unknown as ComponentProps<typeof BatchHoldPanel>["batch"];
    flushSync(() =>
      root.render(<BatchHoldPanel repo={{ id: "repo-1", host: null }} batch={batch} fixes={[]} />),
    );
    expect(host.textContent).toContain("Try again");
    expect(host.querySelectorAll("[data-batch-hold-try-again-effect]")).toHaveLength(lines);
  },
);
