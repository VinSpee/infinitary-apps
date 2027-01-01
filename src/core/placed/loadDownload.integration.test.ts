import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { readLoadJournal } from "../../../tests/helpers/loadJournal";
import { AXI_BIN, startLoadRun } from "../../../tests/helpers/loadWrapperAnswers";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel } from "../axi/channel";
import { forkChildProcess } from "../sql/forkChildProcess";
import { LoadLine } from "./loadLine";

vi.setConfig({ testTimeout: 60_000 });

// A download that gives way (docs/paced-downloads.md): `run --download` starts its program
// through this computer's relay. Fixture: the real wrapper, task channel, command process and
// line, whose only room a running run holds; a stand-in relay that says how it was started, since
// the Go tests beside the real one (tailscale-helper/pace) prove what it carries.
// Failure: a download alone that joins the line, waits or changes another run's place; one that
// also declares needs and skips its wait; or one that does not start where no relay can.

const reading: ResourceObservation = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 250,
  cpu: { logicalCpus: 10, idleFraction: 0 },
  memory: {
    totalBytes: 25_165_824 * 1024,
    freeBytes: 356_672 * 1024,
    purgeableBytes: 335_184 * 1024,
    fileBackedBytes: 6_852_624 * 1024,
  },
};
// The one reading stays fresh however slowly the real processes start.
const stillClock = () => 0;
const LAUNCHER = join(AXI_BIN, "infinitary-load-axi");
const TASK = "INF-24998";
let entry: string;
const stops: (() => unknown)[] = [];
beforeAll(async () => {
  entry = await bundleAxiProcess();
}, 60_000);
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const RELAY = `#!/bin/sh
[ "$1" = pace ] && [ "$3" = -- ] || exit 90
folder=$2; shift 3
INFINITARY_DOWNLOAD_PACED=1 HEARS=$(ls "$folder" | tr '\\n' ' ') exec "$@"
`;

async function setup(relay: "works" | "missing" | "broken", settings?: object) {
  const dir = scratchDir("infinitary-load-download-");
  mkdirSync(join(dir, ".git"));
  if (settings) {
    mkdirSync(join(dir, ".infinitary"));
    writeFileSync(join(dir, ".infinitary", "settings.json"), JSON.stringify(settings));
  }
  // A space, as in the folder a Mac installs the app's own data in.
  mkdirSync(join(dir, "a helper"));
  const program = join(dir, "a helper", "relay");
  writeFileSync(program, relay === "broken" ? "\0\0\0\0" : RELAY);
  chmodSync(program, 0o755);
  const line = new LoadLine({
    stateFile: join(dir, "load.json"),
    now: stillClock,
    wallClock: stillClock,
    downloads: { relay: () => (relay === "missing" ? null : program), away: () => true },
  });
  stops.push(() => line.dispose());
  line.observe(reading, null);
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(entry),
    binDir: AXI_BIN,
    version: "9.9.9-test",
    keysDir: join(dir, "keys"),
  });
  stops.push(() => channel.close());
  const shell = channel.grant(TASK, { load: line.forTask(TASK) });
  return {
    dir,
    line,
    start: (argv: string[]) => startLoadRun(LAUNCHER, argv, shell.env, dir),
    journal: () => readLoadJournal(dir),
  };
}

const SAYS = [
  "/bin/sh",
  "-c",
  'echo "paced=$INFINITARY_DOWNLOAD_PACED hold=$INFINITARY_LOAD_HOLD $HEARS$1"; exit 6',
  "sh",
  "a b",
];

/** Every order of every choice of the three flags, each named once. */
function flagOrders(): string[][][] {
  const flags = [["--download"], ["--processors", "9"], ["--memory-mib", "20000"]];
  const orders: string[][][] = [[]];
  const add = (order: string[][]) => {
    for (const flag of flags) {
      if (order.includes(flag)) continue;
      orders.push([...order, flag]);
      add([...order, flag]);
    }
  };
  add([]);
  return orders;
}

describe("a download that gives way", () => {
  it("takes no place in a full line, in every order of the flags, and waits only with declared needs", async () => {
    const f = await setup("works");
    // One run holds the line's only room and another waits behind it.
    const holder = f.start([
      "run",
      "--processors",
      "10",
      "--memory-mib",
      "20000",
      "--",
      "/bin/sh",
      "-c",
      "echo up; exec sleep 300",
    ]);
    await vi.waitFor(() => expect(holder.output()).toBe("up\n"), { timeout: 30_000 });
    f.start(["run", "--processors", "9", "--memory-mib", "20000", "--", "true"]);
    const runs = () => f.line.snapshot().runs.map(({ id, state, ahead }) => ({ id, state, ahead }));
    await vi.waitFor(() => expect(runs()).toHaveLength(2), { timeout: 30_000 });
    const before = runs();

    const orders = flagOrders();
    expect(orders).toHaveLength(16);
    await Promise.all(
      orders.map(async (order) => {
        const has = (flag: string) => order.some(([name]) => name === flag);
        const needs = Number(has("--processors")) + Number(has("--memory-mib"));
        const alone = has("--download") && needs === 0;
        if (needs === 2) return;
        const run = f.start(["run", ...order.flat(), "--", ...SAYS]);
        const code = await run.ended;
        const said = order.flat().join(" ");
        expect([said, code]).toEqual([said, alone ? 6 : 2]);
        expect([said, run.output()]).toEqual([
          said,
          alone ? "paced=1 hold= asking presence a b\n" : "",
        ]);
        if (alone) expect(run.errors()).toBe("");
      }),
    );
    expect(runs()).toEqual(before);
    expect(new Set((await f.journal()).map(({ hold }) => hold)).size).toBe(2);

    // With its needs declared it waits as any run does, download or not.
    const declared = orders.filter(
      (order) => order.flat().includes("9") && order.flat().includes("20000"),
    );
    expect(declared).toHaveLength(8);
    const waiting = declared.map((order) => f.start(["run", ...order.flat(), "--", ...SAYS]));
    for (const run of waiting)
      await vi.waitFor(() => expect(run.errors()).toContain("state: waiting"), { timeout: 30_000 });
    expect(waiting.map((run) => run.output())).toEqual(declared.map(() => ""));
    expect(runs()).toHaveLength(2 + declared.length);
  });

  it("starts through the relay once its declared needs have room, under its hold", async () => {
    const f = await setup("works");
    const run = f.start([
      "run",
      "--processors",
      "1",
      "--download",
      "--memory-mib",
      "64",
      "--",
      ...SAYS,
    ]);
    expect(await run.ended).toBe(6);
    expect(run.output()).toMatch(/^paced=1 hold=\S+ asking presence a b\n$/);
    expect(run.errors()).toContain("64 MiB declared");
    expect((await f.journal()).map(({ event }) => event)).toContain("admit");
  });

  it("starts one relay for a download inside a download, and one for a command its project lists", async () => {
    const f = await setup("works", { ownPlaceCommands: ["/bin/sh -c"] });
    const inner = [LAUNCHER, "run", "--download", "--", ...SAYS];
    const nested = f.start(["run", "--download", "--", ...inner]);
    expect(await nested.ended).toBe(6);
    expect(nested.output()).toBe("paced=1 hold= asking presence a b\n");
    const listed = f.start([
      "run",
      "--download",
      "--processors",
      "1",
      "--memory-mib",
      "64",
      "--",
      ...SAYS,
    ]);
    expect(await listed.ended).toBe(6);
    expect(listed.output()).toBe("paced=1 hold= asking presence a b\n");
    expect(await f.journal()).toEqual([]);
  });

  it.each(["missing", "broken"] as const)(
    "runs as it would have with a relay that is %s, and says so",
    async (relay) => {
      const f = await setup(relay);
      const run = f.start(["run", "--download", "--", ...SAYS]);
      expect(await run.ended).toBe(6);
      expect(run.output()).toBe("paced= hold= a b\n");
      expect(run.errors()).toContain("state: this download runs at full speed");
    },
  );

  it("lists a declared download by its own program", async () => {
    const f = await setup("works");
    const run = f.start([
      "run",
      "--download",
      "--processors",
      "1",
      "--memory-mib",
      "64",
      "--",
      "/bin/sh",
      "-c",
      "echo up; exec sleep 300",
    ]);
    await vi.waitFor(() => expect(run.output()).toBe("up\n"), { timeout: 30_000 });
    const list = f.start([]);
    expect(await list.ended).toBe(0);
    expect(list.output()).toContain('command: "/bin/sh -c echo up; exec sleep 300"');
  });
});

it("keeps the relay's folder beside the line's own files", async () => {
  const f = await setup("works");
  await f.start(["run", "--download", "--", "true"]).ended;
  expect(readFileSync(join(f.dir, "downloads", "presence"), "utf8")).toMatch(/^away \d+\n$/);
  expect(existsSync(join(f.dir, "downloads", "asking"))).toBe(true);
});
