// Makes the installed node-pty able to open a pseudoterminal on this system.
//
// Its package carries builds for macOS and Windows, with two gaps
// (docs/terminals.md, "The pseudoterminal"): the Mac's `spawn-helper`, the small
// program that starts the shell, arrives without its execute permission, and
// there is no Linux build. The package's own install script would fill both
// through node-gyp, which downloads Node's headers, so it stays off
// (pnpm-workspace.yaml) and this compiles the Linux addon from the package's
// own source against the Node-API headers npm carries. The addon speaks only
// Node-API, so Electron and Node both load the one build.
//
// It runs in the project's postinstall, where a Linux computer with no C++
// compiler gets a warning and the rest of its install, and again when the app
// is built, where the same gap ends the build.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

function readySpawnHelpers(packageDir: string): void {
  const prebuilds = join(packageDir, "prebuilds");
  for (const name of readdirSync(prebuilds)) {
    const helper = join(prebuilds, name, "spawn-helper");
    if (!name.startsWith("darwin-") || !existsSync(helper)) continue;
    if ((statSync(helper).mode & 0o111) === 0o111) continue;
    // A new file, since the installed one may be the same file as pnpm's store's.
    const partial = `${helper}.${process.pid}.partial`;
    try {
      copyFileSync(helper, partial);
      chmodSync(partial, 0o755);
      renameSync(partial, helper);
    } finally {
      rmSync(partial, { force: true });
    }
  }
}

function buildLinuxAddon(packageDir: string): void {
  const source = join(packageDir, "src/unix/pty.cc");
  const out = join(packageDir, "prebuilds", `linux-${process.arch}`, "pty.node");
  const stamp = `${out}.source`;
  const want = createHash("sha256")
    .update(readFileSync(source))
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest("hex");
  if (existsSync(out) && existsSync(stamp) && readFileSync(stamp, "utf8") === want) return;
  const addonApi = dirname(
    createRequire(join(packageDir, "package.json")).resolve("node-addon-api/package.json"),
  );
  const headers = (require("node-api-headers") as { include_dir: string }).include_dir;
  mkdirSync(dirname(out), { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "node-pty-build-"));
  const partial = `${out}.${process.pid}.partial`;
  try {
    const result = spawnSync(
      process.env.CXX || "c++",
      [
        "-std=c++17",
        "-shared",
        "-fPIC",
        "-fexceptions",
        "-O2",
        "-D_FORTIFY_SOURCE=2",
        "-DNAPI_CPP_EXCEPTIONS",
        "-DBUILDING_NODE_EXTENSION",
        "-DNODE_GYP_MODULE_NAME=pty",
        `-I${headers}`,
        `-I${addonApi}`,
        "-o",
        partial,
        source,
        "-lutil",
        // The packages install on systems whose C++ library may be older.
        "-static-libstdc++",
        "-static-libgcc",
      ],
      { encoding: "utf8", env: { ...process.env, TMPDIR: scratch } },
    );
    if (result.status !== 0)
      throw new Error(
        `Could not build node-pty's Linux addon with a C++ compiler: ${result.error?.message ?? result.stderr}`,
      );
    renameSync(partial, out);
    writeFileSync(stamp, want);
  } finally {
    rmSync(partial, { force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Done already is a few file reads, so each build and each test that opens a terminal calls it. */
export function readyNodePty(): void {
  const packageDir = dirname(require.resolve("node-pty/package.json"));
  readySpawnHelpers(packageDir);
  if (process.platform === "linux") buildLinuxAddon(packageDir);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    readyNodePty();
  } catch (error) {
    console.warn(`${(error as Error).message}\nTerminals will not open until this is built.`);
  }
}
