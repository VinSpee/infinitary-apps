import type { HostPageEvents } from "@core/host";
import { describe, expect, it } from "vitest";
import { AskGrants, type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * A pick from a page's own list (docs/task-browser.md, "A list's option").
 * The script that reads the list runs in the page's world, where a page, or a
 * frame from another site on it, may replace what the script calls, so the
 * page's words never name a node for the host to press. The answers below are
 * the protocol's own shapes for `Runtime.callFunctionOn`.
 */
async function choose(answer: unknown) {
  const sent: string[] = [];
  const page: ProtocolPage = {
    sendTo: async <T>(method: string, params: Record<string, unknown> = {}) => {
      sent.push(method);
      if (method === "DOM.resolveNode") return { object: { objectId: "list" } } as T;
      if (method === "Runtime.callFunctionOn") return answer as T;
      return { node: { backendNodeId: params.objectId === "option" ? 41 : 12 } } as T;
    },
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://schedule.example/",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
  };
  const commands = protocolCommands(page, protocolState(page, { width: 800, height: 600 }));
  return { chosen: await commands.choose(12, "17"), sent };
}

const words = (value: string) => ({ result: { type: "string", value } });

describe("a list's answer from the page", () => {
  it("presses only the element the script returns", async () => {
    const { chosen } = await choose({
      result: { type: "object", subtype: "node", objectId: "option" },
    });
    expect(chosen).toEqual({ kind: "option", target: 41 });
  });

  it.each([
    ["words naming a node", words('{"kind":"option","target":7}')],
    ["words that are no answer", words("17")],
    ["words that are not JSON", words("chosen")],
    ["options that are not words", words('{"kind":"no-match","options":[{}]}')],
    [
      "a script the page made throw",
      {
        result: { type: "object", subtype: "error", objectId: "thrown" },
        exceptionDetails: { exceptionId: 1, text: "Uncaught", lineNumber: 0, columnNumber: 0 },
      },
    ],
  ])("picks nothing from %s", async (_, answer) => {
    const { chosen, sent } = await choose(answer);
    expect(chosen).toEqual({ kind: "not-a-list" });
    expect(sent).not.toContain("DOM.describeNode");
  });
});
