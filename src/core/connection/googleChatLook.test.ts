import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { CONTRACT_CHANGES } from "./contractChanges";
import { unreadLook } from "./viewHello";

/**
 * Issue #1071 adds Google Chat to the Google row. A window or phone from
 * before it reads the row's client strictly, so one unknown field or service
 * name would cost it the whole integrations view (`google-chat.md`).
 * Data: the Google row of a sign-in without Chat, of one with a service
 * besides Chat switched off, and of one with Chat's alone, as a home sends them.
 */
const link = "https://console.cloud.google.com/flows/enableapi";
const row = (client: object) => ({
  integrations: [{ id: "google", kind: "google", name: "Google", health: "ok", client }],
});
const seen = (view: object, changes: readonly string[]) =>
  lookFor(
    "inf:integrations:list",
    view,
    unreadLook({ protocolVersion: PROTOCOL_VERSION, changes: [...changes] }),
  );
const older = CONTRACT_CHANGES.names.filter((name) => name !== "google-chat");

it("sends an older view the Google row with no word of Chat", () => {
  expect(seen(row({ kept: true, withoutChat: true }), older)).toEqual(row({ kept: true }));
  const mcp = { refused: "service", services: ["calendar"], off: ["calendar", "chat"], link };
  expect(seen(row({ kept: true, mcp }), older)).toEqual(
    row({ kept: true, mcp: { ...mcp, off: ["calendar"] } }),
  );
});

it("sends an older view no refusal when Chat's server alone is off, and keeps one of the client", () => {
  const chatOff = { refused: "service", off: ["chat"], link };
  expect(seen(row({ kept: true, mcp: chatOff }), older)).toEqual(row({ kept: true }));
  const agent = row({ kept: true, mcp: { refused: "agent", link } });
  expect(seen(agent, older)).toEqual(agent);
});

it("sends a view that lists the change all of it", () => {
  const view = row({
    kept: true,
    withoutChat: true,
    mcp: { refused: "service", off: ["chat"], link },
  });
  expect(seen(view, CONTRACT_CHANGES.names)).toEqual(view);
});
