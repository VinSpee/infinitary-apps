import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import type { DeviceSignIns } from "@shared/signIns";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunsOnControl } from "./RunsOn";

/** Projects -> Runs on names why a computer cannot take work now; one whose connection is being made says connecting (captain, INF-49). */
const mini: DeviceSignIns = {
  deviceId: "mini",
  name: "Mac mini",
  onThisMac: false,
  reach: "out-of-reach",
  signIns: null,
};
const repo = {
  id: "r",
  name: "website",
  kind: "project",
  origin: "https://example.com/website.git",
  runsOn: null,
} as unknown as RepoView;
const options = (computer: DeviceSignIns) =>
  renderToStaticMarkup(
    <RunsOnControl repo={repo} computers={[computer]} cloud={false} onChoose={() => {}} />,
  );

describe("Runs on's option for a computer not in reach", () => {
  it("says connecting while its connection is being made, out of reach otherwise", () => {
    expect(options({ ...mini, reach: "connecting" })).toContain("Mac mini\u2003connecting");
    expect(options(mini)).toContain("Mac mini\u2003out of reach");
  });
});

/**
 * INF-24121's approved plan: Runs on "takes Cloud sandbox as one more place",
 * also where no second computer is on the list. Automatic picks among
 * computers, and sends work to a sandbox a direction names, so it is offered
 * with another computer or with an account.
 */
describe("Runs on's list", () => {
  const list = (
    runsOn: string | null,
    computers: DeviceSignIns[],
    cloud: boolean,
    connected: boolean,
  ) =>
    [
      ...renderToStaticMarkup(
        <RunsOnControl
          repo={{ ...repo, runsOn }}
          computers={computers}
          cloud={cloud}
          connected={connected}
          onChoose={() => {}}
        />,
      ).matchAll(/<option value="([^"]*)"/g),
    ].map((match) => match[1]);

  it.each([
    ["one computer and an account", null, [], true, true, [AUTOMATIC_COMPUTER, "", "cloud"]],
    ["one computer and no account yet", null, [], true, false, ["", "cloud"]],
    [
      "two computers and an account",
      null,
      [mini],
      true,
      true,
      [AUTOMATIC_COMPUTER, "", "mini", "cloud"],
    ],
    ["two computers and no account", null, [mini], false, false, [AUTOMATIC_COMPUTER, "", "mini"]],
    ["the cloud chosen and its account gone", "cloud", [], false, false, ["", "cloud"]],
    [
      "Automatic kept with one computer left",
      AUTOMATIC_COMPUTER,
      [],
      false,
      false,
      [AUTOMATIC_COMPUTER, ""],
    ],
  ])("with %s", (_, runsOn, computers, cloud, connected, places) => {
    expect(list(runsOn, computers, cloud, connected)).toEqual(places);
  });
});
