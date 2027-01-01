import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readyNodePty } from "../scripts/ready-node-pty";
import { loadYamlFile } from "./helpers/releaseWorkflows";

/**
 * The Linux packages build with no Electron rebuild of native modules
 * (`npmRebuild: false` in electron-builder.linux.yml; docs/linux-packages.md,
 * "What is built"). electron-builder would otherwise rebuild every production
 * dependency with a binding.gyp for Electron, downloading Electron's headers
 * first. Skipping that is right only while each such module ships its own
 * Node-API build for Linux x64 and arm64, which Electron loads as it is: a
 * module built against one Node's ABI would load in Node and fail in the
 * packaged app.
 */

const root = join(__dirname, "..");
const require = createRequire(import.meta.url);
const LINUX_CHIPS = ["x64", "arm64"] as const;

type Manifest = {
  name: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

const manifest = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;

/** Where Node's resolution finds `name` from `from`: the nearest node_modules holding it. */
function installed(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

function productionPackages(): string[] {
  const seen = new Set<string>([root]);
  const queue = [root];
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    const { dependencies = {}, optionalDependencies = {} } = manifest(dir);
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
      const found = installed(name, dir);
      // An optional dependency for another system is not installed here.
      if (found === undefined && name in optionalDependencies) continue;
      if (found === undefined)
        throw new Error(`${manifest(dir).name} depends on ${name}, which is not installed`);
      if (seen.has(found)) continue;
      seen.add(found);
      queue.push(found);
    }
  }
  return [...seen];
}

/** A Node-API addon registers through napi_register_module_v1; one built for a Node ABI does not. */
const isNodeApi = (file: string) => readFileSync(file).includes("napi_register_module_v1");

describe("the Linux packages' native modules", () => {
  it("are not rebuilt for Electron", () => {
    expect(loadYamlFile("electron-builder.linux.yml").npmRebuild).toBe(false);
  });

  it.each(LINUX_CHIPS)(
    "each ship a Node-API build for Linux %s that Electron loads as it is",
    (chip) => {
      const native = productionPackages().filter((dir) => existsSync(join(dir, "binding.gyp")));
      // The walk reaches the one native module the app ships today.
      expect(native.map((dir) => manifest(dir).name)).toContain("better-sqlite3");
      for (const dir of native) {
        const { name } = manifest(dir);
        // Built by the app's own build, for the chip it runs on ("node-pty", below).
        if (name === "node-pty") continue;
        const build = join(dir, "prebuilds", `linux-${chip}.node`);
        expect(existsSync(build), `${name} has no Linux ${chip} build of its own`).toBe(true);
        expect(isNodeApi(build), `${name}'s Linux ${chip} build is not a Node-API addon`).toBe(
          true,
        );
      }
    },
  );

  // node-pty's package carries no Linux build: scripts/ready-node-pty.ts compiles one on Linux.
  it("give node-pty a Node-API build of the app's own on Linux", () => {
    const dir = installed("node-pty", root) as string;
    if (process.platform !== "linux") {
      expect(existsSync(join(dir, "src/unix/pty.cc"))).toBe(true);
      return;
    }
    readyNodePty();
    expect(isNodeApi(join(dir, `prebuilds/linux-${process.arch}/pty.node`))).toBe(true);
  });

  // INF-9050 (arm64-build-check): one chip-aware electron-builder.linux.yml
  // keeps only the target chip's Linux glibc native files for both x64 and arm64.
  it.each(LINUX_CHIPS)(
    "keeps only Linux %s glibc native files in electron-builder.linux.yml",
    (chip) => {
      const other = chip === "x64" ? "arm64" : "x64";
      const config = loadYamlFile("electron-builder.linux.yml") as { linux: { files: string[] } };
      const electronBuilder = createRequire(require.resolve("electron-builder/package.json"));
      const abl = dirname(electronBuilder.resolve("app-builder-lib/package.json"));
      const { FileMatcher } = require(join(abl, "out/fileMatcher.js")) as {
        FileMatcher: new (
          from: string,
          to: string,
          macroExpander: (pattern: string) => string,
          patterns: string[],
        ) => { createFilter(): (file: string, stat: { isDirectory(): boolean }) => boolean };
      };
      const { expandMacro } = require(join(abl, "out/util/macroExpander.js")) as {
        expandMacro: (pattern: string, arch: string, appInfo: { productName: string }) => string;
      };
      const matcher = new FileMatcher(
        "/app",
        "/dest",
        (pattern) => expandMacro(pattern, chip, { productName: "infinitary" }),
        ["**/*", ...config.linux.files.filter((pattern) => pattern.startsWith("!"))],
      );
      const filter = matcher.createFilter();
      const kept = (relative: string) => filter(`/app/${relative}`, { isDirectory: () => false });

      expect(
        kept(`node_modules/onnxruntime-node/bin/napi-v6/linux/${chip}/onnxruntime_binding.node`),
      ).toBe(true);
      expect(
        kept(`node_modules/onnxruntime-node/bin/napi-v6/linux/${other}/onnxruntime_binding.node`),
      ).toBe(false);
      expect(
        kept("node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node"),
      ).toBe(false);
      expect(kept(`node_modules/@koromix/koffi-linux-${chip}/linux_${chip}/koffi.node`)).toBe(true);
      expect(kept(`node_modules/@koromix/koffi-linux-${chip}/musl_${chip}/koffi.node`)).toBe(false);
      expect(kept(`node_modules/@koromix/koffi-linux-${other}/linux_${other}/koffi.node`)).toBe(
        false,
      );
      expect(kept(`node_modules/better-sqlite3/prebuilds/linux-${chip}.node`)).toBe(true);
      expect(kept(`node_modules/better-sqlite3/prebuilds/linux-${other}.node`)).toBe(false);
      expect(kept(`node_modules/better-sqlite3/prebuilds/linuxmusl-${chip}.node`)).toBe(false);
      expect(
        kept(`node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-${chip}/addon.node`),
      ).toBe(true);
      expect(
        kept(
          `node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-${other}/addon.node`,
        ),
      ).toBe(false);
      expect(kept(`node_modules/node-pty/prebuilds/linux-${chip}/pty.node`)).toBe(true);
      expect(kept(`node_modules/node-pty/prebuilds/linux-${other}/pty.node`)).toBe(false);
      expect(kept("node_modules/node-pty/prebuilds/darwin-arm64/pty.node")).toBe(false);
    },
  );
});
