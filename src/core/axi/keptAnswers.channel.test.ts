/**
 * Who reads a slow command's kept answer, on the real launcher, channel and command process
 * (docs/axi-commands/kept-until-printed.md); only the copy itself is a stand-in.
 *
 * Intent: INF-24539's words, "its crewmate can read how it ended", and INF-23003's, "an answer
 * leaves the queue only for a command still alive to print it": in a shell with no limit, such
 * as the Claude client's, a command behind a kept answer printed FAILED after its minute, and the
 * wait it left behind, or one whose shell had gone, then read that answer back to nobody.
 */
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { expect, it, vi } from "vitest";
import { BIN_DIR, channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { forkChildProcess } from "../sql/forkChildProcess";
import { AxiChannel, type TaskShell } from "./channel";

const fixture = channelFixture(bundleAxiProcess);
const COPIED = "copied: /handover/0123456789abcdef-clips.csv";

const run = (granted: TaskShell, args: string[]) =>
  shell(granted, args, {}, "infinitary-files-axi");

/** A copy that outlasted its command's minute, so its answer is kept for a later one. */
async function copyPutBy(spawner: HostChildSpawner = forkChildProcess(fixture.entry)) {
  const channel = await AxiChannel.open({
    spawner,
    binDir: BIN_DIR,
    version: "9.9.9-test",
    keysDir: join(scratchDir("infinitary-axi-put-by-"), "task-channel"),
  });
  fixture.channels.push(channel);
  const [copying, held] = [deferred<void>(), deferred<void>()];
  let copies = 0;
  const granted = channel.grant("task-a", {
    files: {
      computers: async () => ({ data: { computers: [] } }),
      list: async () => ({ data: {} }),
      copy: async () => {
        copies += 1;
        copying.resolve();
        await held.promise;
        return { data: { copied: "/handover/0123456789abcdef-clips.csv" } };
      },
    },
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const copy = run(granted, ["get", "home:~/Documents/clips.csv"]);
  await copying.promise;
  vi.advanceTimersToNextTimer();
  expect(decode((await copy).stdout)).toMatchObject({ running: "get" });
  return {
    granted,
    arrives: held.resolve,
    // Two timers once a command waits: its process's minute, and its wait, which must end
    // first. A wait with no end of its own leaves the minute alone to run out.
    oneWaits: () =>
      expect
        .poll(() => vi.getTimerCount(), { timeout: 10_000 })
        .toBe(2)
        .catch(() => {}),
    async readNext() {
      vi.useRealTimers();
      const next = await run(granted, []);
      expect(copies).toBe(1);
      return next.stdout;
    },
  };
}

/** One request to the channel, as the launcher's curl sends it. */
function post(port: number, headers: Record<string, string>) {
  const answer = deferred<string>();
  const request = httpRequest(
    { host: "127.0.0.1", port, method: "POST", path: "/run", headers },
    (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
      });
      response.on("end", () => answer.resolve(text));
    },
  );
  request.on("error", () => {});
  request.end("tool=infinitary-files-axi");
  return { request, answer: answer.promise };
}

/** A bare look from a shell the test can end. */
function look(granted: TaskShell) {
  const port = Number((granted.env.INFINITARY_AXI_ADDRESS as string).split(":")[1]);
  const key = readFileSync(granted.env.INFINITARY_AXI_KEY as string, "utf8").trim();
  const { request, answer } = post(port, {
    "x-infinitary-axi-key": key.split(": ")[1] as string,
  });
  return {
    answer,
    async shellGoes() {
      request.destroy();
      // The channel refuses this one, with no key, only after it saw that connection end.
      expect(await post(port, {}).answer).toContain("NO_CHANNEL");
    },
  };
}

it("leaves a kept answer for the next command when one waits behind it for its whole minute", async () => {
  const { granted, arrives, oneWaits, readNext } = await copyPutBy();
  const waiting = run(granted, []);
  await oneWaits();
  vi.advanceTimersToNextTimer();
  const waited = await waiting;
  arrives();
  expect({ waited: decode(waited.stdout), next: await readNext() }).toMatchObject({
    waited: { code: "BUSY" },
    next: expect.stringContaining(COPIED),
  });
});

it("leaves a kept answer for the next command when the shell of one waiting behind it goes", async () => {
  const { granted, arrives, oneWaits, readNext } = await copyPutBy();
  const waiting = look(granted);
  await oneWaits();
  await waiting.shellGoes();
  arrives();
  expect(await readNext()).toContain(COPIED);
});

// A command can have the answer and still end before it printed it.
it.each(["minute", "process", "shell"] as const)(
  "leaves a kept answer for the next command when the %s of one that has it ends before it prints",
  async (ends) => {
    const native = forkChildProcess(fixture.entry);
    const has = deferred<HostChildProcess>();
    let prints = true;
    const { granted, arrives, readNext } = await copyPutBy({
      spawn: () => {
        const child = native.spawn();
        return {
          ...child,
          postMessage: (message) => {
            if (prints || (message as { type: string }).type !== "result")
              child.postMessage(message);
            else has.resolve(child);
          },
        };
      },
    });
    arrives();
    prints = false;
    const reader = look(granted);
    const child = await has.promise;
    if (ends === "minute") vi.advanceTimersToNextTimer();
    else if (ends === "process") child.kill();
    else await reader.shellGoes();
    if (ends !== "shell") expect(await reader.answer).toContain("code: FAILED");
    prints = true;
    expect(await readNext()).toContain(COPIED);
  },
);
