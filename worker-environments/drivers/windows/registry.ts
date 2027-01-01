import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { EnvironmentError, type Platform, providerFailed, refused } from "../../lib/protocol.ts";
import type { Layer } from "./layers.ts";

/** What an image says about the commands that run in it. */
export type ImageSettings = { env: string[]; user: string };
/** `id` is the digest of what the image is, whatever name it was asked by. */
export type Image = { id: string; layers: Layer[]; settings: ImageSettings };

type Reference = { registry: string; repository: string; version: string };
type Described = { digest: string; mediaType: string; size: number };
type Manifest = { config: Described; layers: Described[] };
type Index = { manifests: (Described & { platform?: { os: string; architecture: string } })[] };

const INDEXES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const MANIFESTS = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
];
const DIGEST = /^(?:sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128})$/;
/** A manifest or a config is a page of text at most. */
const LONGEST_TEXT = 8 * 2 ** 20;

const sha256 = (data: Buffer | string) =>
  `sha256:${createHash("sha256").update(data).digest("hex")}`;
const noImage = (message: string) => refused("base.image", message);

/** Docker's own short forms: no registry is Docker Hub, and no folder there is its `library`. */
export function parseReference(text: string): Reference {
  const [named = "", digest] = text.split("@");
  const slash = named.indexOf("/");
  const first = named.slice(0, slash);
  const hasRegistry = slash > 0 && (/[.:]/.test(first) || first === "localhost");
  const rest = hasRegistry ? named.slice(slash + 1) : named;
  const [path = "", tag = "latest"] = rest.split(":");
  const hub = !hasRegistry || first === "docker.io" || first === "index.docker.io";
  const repository = hub && !path.includes("/") ? `library/${path}` : path;
  const wellFormed =
    /^[a-z0-9]+(?:[._/-]+[a-z0-9]+)*$/.test(path) &&
    /^\w[\w.-]{0,127}$/.test(tag) &&
    (digest === undefined || DIGEST.test(digest));
  if (!wellFormed) throw noImage("this is not an image's name");
  return { registry: hub ? "registry-1.docker.io" : first, repository, version: digest ?? tag };
}

/** The words of a `WWW-Authenticate: Bearer realm="...",service="..."` answer. */
function challenge(header: string | null): Record<string, string> | undefined {
  if (!header || !/^bearer /i.test(header)) return undefined;
  return Object.fromEntries(
    [...header.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]),
  );
}

/**
 * Images from the registries that hold them, for a runtime that has no
 * container engine to ask. Only what a registry gives to anyone: it signs in
 * nowhere. Everything it keeps is named by its digest and checked against it.
 */
export class Images {
  readonly #folder: string;
  readonly #tokens = new Map<string, string>();
  readonly #downloads = new Map<string, Promise<string>>();

  constructor(folder: string) {
    this.#folder = folder;
  }

  async #fetch({ registry, repository }: Reference, path: string, accept: string[]) {
    const plain = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(registry);
    const url = `${plain ? "http" : "https"}://${registry}/v2/${repository}/${path}`;
    const scope = `${registry}/${repository}`;
    const ask = async () => {
      const token = this.#tokens.get(scope);
      const headers = {
        accept: accept.join(", ") || "*/*",
        ...(token && { authorization: `Bearer ${token}` }),
      };
      return fetch(url, { headers }).catch((error: Error & { cause?: Error }) => {
        throw providerFailed(`${registry}: ${error.cause?.message ?? error.message}`, true);
      });
    };
    let answer = await ask();
    const asked = answer.status === 401 && challenge(answer.headers.get("www-authenticate"));
    if (asked) {
      await answer.body?.cancel();
      this.#tokens.set(scope, await this.#token(asked, repository));
      answer = await ask();
    }
    if (answer.ok) return answer;
    await answer.body?.cancel();
    if ([401, 403].includes(answer.status)) {
      throw noImage(`${registry} gives ${repository} to nobody who has not signed in, or has none`);
    }
    if (answer.status === 404) throw noImage(`${registry} has no such image`);
    throw providerFailed(`${registry} answered ${answer.status}`, true);
  }

  async #token({ realm = "", service }: Record<string, string>, repository: string) {
    const url = new URL(realm);
    if (service) url.searchParams.set("service", service);
    url.searchParams.set("scope", `repository:${repository}:pull`);
    const answer = await fetch(url).catch((error: Error) => {
      throw providerFailed(`${url.host}: ${error.message}`, true);
    });
    if (!answer.ok) throw noImage(`${url.host} let nobody read ${repository}`);
    const { token, access_token } = (await answer.json()) as Record<string, string>;
    return token ?? access_token ?? "";
  }

  #path(digest: string): string {
    if (!DIGEST.test(digest)) throw noImage("the image names a file by no digest this can check");
    return join(this.#folder, digest.replace(":", "-"));
  }

  /** The file with this digest, downloaded when it is not here yet. */
  #kept(digest: string, download: () => Promise<Readable>): Promise<string> {
    const path = this.#path(digest);
    const running = this.#downloads.get(digest);
    if (running) return running;
    const kept = this.#download(path, digest, download).finally(() =>
      this.#downloads.delete(digest),
    );
    this.#downloads.set(digest, kept);
    return kept;
  }

  async #download(path: string, digest: string, download: () => Promise<Readable>) {
    if (await stat(path).catch(() => undefined)) {
      // Tells a person who clears old images which ones are still used.
      await utimes(path, new Date(), new Date()).catch(() => undefined);
      return path;
    }
    await mkdir(this.#folder, { recursive: true });
    const draft = join(this.#folder, `draft-${randomUUID()}`);
    const [algorithm = ""] = digest.split(":");
    const hash = createHash(algorithm);
    const seen = new Transform({
      transform(chunk, _, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(await download(), seen, createWriteStream(draft));
      if (`${algorithm}:${hash.digest("hex")}` !== digest) {
        throw providerFailed("a download did not match its digest", true);
      }
      await rename(draft, path).catch(async (error) => {
        // Another process kept the same file first, and Windows replaces none that is open.
        if (!(await stat(path).catch(() => undefined))) throw error;
      });
      return path;
    } catch (error) {
      if (error instanceof EnvironmentError) throw error;
      throw providerFailed(`a download broke off: ${(error as Error).message}`, true);
    } finally {
      await rm(draft, { force: true });
    }
  }

  /** A file at a fixed address, whose digest is known beforehand. */
  file(url: string, digest: string): Promise<string> {
    return this.#kept(digest, async () => {
      const answer = await fetch(url);
      if (!answer.ok || !answer.body) throw new Error(`${new URL(url).host} said ${answer.status}`);
      return Readable.fromWeb(answer.body as never);
    });
  }

  async #blob(reference: Reference, { digest }: Described): Promise<string> {
    return this.#kept(digest, async () => {
      const { body } = await this.#fetch(reference, `blobs/${digest}`, []);
      return Readable.fromWeb(body as never);
    });
  }

  async #described(reference: Reference, version: string): Promise<{ type: string; text: Buffer }> {
    const isDigest = DIGEST.test(version);
    const kept = join(
      this.#folder,
      isDigest
        ? `manifest-${version.replace(":", "-")}`
        : `tag-${sha256(`${reference.registry}/${reference.repository}:${version}`).slice(7)}`,
    );
    const read = async () => {
      const text = await readFile(kept);
      const { mediaType, manifests } = JSON.parse(text.toString());
      return { type: mediaType ?? (manifests ? INDEXES[0] : MANIFESTS[0]), text };
    };
    if (isDigest) {
      const here = await read().catch(() => undefined);
      if (here && sha256(here.text) === version) return here;
    }
    try {
      const path = `manifests/${version}`;
      const answer = await this.#fetch(reference, path, [...INDEXES, ...MANIFESTS]);
      const text = Buffer.from(await answer.arrayBuffer());
      if (text.length > LONGEST_TEXT) throw noImage("the image's description is too long");
      if (isDigest && sha256(text) !== version) {
        throw providerFailed("the registry gave another image than the digest names", false);
      }
      await mkdir(this.#folder, { recursive: true });
      const draft = join(this.#folder, `draft-${randomUUID()}`);
      await writeFile(draft, text);
      await rename(draft, kept).catch(() => rm(draft, { force: true }));
      return { type: answer.headers.get("content-type")?.split(";")[0] ?? "", text };
    } catch (error) {
      // A tag's last known image still starts with the network away, as with a container engine.
      const away = error instanceof EnvironmentError && error.failure.kind === "provider";
      const here = away && !isDigest ? await read().catch(() => undefined) : undefined;
      if (here) return here;
      throw error;
    }
  }

  async get(name: string, arch: Platform["arch"]): Promise<Image> {
    const reference = parseReference(name);
    let { type, text } = await this.#described(reference, reference.version);
    if (INDEXES.includes(type)) {
      const { manifests } = JSON.parse(text.toString()) as Index;
      const mine = manifests.find(
        ({ platform }) => platform?.os === "linux" && platform.architecture === arch,
      );
      if (!mine) throw noImage(`the image has no version for linux on ${arch}`);
      ({ type, text } = await this.#described(reference, mine.digest));
    }
    if (!MANIFESTS.includes(type)) throw noImage("the image is of a kind this cannot read");
    const { config, layers } = JSON.parse(text.toString()) as Manifest;
    const about = JSON.parse(await readFile(await this.#blob(reference, config), "utf8"));
    if (about.os !== "linux" || about.architecture !== arch) {
      throw noImage(`the image has no version for linux on ${arch}`);
    }
    const files = await Promise.all(layers.map((layer) => this.#blob(reference, layer)));
    return {
      id: config.digest,
      layers: files.map((file, index) => opened(file, (layers[index] as Described).mediaType)),
      settings: { env: about.config?.Env ?? [], user: about.config?.User ?? "" },
    };
  }
}

/** Hundreds of megabytes go through in pieces, and the size of one decides how long that takes. */
const PIECE = 2 ** 20;

function opened(file: string, mediaType: string): Layer {
  return () => {
    const stream = createReadStream(file, { highWaterMark: PIECE });
    const unpack = /gzip$/.test(mediaType)
      ? createGunzip({ chunkSize: PIECE })
      : /zstd$/.test(mediaType)
        ? createZstdDecompress({ chunkSize: PIECE })
        : undefined;
    if (!unpack) return stream;
    stream.once("error", (error) => unpack.destroy(error));
    unpack.once("close", () => stream.destroy());
    return stream.pipe(unpack);
  };
}
