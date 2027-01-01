import { once } from "node:events";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { CONNECTION_CLOSE, CONNECTION_MAX_FRAME_BYTES } from "@shared/connection";
import type { DeviceGrant } from "@shared/devices";
import { describe, expect, it, onTestFinished } from "vitest";
import { type PerMessageDeflateOptions, WebSocket, WebSocketServer } from "ws";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { denseText } from "../../../tests/helpers/denseText";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { dialHome, homeSocketUrl, pinnedSocket } from "../devices/dial";
import { DEVICE_PACING } from "../devices/homeLink";
import { createKeyIdentity } from "../devices/identity";
import { FRAME_PARTS } from "./frameParts";
import { dialLocalDoor } from "./localDoor";
import { MESSAGE_COMPRESSION, sizeOnWire } from "./messageCompression";
import { Outbox } from "./outbox";

/**
 * Compressed messages between computers. Intent: INF-24860's goal. Messages
 * cross compressed when both sides can and as before when one cannot, arrive
 * whole and in order, keep the size limit once unpacked, and keep nothing
 * from one message to the next.
 */

/** A device dialing as `dialHome` does, with its own say on compression. */
async function dialing(
  grant: DeviceGrant,
  perMessageDeflate: boolean | PerMessageDeflateOptions,
): Promise<WebSocket> {
  const socket = await pinnedSocket({ address: grant.at }, grant.homeKey, grant);
  return new WebSocket(homeSocketUrl(grant.at, "/connection"), {
    createConnection: () => socket,
    perMessageDeflate,
  });
}

/** A device from before compression, which offers none. */
const olderDevice = (grant: DeviceGrant) => dialing(grant, false);

/** The other end of a dial: a home's TLS and WebSocket alone, with or without compression. */
async function bareHome(compresses: boolean) {
  const identity = createKeyIdentity("Harbour");
  const server = createServer({ key: identity.key, cert: identity.cert });
  const sockets = new WebSocketServer({
    server,
    perMessageDeflate: compresses ? MESSAGE_COMPRESSION : false,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    for (const one of sockets.clients) one.terminate();
    sockets.close();
    server.close();
  });
  const device = createKeyIdentity("Device");
  const grant: DeviceGrant = {
    at: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    homeKey: identity.pin,
    deviceId: "harbour-view",
    kind: "view",
    key: device.key,
    cert: device.cert,
  };
  const joined = once(sockets, "connection").then(([ws]) => ws as WebSocket);
  return { grant, joined };
}

describe("what the two sides agree", () => {
  it("compresses for a device that offers it, keeping nothing between messages on either side", async () => {
    const at = await home();
    const socket = await dialHome(await at.join());
    await once(socket, "open");
    expect(socket.extensions).toBe("permessage-deflate");
    socket.terminate();

    // An iPhone and an Android phone offer the bare extension, naming no limits of their own.
    const phone = await dialing(await at.join("view", "Phone"), {});
    let agreed = "";
    phone.once("upgrade", (response) => {
      agreed = String(response.headers["sec-websocket-extensions"]);
    });
    await once(phone, "open");
    expect(agreed.split(/;\s*/).sort()).toEqual([
      "client_no_context_takeover",
      "permessage-deflate",
      "server_no_context_takeover",
    ]);
    phone.terminate();
  });

  // The goal: "it limits what message sizes can reveal".
  it("sends a message at the same length however many times it went before, both ways", async () => {
    const far = await bareHome(true);
    const near = await dialHome(far.grant);
    let wire: { bytesRead: number; bytesWritten: number } | undefined;
    near.once("upgrade", (response) => {
      wire = response.socket;
    });
    const [other] = await Promise.all([far.joined, once(near, "open")]);
    const text = denseText(8 * 1024);
    const crossed = async (from: WebSocket, to: WebSocket, count: "bytesRead" | "bytesWritten") => {
      const before = wire?.[count] ?? 0;
      from.send(text);
      await once(to, "message");
      return (wire?.[count] ?? 0) - before;
    };
    for (const [from, to, count] of [
      [near, other, "bytesWritten"],
      [other, near, "bytesRead"],
    ] as const) {
      const first = await crossed(from, to, count);
      expect(first).toBeGreaterThan(6 * 1024);
      expect(first).toBeLessThan(8 * 1024);
      expect(await crossed(from, to, count)).toBe(first);
      expect(await crossed(from, to, count)).toBe(first);
    }
  });

  // INF-24860: without it, a click behind the first lists at 36 KB/s waited about 310 ms, against 200 ms uncompressed.
  it("times the empty link once before any message, only when it compresses", async () => {
    const at = await home();
    for (const [dial, pings] of [
      [dialHome, 1],
      [olderDevice, 0],
    ] as const) {
      const socket = await dial(await at.join());
      let heard = 0;
      socket.on("ping", () => heard++);
      await once(socket, "open");
      socket.send("no hello");
      expect((await once(socket, "close"))[0]).toBe(CONNECTION_CLOSE.protocol);
      expect(heard).toBe(pings);
    }
  });

  it("stays uncompressed with an older version on either side, and through the local door", async () => {
    const door = `${scratchDir("infinitary-local-door-")}/local-door`;
    const at = await home({ localDoor: door });
    await at.connection.settled();
    const uncompressed = await bareHome(false);
    const older = await at.join();
    for (const dial of [
      () => olderDevice(older),
      () => dialHome(uncompressed.grant),
      () => dialLocalDoor(door),
    ]) {
      const socket = await dial();
      await once(socket, "open");
      expect(socket.extensions).toBe("");
      socket.terminate();
    }
  });
});

describe("messages of every length and content", () => {
  const SEED = 24860;
  const RUNS = Number(process.env.COMPRESSION_RUNS ?? 6);
  const MESSAGES = 14;
  /**
   * Every length for 150 bytes, sent on each connection: a message carries its text in up to 100 bytes of its own, and
   * alone from a bare home, so whole messages fall just below, at and just above the compression threshold.
   */
  const ACROSS_THRESHOLD = Array.from({ length: 150 }, (_, n) => denseText(880 + n));
  /** Around a piece each way, a phone's part and well past them. */
  const EDGES = [0, 1, 4_095, 4_096, 4_097, 16_384, 16_385, 70_000, 260_000];
  const WORDS = ["tide ", "€", "😀", "é", "\n", '"', "\\", "\u0001", "</p><p>", "mooring "];

  function text(next: () => number): string {
    const length = Math.max(0, pickFrom(next, EDGES) + Math.floor(next() * 3) - 1);
    const kind = Math.floor(next() * 3);
    if (kind === 0) return denseText(length, String(next()));
    if (kind === 1) return pickFrom(next, WORDS).repeat(Math.min(length, 60_000));
    let made = "";
    const of = Math.min(length, 20_000);
    while (made.length < of) made += pickFrom(next, WORDS);
    return made;
  }

  // Rule: every message is read back exactly as sent and in the order sent, whatever its length or
  // content, whether both sides, one or neither compresses.
  it.each([
    { sides: "both", near: "new", far: "new" },
    { sides: "only the home", near: "older", far: "new" },
    { sides: "only the device", near: "new", far: "older" },
  ])(
    "arrive whole and in order both ways when $sides can compress",
    async ({ near, far }) => {
      const next = seededRandom(SEED);
      for (let run = 0; run < RUNS; run++) {
        const up = [...ACROSS_THRESHOLD, ...Array.from({ length: MESSAGES }, () => text(next))];
        const down = [...ACROSS_THRESHOLD, ...Array.from({ length: MESSAGES }, () => text(next))];
        const why = `seed ${SEED}, run ${run}`;
        if (far === "older") {
          const end = await bareHome(false);
          const socket = await dialHome(end.grant);
          const [other] = await Promise.all([end.joined, once(socket, "open")]);
          const read = (from: WebSocket) => {
            const texts: string[] = [];
            from.on("message", (raw) => texts.push(String(raw)));
            return texts;
          };
          const [heardUp, heardDown] = [read(other), read(socket)];
          const out = new Outbox(socket, DEVICE_PACING);
          for (const one of up) out.send(one);
          for (const one of down) other.send(one);
          await expect.poll(() => heardUp.length + heardDown.length).toBe(up.length + down.length);
          expect(
            heardUp.every((one, n) => one === up[n]),
            why,
          ).toBe(true);
          expect(
            heardDown.every((one, n) => one === down[n]),
            why,
          ).toBe(true);
          socket.terminate();
          continue;
        }
        const at = await home();
        let socket: WebSocket | undefined;
        const grant = await at.join();
        const device = await connectClient(grant, {
          // In parts on one run, as fragments of one message on the next.
          ...(run % 2 ? { protocolVersion: "14.0.0" } : { changes: [FRAME_PARTS] }),
          open: async () => {
            socket = near === "new" ? await dialHome(grant) : await olderDevice(grant);
            return socket;
          },
        });
        expect(socket?.extensions).toBe(near === "new" ? "permessage-deflate" : "");
        const out = new Outbox(socket as WebSocket, DEVICE_PACING);
        for (const [n, one] of up.entries())
          out.send(
            JSON.stringify({
              t: "invoke",
              id: 1_000 + n,
              channel: "inf:app:healthcheck",
              args: [one],
            }),
          );
        for (const one of down) at.events.emit("inf:event", { type: "firstmate_reply", text: one });
        const heardUp = () =>
          at.asked
            .filter(({ channel }) => channel === "inf:app:healthcheck")
            .map(({ args }) => (args as string[])[0]);
        const heardDown = () =>
          device.pushes
            .filter(({ channel }) => channel === "inf:event")
            .map(({ payload }) => (payload as { text: string }).text);
        await expect
          .poll(() => heardUp().length + heardDown().length, { timeout: 10_000 })
          .toBe(up.length + down.length);
        expect(
          heardUp().every((one, n) => one === up[n]),
          why,
        ).toBe(true);
        expect(
          heardDown().every((one, n) => one === down[n]),
          why,
        ).toBe(true);
        await device.close();
      }
    },
    60_000,
  );
});

describe("the size limit, on a message once it is unpacked", () => {
  const LIMIT = CONNECTION_MAX_FRAME_BYTES;
  /** Packs to well under a hundredth of its length, so only what it unpacks to can pass the limit. */
  const whole = (bytes: number) => (from: WebSocket) => from.send("a".repeat(bytes));
  const inTwo = (bytes: number) => (from: WebSocket) => {
    from.send("a".repeat(bytes / 2), { fin: false });
    from.send("a".repeat(bytes / 2), { fin: true });
  };

  it.each([
    { how: "whole", send: whole },
    { how: "in fragments", send: inTwo },
  ])(
    "holds at both ends for one sent $how",
    async ({ send }) => {
      const at = await home();
      // Read whole, one at the limit is only no hello.
      for (const [bytes, code] of [
        [LIMIT, CONNECTION_CLOSE.protocol],
        [LIMIT + 2, 1009],
      ] as const) {
        const device = await dialHome(await at.join());
        device.on("error", () => {});
        await once(device, "open");
        send(bytes)(device);
        expect((await once(device, "close"))[0]).toBe(code);
      }

      const far = await bareHome(true);
      const near = await dialHome(far.grant);
      near.on("error", () => {});
      const [other] = await Promise.all([far.joined, once(near, "open")]);
      send(LIMIT)(other);
      const [atTheLimit] = await once(near, "message");
      expect((atTheLimit as Buffer).length).toBe(LIMIT);
      send(LIMIT + 2)(other);
      expect((await once(other, "close"))[0]).toBe(1009);
    },
    60_000,
  );
});

// Pacing counts what a piece takes on the link before the socket has packed it.
describe("how long a piece is judged to be on the link", () => {
  it("is close to what the socket sends, for text, pictures and a mix, and never more than the piece", () => {
    const line = (n: number) => `<li>Berth ${n * 7919} is free until the ${n}th ferry.</li>`;
    const list = Array.from({ length: 6_000 }, (_, n) => line(n)).join("");
    const picture = denseText(250_000);
    for (const [piece, least, most] of [
      ["Tide", 4, 4],
      ["a".repeat(1_023), 1_023, 1_023],
      [picture, 180_000, 200_000],
      [list, list.length * 0.1, list.length * 0.45],
      [list + picture, 190_000, 330_000],
      // A card's text repeats itself further apart than samples of it would show.
      [denseText(4_000).repeat(4), 3_000, 3_500],
    ] as const) {
      const judged = sizeOnWire(Buffer.from(piece));
      expect(judged).toBeGreaterThanOrEqual(least);
      expect(judged).toBeLessThanOrEqual(most);
    }
  });
});
