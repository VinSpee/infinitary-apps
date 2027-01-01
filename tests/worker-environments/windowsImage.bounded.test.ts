import { buffer } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import { flatten, type Layer } from "../../worker-environments/drivers/windows/layers.ts";
import {
  ARCHIVE_END,
  contentPadding,
  type Entry,
  entryHeader,
  ownEntry,
  readTar,
} from "../../worker-environments/drivers/windows/tar.ts";
import { mulberry32, pick } from "../helpers/generatedCalls";

// Formal verification (property test), intent: INF-18979's goal - "add WSL and Hyper-V drivers, so a
// project on a Windows PC can run a task in a Linux environment". Neither runs an image by itself, so
// the driver lays an image's layers over each other.
// Rule: laying an image's layers gives the folder the image specification describes: each layer in turn
// removes what its `.wh.` names and opaque marks say of the layers below it, then adds its own entries.
// The expected folder comes from the slow way the specification words it: a flat list of paths, changed
// one layer at a time. Property, not bounded, since names and orders combine without end. Seed 18979,
// 1,500 images of one to four layers; each varies the entries' order, kinds, depths and marks over a
// few names, so that they collide.
// Not reached: hard links and symlinks inside the generated layers, which have cases of their own below,
// and an image that breaks the specification.

type Laid = Map<string, string>;

function archive(entries: readonly { entry: Entry; text?: string }[]): Layer {
  const bytes = entries.flatMap(({ entry, text = "" }) => {
    const content = Buffer.from(text, "latin1");
    return [
      entryHeader({ ...entry, size: content.length }),
      content,
      contentPadding(content.length),
    ];
  });
  const whole = Buffer.concat([...bytes, ARCHIVE_END]);
  return async function* () {
    // Cut where no block ends, as a network cuts it.
    for (let at = 0; at < whole.length; at += 700) yield whole.subarray(at, at + 700);
  };
}

async function laid(layers: readonly Layer[]): Promise<Laid> {
  const found: Laid = new Map();
  for await (const { entry, content } of readTar(whole(flatten(layers)))) {
    const text = (await buffer(content)).toString("latin1");
    const path = entry.path.replace(/^\.\//, "").replace(/\/$/, "");
    if (!path) continue;
    expect(found.has(path), `${path} comes twice`).toBe(false);
    if (path.includes("/")) {
      const above = path.slice(0, path.lastIndexOf("/"));
      expect(found.get(above), `${path} before its folder`).toBe("folder");
    }
    found.set(path, entry.type === "folder" ? "folder" : `${entry.type} ${entry.target}${text}`);
  }
  return found;
}

async function* whole(parts: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  yield* parts;
  yield ARCHIVE_END;
}

type Own = { path: string; kind: "folder" | "file" | "gone" | "opaque"; text?: string };

const isMark = (kind: Own["kind"]) => kind === "gone" || kind === "opaque";

/** The specification's own wording, over a flat list of paths. */
function slowly(layers: readonly Own[][]): Laid {
  const found: Laid = new Map();
  const below = (path: string) => [...found.keys()].filter((one) => one.startsWith(`${path}/`));
  for (const layer of layers) {
    for (const { path, kind } of layer) {
      if (kind === "gone") for (const one of [path, ...below(path)]) found.delete(one);
      if (kind === "opaque") for (const one of below(path)) found.delete(one);
    }
    for (const { path, kind, text } of layer) {
      // A mark is itself a file of the folder it speaks for, so that folder is there.
      const parts = path.split("/");
      for (let depth = 1; depth < parts.length; depth++)
        found.set(parts.slice(0, depth).join("/"), "folder");
      if (kind === "gone") continue;
      if (kind === "file") {
        for (const one of below(path)) found.delete(one);
        found.set(path, `file ${text}`);
      } else found.set(path, "folder");
    }
  }
  return found;
}

/**
 * One layer over what is below it: no path twice, nothing in one it has as a
 * file, no mark inside what another one empties, and a folder that takes a file's place before what is in it, as an
 * archive of a real folder is.
 */
function layerFrom(rng: () => number, at: number, below: Laid): Own[] {
  const own = new Map<string, Own>();
  for (let turn = 0; turn < 1 + Math.floor(rng() * 6); turn++) {
    const names = Array.from({ length: 1 + Math.floor(rng() * 3) }, () => pick(rng, ["a", "b"]));
    const path = names.join("/");
    const kind = pick(rng, ["folder", "file", "file", "gone", "opaque"] as const);
    const clashes = [...own.values()].some(
      (one) =>
        one.path === path ||
        (kind === "file" && one.path.startsWith(`${path}/`)) ||
        (one.kind === "file" && path.startsWith(`${one.path}/`)) ||
        (isMark(kind) &&
          isMark(one.kind) &&
          (`${one.path}/`.startsWith(`${path}/`) || path.startsWith(`${one.path}/`))),
    );
    if (!clashes) own.set(path, { path, kind, ...(kind === "file" && { text: `${at}.${turn}` }) });
  }
  const replaced = new Set<string>();
  for (const { path, kind } of own.values()) {
    const names = path.split("/");
    for (let depth = 1; depth < names.length + (kind === "opaque" ? 1 : 0); depth++) {
      const above = names.slice(0, depth).join("/");
      if (below.get(above)?.startsWith("file")) replaced.add(above);
    }
  }
  const folders = [...replaced].sort().map((path): Own => ({ path, kind: "folder" }));
  return [...folders, ...own.values()];
}

const entryOf = ({ path, kind, text }: Own): { entry: Entry; text?: string } => {
  if (kind === "folder") return { entry: ownEntry(`${path}/`, { type: "folder" }) };
  if (kind === "opaque") return { entry: ownEntry(`${path}/.wh..wh..opq`) };
  if (kind === "gone") return { entry: ownEntry(path.replace(/([^/]+)$/, ".wh.$1")) };
  return { entry: ownEntry(path), ...(text !== undefined && { text }) };
};

describe("an image's layers laid over each other", () => {
  it("are the folder the image specification describes", async () => {
    const rng = mulberry32(18979);
    for (let turn = 0; turn < 1_500; turn++) {
      const layers: Own[][] = [];
      for (let at = Math.floor(rng() * 4); at >= 0; at--)
        layers.push(layerFrom(rng, layers.length, slowly(layers)));
      const found = await laid(layers.map((layer) => archive(layer.map(entryOf))));
      expect(new Map([...found].sort()), JSON.stringify(layers)).toEqual(
        new Map([...slowly(layers)].sort()),
      );
    }
  });

  it("keep a file with two names as one, and go through a link inside the image", async () => {
    const file = (path: string, text: string) => ({ entry: ownEntry(path), text });
    const symlink = (path: string, target: string) => ({
      entry: ownEntry(path, { type: "symlink", target }),
    });
    const found = await laid([
      archive([
        file("usr/bin/one", "tool"),
        { entry: ownEntry("usr/bin/two", { type: "link", target: "usr/bin/one" }) },
        { entry: ownEntry("usr/bin/four", { type: "link", target: "usr/bin/two" }) },
        symlink("bin", "usr/bin"),
        symlink("out", "/../../usr"),
      ]),
      archive([{ entry: ownEntry("usr/bin/.wh.one") }, file("bin/three", "3"), file("out/x", "4")]),
    ]);
    // The first name that is left carries the bytes, and the other is a second name of that file.
    expect(found.get("usr/bin/two")).toBe("file tool");
    expect(found.get("usr/bin/four")).toBe("link usr/bin/two");
    expect(found.has("usr/bin/one")).toBe(false);
    expect(found.get("usr/bin/three")).toBe("file 3");
    expect(found.get("usr/x")).toBe("file 4");
    await expect(laid([archive([file("../etc/passwd", "x")])])).resolves.toEqual(
      new Map([
        ["etc", "folder"],
        ["etc/passwd", "file x"],
      ]),
    );
  });

  it("keep long names, big numbers and a program's rights", async () => {
    const path = `deep/${"é".repeat(120)}/${"x".repeat(90)}`;
    const capability = "\u0001\u0000\u0000\u0002\u0000\n=\u00ff";
    const one = ownEntry(Buffer.from(path).toString("latin1"), {
      mode: 0o4755,
      uid: 3_000_000,
      gid: 4_294_967_294,
      mtime: 1_798_000_000,
      attributes: { "security.capability": capability },
    });
    const seen: Entry[] = [];
    for await (const { entry } of readTar(whole(flatten([archive([{ entry: one, text: "ok" }])]))))
      seen.push(entry);
    expect(seen.at(-1)).toEqual({ ...one, size: 2 });
  });
});
