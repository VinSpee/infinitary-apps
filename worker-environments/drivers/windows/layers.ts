import { contentPadding, type Entry, entryHeader, readTar } from "./tar.ts";

/** Opens one layer's archive, already unpacked, from its start. Each is read twice. */
export type Layer = () => AsyncIterable<Buffer>;

/** One file as it is on disk, whatever number of names it has. */
type Content = { entry: Entry; layer: number; at: number };
type Folder = { entry: Entry; layer: number; inside: Map<string, Node> };
type File = { content: Content; layer: number };
type Node = Folder | File;

const WHITEOUT = ".wh.";
const OPAQUE = ".wh..wh..opq";
const MOST_LINKS = 40;

const isFolder = (node: Node | undefined): node is Folder => node !== undefined && "inside" in node;

const newFolder = (layer: number, entry?: Entry): Folder => ({
  layer,
  inside: new Map(),
  entry: entry ?? {
    path: "",
    type: "folder",
    mode: 0o755,
    uid: 0,
    gid: 0,
    mtime: 0,
    size: 0,
    target: "",
    major: 0,
    minor: 0,
    attributes: {},
  },
});

/** Whether the layer being laid put this node, or anything in it, there. */
const touched = (node: Node, layer: number): boolean =>
  node.layer === layer ||
  (isFolder(node) && [...node.inside.values()].some((one) => touched(one, layer)));

/** Removes what lower layers put in a folder. A whiteout never hides its own layer's files. */
function hide(folder: Folder, name: string, layer: number): void {
  const node = folder.inside.get(name);
  if (!node) return;
  if (!touched(node, layer)) folder.inside.delete(name);
  else if (isFolder(node)) for (const inner of [...node.inside.keys()]) hide(node, inner, layer);
}

const parts = (path: string) => path.split("/").filter((part) => part !== "" && part !== ".");

/**
 * What a container's root folder holds once its image's layers are laid over
 * each other, as the image specification says: a later layer's entry takes an
 * earlier one's place, a `.wh.` name removes one, and an opaque mark removes
 * all of a folder's.
 */
export class Root {
  readonly #root = newFolder(0);

  /** The folder a path leads to, through links as they lead inside this root. Missing ones are made. */
  #folder(path: readonly string[], layer: number): Folder {
    const trail = [this.#root];
    const left = [...path];
    let links = 0;
    while (left.length > 0) {
      const name = left.shift() as string;
      if (name === "..") {
        if (trail.length > 1) trail.pop();
        continue;
      }
      const here = trail.at(-1) as Folder;
      let node = here.inside.get(name);
      if (!node) {
        node = newFolder(layer);
        here.inside.set(name, node);
      }
      if (isFolder(node)) {
        trail.push(node);
        continue;
      }
      const { type, target } = node.content.entry;
      if (type !== "symlink" || ++links > MOST_LINKS) {
        throw new Error(`a layer has files in ${path.join("/")}, which is no folder`);
      }
      if (target.startsWith("/")) trail.length = 1;
      left.unshift(...parts(target));
    }
    return trail.at(-1) as Folder;
  }

  put(entry: Entry, layer: number, at: number): void {
    const path = parts(entry.path);
    const name = path.pop();
    if (name === undefined) {
      if (entry.type === "folder") this.#root.entry = entry;
      return;
    }
    if (name === "..") throw new Error("a layer names a file by the folder above it");
    const folder = this.#folder(path, layer);
    if (name === OPAQUE) {
      for (const inner of [...folder.inside.keys()]) hide(folder, inner, layer);
      return;
    }
    if (name.startsWith(WHITEOUT)) {
      // Other marks with a doubled prefix are an old file system's own records.
      if (!name.startsWith(`${WHITEOUT}${WHITEOUT}`)) {
        hide(folder, name.slice(WHITEOUT.length), layer);
      }
      return;
    }
    const before = folder.inside.get(name);
    if (entry.type === "folder") {
      if (isFolder(before)) Object.assign(before, { entry, layer });
      else folder.inside.set(name, newFolder(layer, entry));
      return;
    }
    let content: Content = { entry, layer, at };
    if (entry.type === "link") {
      const target = parts(entry.target);
      const last = target.pop() ?? "";
      const to = this.#folder(target, layer).inside.get(last);
      if (!to || isFolder(to))
        throw new Error(`a layer links to ${entry.target}, which is no file`);
      content = to.content;
    }
    folder.inside.set(name, { content, layer });
  }

  /** Every folder, each before what is in it, and every file with all its names. */
  all(): { folders: Entry[]; files: Map<Content, string[]> } {
    const folders: Entry[] = [];
    const files = new Map<Content, string[]>();
    const walk = (folder: Folder, path: string) => {
      folders.push({ ...folder.entry, path: path || "./" });
      for (const [name, node] of folder.inside) {
        const full = `${path}${name}`;
        if (isFolder(node)) walk(node, `${full}/`);
        else files.set(node.content, [...(files.get(node.content) ?? []), full]);
      }
    };
    walk(this.#root, "");
    return { folders, files };
  }
}

async function entriesOf(open: Layer): Promise<Entry[]> {
  const entries: Entry[] = [];
  for await (const { entry } of readTar(open())) entries.push(entry);
  return entries;
}

/**
 * One archive's worth of the layers laid over each other, without its end, so
 * that more can follow. `moved` places each entry, such as under another
 * folder or with other owners.
 */
export async function* flatten(
  layers: readonly Layer[],
  moved: (entry: Entry) => Entry = (entry) => entry,
): AsyncGenerator<Buffer> {
  const root = new Root();
  // Side by side, since unpacking a layer only to read its names takes most of the time.
  const named = await Promise.all(layers.map((open) => entriesOf(open)));
  for (const [layer, entries] of named.entries()) {
    for (const [at, entry] of entries.entries()) root.put(entry, layer, at);
  }
  const { folders, files } = root.all();
  for (const folder of folders) yield entryHeader(moved(folder));
  const wanted = new Map<string, [Content, string[]]>();
  for (const [content, names] of files) {
    wanted.set(`${content.layer} ${content.at}`, [content, names]);
  }
  for (const [layer, open] of layers.entries()) {
    let at = 0;
    for await (const { content: bytes } of readTar(open())) {
      const found = wanted.get(`${layer} ${at++}`);
      if (!found) continue;
      const [{ entry }, [first = "", ...others]] = found;
      const placed = moved({ ...entry, path: first });
      yield entryHeader(placed);
      for await (const part of bytes) yield part;
      yield contentPadding(entry.size);
      for (const path of others) {
        const link = moved({ ...entry, path, type: "link", size: 0, attributes: {} });
        yield entryHeader({ ...link, target: placed.path });
      }
    }
  }
}
